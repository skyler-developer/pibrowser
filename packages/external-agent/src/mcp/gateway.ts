// A loopback MCP gateway (ADR 0040 decisions 11 and 13): this host's browser tools, served to a
// provider that can only reach tools through MCP — Claude Code's CLI (`--mcp-config`) and ACP
// agents (`session/new.mcpServers`). It binds 127.0.0.1 on an ephemeral port, requires a
// per-session bearer token, speaks the Streamable HTTP transport with plain JSON replies, and
// offers exactly the tools the session's mode allows.

import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { ToolCallRequest, ToolDeclaration, ToolResult } from "../contract.js";
import { combineSignals } from "../signals.js";
import { isRecord } from "../text.js";

/** The MCP revision this gateway answers with when a client names none. */
export const MCP_PROTOCOL_VERSION = "2025-06-18";

const MAX_BODY_BYTES = 8 * 1024 * 1024;
/** How long one tool call may run before the gateway gives up on it; a browser run may take minutes. */
const DEFAULT_CALL_TIMEOUT_MS = 15 * 60_000;
const SERVER_NAME = "pibrowser";
const SERVER_VERSION = "0.1.0";

export interface McpGatewayOptions {
  /** The tools this session offers; already filtered for the mode. */
  tools: readonly ToolDeclaration[];
  /** Serves one tool call; the host answers with the result. */
  callTool(request: ToolCallRequest, signal?: AbortSignal): Promise<ToolResult>;
  /** The interface to bind; loopback by default and the only supported value. */
  host?: string;
  /** Diagnostics: every JSON-RPC method a client sends (no arguments). */
  onMethod?: (method: string) => void;
  /** How long one tool call may run before it is aborted and answered as failed (default 15 minutes). */
  callTimeoutMs?: number;
}

export interface McpGateway {
  /** Where an MCP client connects; the bearer token is the only way in. */
  url: string;
  token: string;
  port: number;
  close(): Promise<void>;
}

function toMcpResult(result: ToolResult): Record<string, unknown> {
  return {
    content: result.content.map((part) => part.type === "text"
      ? { type: "text", text: part.text }
      : { type: "image", data: part.data, mimeType: part.mimeType }),
    ...(result.structured === undefined ? {} : { structuredContent: result.structured }),
    ...(result.isError ? { isError: true } : {}),
  };
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    let tooLarge = false;
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        // Keep draining so the client can read the refusal instead of a reset connection.
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => (tooLarge ? reject(new Error("The request body is too large.")) : resolve(Buffer.concat(chunks).toString("utf8"))));
    request.on("error", reject);
  });
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  response.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(text) });
  response.end(text);
}

/** The interfaces a gateway may bind: loopback only, so no other machine can reach it. */
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "localhost"]);

