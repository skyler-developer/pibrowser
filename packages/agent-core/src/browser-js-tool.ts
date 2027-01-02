import type { ExtensionFactory, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { BrowserRepl, BrowserRun, ReplReceipt } from "./browser-repl.js";
import { MAX_WAIT_MS } from "./cli-protocol.js";

export const BROWSER_JS_TOOL = "browser_js";

type BrowserInput = Partial<BrowserRun> & {
  action?: "run" | "read_source" | "list_tabs" | "finish" | "query_receipt";
  request_id?: string;
  wait_ms?: number;
};

/** Registers the local-mode REPL tool. Structured receipts are emitted independently of tool text,
 * which pi may truncate, and continue arriving after a wait returned queued/running. */
export function createBrowserJsTool(
  getTask: () => BrowserRepl,
  readSource: (signal?: AbortSignal) => Promise<{ text: string; ok: boolean }>,
  onReceipt: (receipt: ReplReceipt) => void = () => {},
): ExtensionFactory {
  return (pi) => {
    const tool: ToolDefinition<ToolDefinition["parameters"], { request_id?: string; status?: ReplReceipt["status"]; sourceRead?: boolean }> = {
      name: BROWSER_JS_TOOL,
      label: "Browser JavaScript",
      description: "Read the original tab or list tabs without opening a page, or run Playwright JavaScript in this task's scoped browser REPL. Injected: browser, context, page (undefined when no page exists), pages(), usePage(page), claimTab(tabId) (task scope), tabList() (returns { tabs: [{ url, title, role, original, tabId?, claimable?, reason? }] }; tabs outside this task carry tabId and whether claimTab may lend them), artifactPath(name), writeArtifact(name, data) (name may include relative subdirectories), fetchPage(url, {as, savePath, maxBytes, page?}), assert, expect, reportIssue(code), setPageRole(role, optionalPage), settleToOriginal(optionalPage), agentLabel(text) (names the next pointer or keyboard action for the user). A claimed tab is the task's while the claim holds: page.close() on it closes the tab, so close one only when the user asked for that tab to be closed. Await every action and return a concise result or screenshot buffer. run wait_ms only limits waiting; deadline_ms limits execution. query_receipt waits without running code again.",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["run", "read_source", "list_tabs", "finish", "query_receipt"], description: "Defaults to run. read_source reads the original tab without code. list_tabs lists the original tab, the pages this turn can use and every other open tab (address, title, role, and whether it can be claimed) without running code. query_receipt requires request_id and never replays it. finish releases browser access without closing tabs or deleting receipts." },
          scope: { type: "string", enum: ["task", "source"], description: "For run only. Defaults to task (dedicated pages). Use source when the request is about the page the user sent it from: reading it, acting on it, or checking a change there — or when that tab can serve the request instead of a task page, such as searching where the user already is." },
          code: { type: "string", description: "JavaScript body with await and return. Required for run." },
          effect: { type: "string", enum: ["read", "mutate"], description: "Required for run. Declare mutate for scripts that may change external state; use read only for observation and ordinary browsing." },
          request_id: { type: "string", description: "Required for mutate and query_receipt. Retrying the exact same run under this ID returns its receipt without running it again; a returned receipt with `replayed: true` came from the journal and the script did not run for this call. A replayed screenshot receipt keeps its size fields but not the image (use a new ID for a fresh screenshot)." },
          wait_ms: { type: "number", description: `For run/query_receipt: 0–${MAX_WAIT_MS} ms to wait for a receipt (default 20000). Returns as soon as the receipt is ready. A timeout returns queued/running and does not stop execution.` },
          deadline_ms: { type: "number", description: "For run only: execution deadline from 1–600000 ms (default 120000), independent of wait_ms." },
        },
      },
      async execute(_id, raw, signal) {
        const input = raw as unknown as BrowserInput;
        if (input.action === "read_source") {
          const { text, ok } = await readSource(signal);
          return { content: [{ type: "text", text }], details: { sourceRead: ok } };
        }
        if (input.action !== undefined && !["run", "list_tabs", "finish", "query_receipt"].includes(input.action)) throw new Error("Unknown browser_js action.");
        const task = getTask();
        task.setReceiptHandler(onReceipt);
        if (input.action === "list_tabs") {
          const inventory = await task.inventory();
          return {
            content: [{ type: "text", text: JSON.stringify(inventory.status === "ok" ? (inventory.value ?? { tabs: [] }) : { tabs: [], error: inventory.message }) }],
            details: { status: inventory.status },
          };
        }
        if (input.action === "finish") {
          await task.finish();
          return { content: [{ type: "text", text: "Browser REPL finished; tabs and receipts kept." }], details: {} };
        }
        if (input.action === "query_receipt") {
          const receipt = await task.query({ request_id: input.request_id!, ...(input.wait_ms !== undefined ? { wait_ms: input.wait_ms } : {}) }, signal);
          return {
            content: [{ type: "text", text: JSON.stringify(receipt) }],
            details: { request_id: receipt.request_id, status: receipt.status },
          };
        }
        const { image, ...receipt } = await task.run(input as BrowserRun, signal).then((receipt) => receipt.status === "ok" ? receipt : { ...receipt, image: undefined });
        return {
          content: [{ type: "text", text: JSON.stringify(receipt) }, ...(image ? [{ type: "image" as const, ...image }] : [])],
          details: { request_id: receipt.request_id, status: receipt.status },
        };
      },
    };
    pi.registerTool(tool);
  };
}