function tokenMatches(received: string | undefined, expected: string): boolean {
  if (typeof received !== "string") return false;
  const left = Buffer.from(received, "utf8");
  const right = Buffer.from(expected, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

/** Starts the gateway; the returned url and token are the only way in. */
export function startMcpGateway(options: McpGatewayOptions): Promise<McpGateway> {
  const token = randomBytes(32).toString("hex");
  const host = options.host ?? "127.0.0.1";
  if (!LOOPBACK_HOSTS.has(host)) return Promise.reject(new Error("The MCP gateway only binds a loopback interface."));
  const tools = [...options.tools];
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  const callTimeoutMs = options.callTimeoutMs ?? DEFAULT_CALL_TIMEOUT_MS;
  /** The tool calls a client can still cancel, by the request id it knows them by. */
  const inFlight = new Map<string, AbortController>();

  const answer = async (entry: unknown, response: ServerResponse): Promise<unknown> => {
    if (!isRecord(entry) || typeof entry.method !== "string") {
      return isRecord(entry) && entry.id !== undefined
        ? { jsonrpc: "2.0", id: entry.id, error: { code: -32600, message: "Invalid Request" } }
        : null;
    }
    const id = entry.id;
    // A message without an id is a notification: it is accepted and nothing is answered.
    if (id === undefined || id === null) {
      // `notifications/cancelled` names the request it stops, so that call is aborted here instead
      // of running to the end nobody is waiting for. A client sends it as its own request; one
      // batched behind the call it cancels is read only after that call has answered.
      if (entry.method === "notifications/cancelled" && isRecord(entry.params) && entry.params.requestId !== undefined) {
        inFlight.get(JSON.stringify(entry.params.requestId))?.abort();
      }
      return null;
    }
    const method = entry.method;
    options.onMethod?.(method);
    const params = isRecord(entry.params) ? entry.params : {};
    try {
      switch (method) {
        case "initialize":
          return {
            jsonrpc: "2.0",
            id,
            result: {
              // The client's own revision, so a newer client is not turned away for a version
              // this gateway has never heard of.
              protocolVersion: typeof params.protocolVersion === "string" ? params.protocolVersion : MCP_PROTOCOL_VERSION,
              capabilities: { tools: { listChanged: false } },
              serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
              instructions: "Browser tools of the PI 浏览器 session that opened this connection.",
            },
          };
        case "ping":
          return { jsonrpc: "2.0", id, result: {} };
        case "tools/list":
          return {
            jsonrpc: "2.0",
            id,
            result: {
              tools: tools.map((tool) => ({
                name: tool.name,
                description: tool.description,
                inputSchema: tool.inputSchema,
                annotations: { readOnlyHint: tool.readOnly },
              })),
            },
          };
        case "tools/call": {
          const name = typeof params.name === "string" ? params.name : "";
          if (!byName.has(name)) {
            return { jsonrpc: "2.0", id, result: toMcpResult({ content: [{ type: "text", text: `Unknown tool ${name}.` }], isError: true }) };
          }
          // A client that goes away before the answer must not leave a browser run going, and a
          // call nobody ever answers must not hold this request, its socket and the host's work.
          const controller = new AbortController();
          const onClose = () => { if (!response.writableEnded) controller.abort(); };
          response.on("close", onClose);
          inFlight.set(JSON.stringify(id), controller);
          const timeout = AbortSignal.timeout(callTimeoutMs);
          try {
            const result = await options.callTool({ callId: String(id), tool: name, arguments: params.arguments ?? {} }, combineSignals(controller.signal, timeout));
            return { jsonrpc: "2.0", id, result: toMcpResult(result) };
          } catch (error) {
            // A tool that fails is answered as a failed result, so the model can read why and
            // continue; only a broken gateway answers with a protocol error.
            const message = timeout.aborted
              ? `The tool call exceeded the ${callTimeoutMs} ms limit.`
              : error instanceof Error ? error.message : String(error);
            return { jsonrpc: "2.0", id, result: toMcpResult({ content: [{ type: "text", text: message }], isError: true }) };
          } finally {
            inFlight.delete(JSON.stringify(id));
            response.off("close", onClose);
          }
        }
        default:
          // Includes `server/discover` and anything a newer client adds: a method this gateway
          // does not implement is answered as unknown, never left waiting.
          return { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } };
      }
    } catch (error) {
      return { jsonrpc: "2.0", id, error: { code: -32603, message: error instanceof Error ? error.message : String(error) } };
    }
  };

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const bearer = /^Bearer\s+(.+)$/iu.exec(request.headers.authorization ?? "")?.[1];
    // Only the token opens the gateway; every other local process is refused.
    if (!tokenMatches(bearer, token)) {
      sendJson(response, 401, { error: "unauthorized" });
      return;
    }
    if (request.method === "GET") {
      // No server-initiated stream: this gateway only answers requests.
      response.writeHead(405, { allow: "POST, DELETE" }).end();
      return;
    }
    if (request.method === "DELETE") {
      response.writeHead(204).end();
      return;
    }
    if (request.method !== "POST") {
      response.writeHead(405, { allow: "POST, DELETE" }).end();
      return;
    }
    let body: string;
    try {
      body = await readBody(request);
    } catch {
      sendJson(response, 413, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "The request body is too large." } });
      return;
    }
    let message: unknown;
    try {
      message = JSON.parse(body);
    } catch {
      sendJson(response, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
      return;
    }
    const entries: unknown[] = Array.isArray(message) ? message : [message];
    const batch = Array.isArray(message);
    const replies: unknown[] = [];
    for (const entry of entries) {
      const reply = await answer(entry, response);
      if (reply) replies.push(reply);
    }
    if (!replies.length) {
      response.writeHead(202).end();
      return;
    }
    sendJson(response, 200, batch ? replies : replies[0]);
  };

  const server = createServer((request, response) => { void handle(request, response).catch(() => { if (!response.writableEnded) response.destroy(); }); });

  return new Promise<McpGateway>((resolve, reject) => {
    const onError = (error: Error) => reject(error);
    server.once("error", onError);
    server.listen(0, host, () => {
      server.off("error", onError);
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        reject(new Error("The MCP gateway did not get a port."));
        return;
      }
      // The header timeout stays at Node's default so a slow sender cannot hold a socket open, and
      // this bounds receiving a request; a tool call's own runtime is bounded by `callTimeoutMs`.
      server.requestTimeout = 10 * 60_000;
      // After the first answer a socket error is the client's business, not a process crash.
      server.on("error", () => {});
      resolve({
        url: `http://${host}:${address.port}/mcp`,
        token,
        port: address.port,
        close: () => new Promise<void>((done) => {
          for (const controller of inFlight.values()) controller.abort();
          inFlight.clear();
          server.closeAllConnections();
          server.close(() => done());
        }),
      });
    });
  });
}
