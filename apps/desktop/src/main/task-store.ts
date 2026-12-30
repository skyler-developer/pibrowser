// Each turn owns its task.json, event log, attachments and receipts under tasks/<id>.
// conversations/<id>.json stores the identity and settings shared by the turns.

import { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { CONVERSATION_TITLE_MAX, type AgentEvent, type AgentMode, type ConversationDetail, type ConversationSummary, type HistoryForkBoundary, type ProjectRef, type PromptImage, type TaskMeta, type TaskOutcome } from "../shared/ipc";
import { safeFileName } from "./file-name";
import { attachmentFor } from "./prompt-images";
import { parsePromptReferences } from "./prompt-references";
import { isManagedSessionFilePath } from "./session-file";

const MAX_TASKS = 500;
const safeId = z.string().max(200).regex(/^[A-Za-z0-9-]+$/u);
const timestamp = z.iso.datetime();
const modeSchema = z.enum(["chat", "local"]);
const completion = z.enum(["done", "done-warnings", "needs-handoff", "needs-review"]);
const outcomeSchema = z.enum([...completion.options, "cancelled", "failed"]);
const sessionEntryId = z.string().min(1);
const projectSchema = z.strictObject({ id: z.string().min(1), name: z.string().min(1), path: z.string().min(1) });
const attachmentSchema = z.strictObject({
  file: z.string().regex(/^attachment-\d+\.(png|jpg|gif|webp)$/u),
  name: z.string(),
  mimeType: z.string().regex(/^image\/(png|jpeg|gif|webp)$/u),
});
const referencesSchema = z.array(z.unknown()).transform((value, ctx) => {
  try { return parsePromptReferences(value); } catch {
    ctx.addIssue({ code: "custom", message: "Invalid task references" });
    return z.NEVER;
  }
});

const taskSchema = z.strictObject({
  id: safeId,
  conversationId: safeId,
  sequence: z.int().nonnegative(),
  startedAt: timestamp,
  copiedAt: timestamp.optional(),
  text: z.string(),
  temporary: z.literal(true).optional(),
  mode: modeSchema,
  providerId: z.string().optional(),
  providerName: z.string().optional(),
  modelId: z.string().optional(),
  modelName: z.string().optional(),
  outcome: outcomeSchema.optional(),
  endedAt: timestamp.optional(),
  sessionFile: z.string().min(1).optional(),
  sessionStartId: sessionEntryId.nullable().optional(),
  sessionEndId: sessionEntryId.optional(),
  companionRequestHash: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  companionRequestDeviceId: z.uuid().optional(),
  externalBackend: z.literal(true).optional(),
  projectId: z.string().optional(),
  projectName: z.string().optional(),
  projectPath: z.string().optional(),
  sourceUrl: z.string().optional(),
  sourceDetached: z.literal(true).optional(),
  attachments: z.array(z.unknown()).transform((items) => items.flatMap((item) => {
    const attachment = attachmentSchema.safeParse(item);
    return attachment.success ? [attachment.data] : [];
  })).optional(),
  markup: z.string().optional(),
  htmlContent: z.string().optional(),
  references: referencesSchema.optional(),
}).refine((task) => (task.outcome === undefined) === (task.endedAt === undefined))
  .refine((task) => !(task.sourceDetached && task.sourceUrl !== undefined));
type StoredTask = z.output<typeof taskSchema>;

const conversationSchema = z.strictObject({
  id: safeId,
  createdAt: timestamp,
  nextSequence: z.int().positive(),
  title: z.string(),
  starred: z.boolean(),
  renamedAt: timestamp.optional(),
  sessionFile: z.string().min(1).optional(),
  mode: modeSchema,
  project: projectSchema.optional(),
  temporary: z.literal(true).optional(),
  /** The creator is retained for legacy clients and receipts written before per-turn attribution. */
  companionDeviceId: z.uuid().optional(),
  externalBackend: z.literal(true).optional(),
  containsTemporaryTurns: z.literal(true).optional(),
  /** A fork cut before the oldest retained turn: it holds only pi context until its first task is saved. */
  branch: z.literal(true).optional(),
});
type StoredConversation = z.output<typeof conversationSchema>;

const goal = {
  turns: z.int().nonnegative(),
  maxTurns: z.int().positive(),
  reason: z.string().optional(),
  evidence: z.array(z.string()).optional(),
};
const settledGoal = z.enum(["complete", "blocked", "budget", "stalled", "handoff", "unmarked"]);
const pageRole = z.enum(["scratch", "result", "login-handoff", "user-original"]);
const issueSchema = z.strictObject({
  code: z.enum([
    "NAVIGATION_FAILED", "NAVIGATION_HTTP_ERROR", "NAVIGATION_TIMEOUT", "REQUEST_FAILED", "REQUEST_HTTP_ERROR",
    "SITE_RATE_LIMITED", "AUTHENTICATION_REQUIRED", "SITE_ACCESS_BLOCKED", "PAGE_SCRIPT_ERROR", "BLOCKING_DIALOG",
    "RENDERER_CRASH", "BROWSER_ERROR_PAGE", "TARGET_NOT_READY", "WAITING_FOR_USER", "USER_ACTION", "NAVIGATION_BLOCKED", "PRINT_BLOCKED",
  ]),
  severity: z.enum(["error", "warning", "info"]),
  operation: z.string().optional(),
  origin: z.string().optional(),
  recoverable: z.boolean(),
  details: z.string().optional(),
  timestamp,
  pageUrl: z.string().optional(),
  url: z.string().optional(),
  method: z.string().optional(),
  status: z.number().optional(),
  resourceType: z.string().optional(),
  retryAfterMs: z.number().optional(),
  message: z.string().optional(),
});
const phaseSchema = z.enum(["queued", "running"]);
const stringList = z.array(z.string());
const receiptFields = {
  requestId: z.string(),
  status: z.enum([...phaseSchema.options, "ok", "error", "uncertain"]),
  effect: z.enum(["read", "mutate"]).optional(),
  issues: z.array(issueSchema),
  outcome: z.strictObject({
    url: z.string(),
    urlChanged: z.boolean(),
    openedPages: stringList,
    closedPages: stringList,
    pageRoles: z.array(z.strictObject({ pageUrl: z.string(), role: pageRole })),
  }),
  recovery: z.strictObject({
    cancellation: z.strictObject({
      source: z.enum(["stop", "deadline", "worker_exit", "transport_closed", "finish"]),
      phase: phaseSchema,
    }).optional(),
    pageStillResponsive: z.boolean().nullable(),
    retainedTabIds: stringList,
  }),
};

function loggedEvent<const Kind extends string, Shape extends z.ZodRawShape>(kind: Kind, fields: Shape) {
  return z.strictObject({ kind: z.literal(kind), at: timestamp, ...fields });
}

// Disk rows omit transient stream updates and accept blank thinking from older logs.
const eventSchema = z.discriminatedUnion("kind", [
  loggedEvent("tool", {
    phase: z.enum(["start", "end"]), callId: z.string(), tool: z.string(),
    input: z.string().optional(), output: z.string().optional(), isError: z.boolean().optional(),
    durationMs: z.number().optional(), exitCode: z.number().optional(),
  }),
  loggedEvent("browser-receipt", receiptFields),
  loggedEvent("browser-trace", { trace: z.strictObject({
    stage: z.enum(["source.open", "source.policy", "source.attach", "adapter.connect", "cdp.send", "cdp.receive", "host.command", "script", "deadline"]),
    phase: z.enum(["start", "ok", "error"]),
    requestId: z.string().optional(), commandId: z.number().optional(),
    method: z.string().optional(), durationMs: z.number().optional(),
  }) }),
  loggedEvent("sources", { sources: z.array(z.strictObject({ url: z.string(), title: z.string() })) }),
  loggedEvent("message", { text: z.string(), phase: z.enum(["commentary", "final_answer"]).optional() }),
  loggedEvent("thinking", { text: z.string() }),
  loggedEvent("notice", { text: z.string(), tone: z.enum(["info", "warning"]) }),
  loggedEvent("blocked", { callId: z.string(), host: z.string() }),
  loggedEvent("file", { path: z.string() }),
  loggedEvent("goal", { ...goal, status: z.enum(["active", ...settledGoal.options]) }),
  loggedEvent("usage", { input: z.number(), output: z.number(), cacheRead: z.number(), cacheWrite: z.number() }),
  loggedEvent("context-usage", { usage: z.strictObject({ tokens: z.number().nonnegative(), contextWindow: z.number().positive() }).nullable() }),
  loggedEvent("model", { providerId: z.string(), providerName: z.string(), modelId: z.string(), modelName: z.string() }),
  loggedEvent("session", { sessionFile: z.string(), mode: modeSchema, sessionStartId: sessionEntryId.nullable().optional() }),
  loggedEvent("done", {
    id: z.number(), text: z.string(), sessionFile: z.string(), completion: completion.optional(),
    goal: z.strictObject({ ...goal, status: settledGoal }).optional(), sessionEndId: sessionEntryId.optional(),
  }),
  loggedEvent("cancelled", { id: z.number(), sessionFile: z.string(), sessionEndId: sessionEntryId.optional() }),
  loggedEvent("error", { id: z.number().nullable(), message: z.string(), provider: z.literal(true).optional(), sessionFile: z.string().optional(), sessionEndId: sessionEntryId.optional() }),
  loggedEvent("queued", { sessionFile: z.string(), queueId: z.string() }),
  loggedEvent("steered", {
    queueId: z.string(), text: z.string(), images: stringList.optional(), imageNames: stringList.optional(),
    markup: z.string().optional(), htmlContent: z.string().optional(),
    references: referencesSchema.transform((references) => references.filter((reference) => reference.type === "element")).optional(),
  }),
  loggedEvent("queued-dropped", { sessionFile: z.string(), count: z.int().nonnegative() }),
]) satisfies z.ZodType<AgentEvent>;

type LoggedEvent = z.output<typeof eventSchema>;

function readRecord<T extends { id: string }>(file: string, id: string, schema: z.ZodType<T>): T | null {
  let raw: string;
  try { raw = readFileSync(file, "utf8"); } catch { return null; }
  try {
    const decoded = schema.parse(JSON.parse(raw));
    if (decoded.id === id) return decoded;
  } catch { /* quarantine a file whose contents could be read but are invalid */ }
  try { renameSync(file, `${file}.corrupt`); } catch { /* unreadable names stay in place */ }
  return null;
}

function writeRecord(file: string, value: StoredTask | StoredConversation): void {
  const temporary = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify(value));
    renameSync(temporary, file);
  } catch (error) {
    try { rmSync(temporary, { force: true }); } catch { /* retain original error */ }
    throw error;
  }
}

function newTaskId(startedAt: string): string {
  return `${startedAt.replace(/[:.]/g, "-")}-${randomUUID()}`;
}

function taskProject(task: TaskMeta): ProjectRef | undefined {
  return task.projectId && task.projectName && task.projectPath
    ? { id: task.projectId, name: task.projectName, path: task.projectPath }
    : undefined;
}

function sortTime(task: StoredTask): string {
  return task.copiedAt ?? task.startedAt;
}

function usesExternalBackend(task: StoredTask): boolean {
  // Older external Agent tasks only wrote their backend ID as the provider ID.
  return task.externalBackend === true || task.providerId === "codex" || task.providerId === "claude" || task.providerId === "dsh";
}

interface TaskInput extends Pick<TaskMeta, "text" | "mode" | "providerId" | "providerName" | "modelId" | "modelName" | "projectId" | "projectName" | "projectPath" | "sourceUrl" | "sourceDetached" | "markup" | "htmlContent" | "references"> {
  title?: string;
  temporary?: boolean;
  images?: PromptImage[];
  externalBackend?: true;
  companion?: { deviceId: string; conversationId?: string; taskId?: string; requestHash?: string };
}

type CompanionConversationRecord = { id: string; deviceId: string; title: string; sessionFile?: string };
type CompanionSession = { sessionFile?: string; companion?: boolean; desktopContextOnly?: boolean };

export class TaskStore {
  private readonly userData: string;
  private readonly runningTaskIds: () => ReadonlySet<string>;
  private sessionIds?: Map<string, string>;

  constructor(userData: string, runningTaskIds: () => ReadonlySet<string> = () => new Set()) {
    this.userData = userData;
    this.runningTaskIds = runningTaskIds;
  }

  private dir(id: string): string {
    return join(this.userData, "tasks", id);
  }

  receiptDirectory(id: string): string {
    return this.dir(id);
  }

  /** Receipt directory for an external CLI task (ADR 0028): CLI tasks have no task record, so
   * their journals live in a name-keyed directory. The name becomes one path segment: anything
   * outside letters, digits, underscores, dots and dashes turns into a dash, and leading/trailing
   * dots and dashes are stripped so `.` or `..` can never name the directory above `cli-tasks`.
   * The caller has already validated the name as a non-empty string of at most 200 characters. */
  cliReceiptDirectory(task: string, platform: NodeJS.Platform = process.platform): string {
    const safe = task.replace(/[^\w.-]+/g, "-").replace(/^[.-]+|[.-]+$/g, "") || "task";
    // Two distinct names can sanitise to the same segment ("a b" and "a/b"): when the name had to
    // be rewritten, a short digest of the original keeps their receipt journals apart. Windows and
    // macOS's default (case-insensitive) filesystems also collide by letter case, so case-bearing
    // names get the digest there too; plain lower-case names keep their readable paths.
    const caseInsensitive = platform === "win32" || platform === "darwin";
    const portable = platform === "win32" ? safeFileName(safe) : safe;
    const needsDigest = portable !== task || (caseInsensitive && /[A-Z]/.test(portable));
    const unique = needsDigest ? `${portable}-${createHash("sha256").update(task).digest("hex").slice(0, 8)}` : portable;
    return join(this.userData, "cli-tasks", unique);
  }

  begin(input: TaskInput): TaskMeta & { conversationId: string } {
    const companion = input.companion;
    const continuing = companion?.conversationId ? this.readConversationRecord(companion.conversationId) : null;
    if (companion?.conversationId && (!continuing || continuing.temporary || (!companion.taskId && continuing.companionDeviceId !== companion.deviceId))) {
      throw new Error("companion conversation changed");
    }
    const startedAt = new Date().toISOString();
    const id = companion?.taskId ?? newTaskId(startedAt);
    const dir = this.dir(id);
    if (companion?.taskId) {
      mkdirSync(join(this.userData, "tasks"), { recursive: true });
      mkdirSync(dir);
    } else mkdirSync(dir, { recursive: true });
    try {
      // Store image bytes beside task.json, so listing metadata does not read the payloads.
      const attachments = input.images?.map((image, index) => {
        const attachment = attachmentFor(index, image);
        writeFileSync(join(dir, attachment.file), Buffer.from(image.data, "base64"));
        return attachment;
      });
      const meta: StoredTask = {
        id,
        conversationId: continuing?.id ?? id,
        sequence: continuing?.nextSequence ?? 0,
        startedAt,
        text: input.text,
        ...(input.temporary ? { temporary: true as const } : {}),
        mode: input.mode,
        providerId: input.providerId,
        providerName: input.providerName,
        modelId: input.modelId,
        modelName: input.modelName,
        companionRequestHash: companion?.requestHash,
        companionRequestDeviceId: companion?.requestHash ? companion.deviceId : undefined,
        externalBackend: input.externalBackend,
        sessionFile: continuing?.sessionFile,
        projectId: input.projectId,
        projectName: input.projectName,
        projectPath: input.projectPath,
        sourceUrl: input.sourceDetached ? undefined : input.sourceUrl,
        sourceDetached: input.sourceDetached,
        attachments: attachments?.length ? attachments : undefined,
        markup: attachments?.length ? input.markup : undefined,
        htmlContent: input.htmlContent,
        references: input.references,
      };
      if (continuing) this.writeConversation({ ...continuing, nextSequence: continuing.nextSequence + 1 });
      this.writeMeta(meta);
      if (!continuing) {
        this.writeConversation({
          id, createdAt: startedAt, nextSequence: 1, title: input.title ?? input.text, starred: false,
          mode: input.mode, project: taskProject(meta), companionDeviceId: companion?.deviceId,
          externalBackend: input.externalBackend,
          ...(input.temporary ? { temporary: true as const } : {}),
        });
      }
      return meta;
    } catch (error) {
      rmSync(dir, { recursive: true, force: true });
      throw error;
    }
  }

  append(id: string, event: AgentEvent): void {
    const dir = this.dir(id);
    if (!existsSync(dir)) return;
    appendFileSync(join(dir, "task.jsonl"), `${JSON.stringify({ at: new Date().toISOString(), ...event })}\n`);
  }

  /** The first task keeps its provisional conversation. Subsequent tasks attach to that stable id
   * and reserve an explicit sequence. A partially written attachment may leave a sequence gap. */
  attachSession(id: string, sessionFile: string, sessionStartId?: string | null): void {
    const task = this.readMeta(id);
    if (!task) return;
    if (task.sessionFile && task.sessionFile !== sessionFile) throw new Error("任务已关联其他会话。");
    if (task.sessionFile === sessionFile && (sessionStartId === undefined || task.sessionStartId === sessionStartId)) return;
    const current = this.readConversationRecord(task.conversationId);
    if (!current) return;
    const existing = this.findSession(sessionFile);
    const conversation = existing ?? current;
    const merges = conversation.id !== current.id;
    this.writeConversation({
      ...conversation, sessionFile, mode: task.mode,
      externalBackend: task.externalBackend ?? conversation.externalBackend,
      containsTemporaryTurns: task.temporary ?? conversation.containsTemporaryTurns,
      nextSequence: conversation.nextSequence + (merges ? 1 : 0),
    });
    this.sessions().set(sessionFile, conversation.id);
    this.writeMeta({
      ...task,
      conversationId: conversation.id,
      sequence: merges ? conversation.nextSequence : task.sequence,
      sessionFile,
      ...(sessionStartId === undefined ? {} : { sessionStartId }),
    });
    if (merges) {
      try { rmSync(this.conversationFile(current.id), { force: true }); }
      catch (error) { console.warn("[history] failed to remove provisional conversation metadata:", error); }
    }
  }

  finish(id: string, outcome: TaskOutcome, extra: { sessionFile?: string; sessionStartId?: string | null; sessionEndId?: string } = {}): void {
    if (extra.sessionFile) this.attachSession(id, extra.sessionFile, extra.sessionStartId);
    const meta = this.readMeta(id);
    if (meta && !meta.outcome) {
      this.writeMeta({ ...meta, outcome, endedAt: new Date().toISOString(), sessionEndId: extra.sessionEndId });
    }
    this.prune({ settledId: id });
  }

  outcome(id: string): TaskOutcome | undefined {
    return this.readMeta(id)?.outcome;
  }

  /** Most recently active conversations first; renaming moves a row without changing its turn time. */
  listConversations(includeTemporary = true): Array<ConversationSummary & CompanionSession> {
    const summaries: { summary: ConversationSummary & CompanionSession; orderAt: string }[] = [];
    const groups = this.groupTasks();
    const running = this.runningTaskIds();
    for (const [id, group] of groups) {
      const conversation = this.readConversationRecord(id);
      if (!conversation || (!includeTemporary && conversation.temporary)) continue;
      const tasks = includeTemporary ? group : group.filter((task) => !task.temporary);
      const [latest] = tasks;
      if (!latest) continue;
      const modes = tasks.map((task) => task.mode).reverse().filter((mode, index, all) => mode !== all[index - 1]);
      const sources = [...new Set(tasks.flatMap((task) => task.sourceUrl ? [task.sourceUrl] : []))];
      const { title, starred, sessionFile, project } = conversation;
      const updatedAt = sortTime(latest);
      summaries.push({
        summary: {
          id, title, starred, sessionFile, updatedAt, turnCount: tasks.length, mode: latest.mode,
          latestOutcome: latest.outcome, providerName: latest.providerName, modelName: latest.modelName,
          ...(conversation.companionDeviceId ? { companion: true as const } : {}),
          ...(!includeTemporary && this.hasDesktopOnlyContext(conversation, group) ? { desktopContextOnly: true } : {}),
          ...(running.has(latest.id) ? { running: true as const } : {}),
          ...(project ? { projectId: project.id, projectName: project.name, projectPath: project.path } : {}),
          ...(modes.length > 1 ? { modes } : {}),
          ...(sources.length ? { sourceUrls: sources } : {}),
        },
        orderAt: conversation.renamedAt && conversation.renamedAt > updatedAt ? conversation.renamedAt : updatedAt,
      });
    }
    // A branch cut before a conversation's oldest retained turn holds only pi context: it has a
    // session file to resume, so it is listed by its creation time instead of staying invisible. A
    // record whose turns aged out of retention carries no branch mark and stays out of the list.
    for (const conversation of this.conversationRecords()) {
      if (groups.has(conversation.id) || !conversation.sessionFile || !conversation.branch || (!includeTemporary && conversation.temporary)) continue;
      const { id, title, starred, sessionFile, project, createdAt, mode } = conversation;
      summaries.push({
        summary: {
          id, title, starred, sessionFile, updatedAt: createdAt, turnCount: 0, mode,
          ...(!includeTemporary && this.hasDesktopOnlyContext(conversation, []) ? { desktopContextOnly: true } : {}),
          ...(project ? { projectId: project.id, projectName: project.name, projectPath: project.path } : {}),
        },
        orderAt: createdAt,
      });
    }
    return summaries.sort((a, b) => b.orderAt.localeCompare(a.orderAt)).map(({ summary }) => summary);
  }

  /** Returns the main-recorded project for a resumed session after its recent entry was evicted. */
  projectForSession(sessionFile: string, projectId: string): ProjectRef | null {
    const project = this.findSession(sessionFile)?.project;
    return project?.id === projectId ? project : null;
  }

  titleForSession(sessionFile: string): string | undefined {
    return this.findSession(sessionFile)?.title;
  }

  canResumeSession(sessionFile: string): boolean {
    return this.findSession(sessionFile) !== null && existsSync(sessionFile);
  }

  /** True when an external Agent answered the conversation this session file belongs to. */
  usesExternalBackendSession(sessionFile: string): boolean {
    const record = this.findSession(sessionFile);
    if (!record) return false;
    // Older external Agent tasks only wrote their backend ID as the provider ID.
    return record.externalBackend === true || this.tasksOfConversation(record.id).some(usesExternalBackend);
  }

  readConversation(id: string): ConversationDetail | null {
    const conversation = this.readConversationRecord(id);
    if (!conversation) return null;
    const { title, sessionFile, mode, project } = conversation;
    const tasks = this.tasksOfConversation(id);
    return {
      id, title, sessionFile, mode: tasks[0]?.mode ?? mode, project,
      ...(conversation.companionDeviceId ? { companion: true as const } : {}),
      turns: tasks.reverse().map((task) => ({ ...task, events: this.readEvents(task.id), ...this.readImages(task) })),
    };
  }

  private readImages(task: StoredTask): { images?: string[]; imageNames?: string[] } {
    const images: string[] = [];
    const imageNames: string[] = [];
    for (const attachment of task.attachments ?? []) {
      try {
        const data = readFileSync(join(this.dir(task.id), attachment.file)).toString("base64");
        images.push(`data:${attachment.mimeType};base64,${data}`);
        imageNames.push(attachment.name);
      } catch { /* keep the remaining names and images in sync if a file is missing */ }
    }
    return images.length ? { images, imageNames } : {};
  }

  conversationSessionFile(id: string): string | null {
    return this.readConversationRecord(id)?.sessionFile ?? null;
  }

  companionHistoryRecord(id: string) {
    const record = this.readConversationRecord(id);
    if (!record || record.temporary) return null;
    const { title, project, sessionFile, companionDeviceId } = record;
    const tasks = sessionFile && !record.externalBackend && !record.containsTemporaryTurns ? this.tasksOfConversation(id) : [];
    const desktopContextOnly = this.hasDesktopOnlyContext(record, tasks);
    return { title, project, sessionFile, companion: Boolean(companionDeviceId), desktopContextOnly };
  }

  private hasDesktopOnlyContext(record: StoredConversation, tasks: StoredTask[]): boolean {
    // Older records may mix regular and temporary turns in the same pi session file.
    return Boolean(record.externalBackend || record.containsTemporaryTurns || tasks.some((task) => task.temporary || usesExternalBackend(task)));
  }

  canContinueFromMobile({ sessionFile, companion, desktopContextOnly }: CompanionSession): boolean {
    if (desktopContextOnly) return false;
    // A new mobile chat can have no session yet, including after a failed first turn.
    if (!sessionFile) return companion === true;
    const agentDir = join(this.userData, "agent");
    if (!isManagedSessionFilePath(agentDir, sessionFile)) return false;
    try {
      return statSync(sessionFile).isFile() && isManagedSessionFilePath(realpathSync(agentDir), realpathSync(sessionFile));
    } catch { return false; }
  }

  findCompanionConversation(id: string): CompanionConversationRecord | null {
    const record = this.readConversationRecord(id);
    return record?.companionDeviceId && !record.temporary ? { id, deviceId: record.companionDeviceId, title: record.title, sessionFile: record.sessionFile } : null;
  }

  companionForSession(sessionFile: string): CompanionConversationRecord | null {
    const id = this.sessions().get(sessionFile);
    const record = id ? this.findCompanionConversation(id) : null;
    return record?.sessionFile === sessionFile ? record : null;
  }

  companionRecord(id: string, deviceId: string): CompanionConversationRecord | null {
    const record = this.findCompanionConversation(id);
    return record?.deviceId === deviceId ? record : null;
  }

  companionTurns(id: string, limit: number, before?: number): Array<Pick<StoredTask, "id" | "sequence" | "text" | "mode" | "outcome"> & { reply: string; events: LoggedEvent[] }> {
    const tasks = this.tasksOfConversation(id, false);
    return (before === undefined ? tasks : tasks.filter(({ sequence }) => sequence < before)).slice(0, limit).reverse().map((task) => {
      const events = this.readEvents(task.id);
      const reply = events.findLast((event) => event.kind === "message" || (event.kind === "done" && event.text));
      return { id: task.id, sequence: task.sequence, text: task.text, mode: task.mode, outcome: task.outcome, reply: reply && "text" in reply ? reply.text : "", events };
    });
  }

  companionReceipt(id: string, deviceId: string): { conversationId: string; hash: string } | null {
    const task = this.readMeta(id);
    if (!task?.companionRequestHash || task.temporary) return null;
    const conversation = this.readConversationRecord(task.conversationId);
    if (!conversation || conversation.temporary) return null;
    const sender = task.companionRequestDeviceId ?? conversation.companionDeviceId;
    if (sender !== deviceId) return null;
    return { conversationId: task.conversationId, hash: task.companionRequestHash };
  }

  isRemoteCompanionTask(taskId: string): boolean {
    return Boolean(this.readMeta(taskId)?.companionRequestHash);
  }

  hasTaskDirectory(id: string): boolean {
    return existsSync(this.dir(id));
  }

  companionTaskMatches(taskId: string, conversationId: string): boolean {
    const task = this.readMeta(taskId);
    return task?.conversationId === conversationId && !task.temporary;
  }

  companionConversationOfTask(taskId: string): string | undefined {
    return this.readMeta(taskId)?.conversationId;
  }

  companionRunning(conversationId: string): boolean {
    return [...this.runningTaskIds()].some((taskId) => this.companionConversationOfTask(taskId) === conversationId);
  }

  setStarred(id: string, starred: boolean): void {
    const conversation = this.readConversationRecord(id);
    if (conversation && conversation.starred !== starred) this.writeConversation({ ...conversation, starred });
  }

  renameConversation(id: string, title: string): string {
    const name = title.trim();
    if (!name || name.length > CONVERSATION_TITLE_MAX) throw new Error(`会话名称须为 1–${CONVERSATION_TITLE_MAX} 个字符。`);
    const conversation = this.readConversationRecord(id);
    if (conversation && conversation.title !== name) {
      this.writeConversation({ ...conversation, title: name, renamedAt: new Date().toISOString() });
    }
    return name;
  }

  /** A recorded turn can be unfinished after a crash. Only a live task prevents deletion. */
  deleteConversation(id: string): { sessionFile: string | null } | null {
    const conversation = this.readConversationRecord(id);
    if (!conversation) return null;
    const tasks = this.tasksOfConversation(id);
    const running = this.runningTaskIds();
    if (tasks.some((task) => running.has(task.id))) throw new Error("该会话还有任务在执行，请等它结束或先停止再删除。");
    for (const task of tasks) rmSync(this.dir(task.id), { recursive: true, force: true });
    rmSync(this.conversationFile(id), { force: true });
    if (conversation.sessionFile) this.sessions().delete(conversation.sessionFile);
    return { sessionFile: conversation.sessionFile ?? null };
  }

  /** Copies visible task history for a pi session fork. The boundary refers to a retained task id,
   * so newer turns or the number of messages inside a task cannot change its meaning. A branch
   * may have only pi context when the corresponding older task records were pruned. */
  forkCopy(sessionFile: string, forkedFile: string, boundary?: HistoryForkBoundary): string | null {
    const source = this.findSession(sessionFile);
    if (!source) return null;
    if (this.findSession(forkedFile)) throw new Error("分叉会话已存在。");
    const tasks = this.tasksOfConversation(source.id).reverse();
    const running = this.runningTaskIds();
    if (tasks.some((task) => running.has(task.id))) throw new Error("该会话正在执行任务，请等它结束或先停止再分叉。");
    let count = tasks.length;
    if (boundary) {
      const index = tasks.findIndex((task) => task.id === boundary.taskId);
      if (index < 0) throw new Error("分叉位置的任务记录已不可用。");
      count = boundary.before ? index : index + 1;
    }
    const copiedAt = new Date().toISOString();
    const id = newTaskId(copiedAt);
    const created: string[] = [];
    const copiedIds = new Set<string>();
    try {
      for (const [sequence, task] of tasks.slice(0, count).entries()) {
        const taskId = sequence === 0 ? id : newTaskId(copiedAt);
        const dir = this.dir(taskId);
        mkdirSync(dir, { recursive: true });
        created.push(dir);
        const sourceDir = this.dir(task.id);
        // The copied transcript keeps its pi entry ids. Its routing events need the new path.
        const events = this.readEvents(task.id, { strictIo: true }).map((event) =>
          "sessionFile" in event && event.sessionFile === sessionFile ? { ...event, sessionFile: forkedFile } : event);
        if (events.length) writeFileSync(join(dir, "task.jsonl"), events.map((event) => JSON.stringify(event)).join("\n") + "\n");
        for (const { file } of task.attachments ?? []) {
          try { copyFileSync(join(sourceDir, file), join(dir, file)); } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          }
        }
        this.writeMeta({ ...task, id: taskId, conversationId: id, sequence, copiedAt, sessionFile: forkedFile,
          companionRequestHash: undefined, companionRequestDeviceId: undefined });
        copiedIds.add(taskId);
      }
      const mode = tasks[count - 1]?.mode ?? (boundary ? tasks[count]?.mode : undefined) ?? source.mode;
      this.writeConversation({
        id, createdAt: copiedAt, nextSequence: Math.max(count, 1), title: source.title, starred: false,
        sessionFile: forkedFile, mode, project: source.project,
        ...(source.externalBackend || tasks.some(usesExternalBackend) ? { externalBackend: true as const } : {}),
        ...(source.containsTemporaryTurns || tasks.some((task) => task.temporary) ? { containsTemporaryTurns: true as const } : {}),
        ...(source.temporary ? { temporary: true as const } : {}),
        ...(count === 0 ? { branch: true as const } : {}),
      });
    } catch (error) {
      for (const dir of created) {
        try { rmSync(dir, { recursive: true, force: true }); } catch { /* preserve the copy failure */ }
      }
      throw error;
    }
    this.sessions().set(forkedFile, id);
    // Commit the fork before pruning. A retention failure cannot undo a published fork or restore
    // records already removed by that pruning pass; the next settlement will try again.
    try { this.prune({ keep: copiedIds }); } catch (error) { console.warn("[history] failed to prune after fork:", error); }
    return id;
  }

  conversationBySession(sessionFile: string): { id: string; mode: AgentMode; projectPath?: string } | null {
    const conversation = this.findSession(sessionFile);
    if (!conversation) return null;
    return {
      id: conversation.id, mode: conversation.mode, projectPath: conversation.project?.path,
    };
  }

  taskForSession(sessionFile: string, taskId: string): TaskMeta | null {
    const task = this.readMeta(taskId);
    const conversation = task ? this.readConversationRecord(task.conversationId) : null;
    return conversation?.sessionFile === sessionFile && task?.sessionFile === sessionFile ? task : null;
  }

  /** Only the file lookup is cached. Parse records at the disk boundary when they are used. */
  private sessions(): Map<string, string> {
    if (this.sessionIds) return this.sessionIds;
    const sessions = new Map<string, string>();
    for (const conversation of this.conversationRecords()) {
      if (conversation.sessionFile) sessions.set(conversation.sessionFile, conversation.id);
    }
    this.sessionIds = sessions;
    return sessions;
  }

  /** Every readable conversation record on disk; the session lookup and the history list share it. */
  private conversationRecords(): StoredConversation[] {
    const root = join(this.userData, "conversations");
    if (!existsSync(root)) return [];
    return readdirSync(root).flatMap((name) => {
      if (!name.endsWith(".json")) return [];
      const conversation = this.readConversationRecord(name.slice(0, -5));
      return conversation ? [conversation] : [];
    });
  }

  private findSession(sessionFile: string): StoredConversation | null {
    const id = this.sessions().get(sessionFile);
    const record = id ? this.readConversationRecord(id) : null;
    return record?.sessionFile === sessionFile ? record : null;
  }

  private tasksOfConversation(id: string, includeTemporary = true): StoredTask[] {
    return this.list().filter((task) => task.conversationId === id && (includeTemporary || !task.temporary)).sort((a, b) => b.sequence - a.sequence);
  }

  private groupTasks(): Map<string, StoredTask[]> {
    const groups = new Map<string, StoredTask[]>();
    for (const task of this.list()) {
      const existing = groups.get(task.conversationId);
      if (existing) existing.push(task);
      else groups.set(task.conversationId, [task]);
    }
    for (const tasks of groups.values()) tasks.sort((a, b) => b.sequence - a.sequence);
    return groups;
  }

  private list(): StoredTask[] {
    const root = join(this.userData, "tasks");
    if (!existsSync(root)) return [];
    return readdirSync(root, { withFileTypes: true }).flatMap((directory) => {
      const task = directory.isDirectory() ? this.readMeta(directory.name) : null;
      return task ? [task] : [];
    });
  }

  private conversationFile(id: string): string {
    return join(this.userData, "conversations", `${id}.json`);
  }

  private readConversationRecord(id: string): StoredConversation | null {
    return safeId.safeParse(id).success ? readRecord(this.conversationFile(id), id, conversationSchema) : null;
  }

  private writeConversation(conversation: StoredConversation): void {
    mkdirSync(join(this.userData, "conversations"), { recursive: true });
    writeRecord(this.conversationFile(conversation.id), conversation);
  }

  private readMeta(id: string): StoredTask | null {
    return safeId.safeParse(id).success ? readRecord(join(this.dir(id), "task.json"), id, taskSchema) : null;
  }

  private writeMeta(meta: StoredTask): void {
    writeRecord(join(this.dir(meta.id), "task.json"), meta);
  }

  private readEvents(id: string, { strictIo = false }: { strictIo?: boolean } = {}): LoggedEvent[] {
    let log: string;
    try {
      log = readFileSync(join(this.dir(id), "task.jsonl"), "utf8");
    } catch (error) {
      if (strictIo && (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return [];
    }
    return log.split("\n").flatMap((line) => {
      if (!line) return [];
      // Appends can be truncated on a crash. Skip malformed, foreign and retired event rows here.
      try {
        const decoded = eventSchema.safeParse(JSON.parse(line));
        return decoded.success ? [decoded.data] : [];
      } catch { return []; }
    });
  }

  prune({ keep, settledId }: { keep?: ReadonlySet<string>; settledId?: string } = {}): void {
    const running = this.runningTaskIds();
    const tasks = this.list().sort((a, b) => sortTime(a).localeCompare(sortTime(b)) || a.sequence - b.sequence || a.id.localeCompare(b.id));
    let excess = tasks.length - MAX_TASKS;
    if (excess <= 0) return;
    for (const task of tasks) {
      if (keep?.has(task.id) || (task.id !== settledId && running.has(task.id))) continue;
      rmSync(this.dir(task.id), { recursive: true, force: true });
      // A failed first turn may have been followed by a successful one in a mobile conversation.
      if (!task.sessionFile && !this.readConversationRecord(task.conversationId)?.sessionFile
        && !tasks.some((other) => other.id !== task.id && other.conversationId === task.conversationId && existsSync(this.dir(other.id)))) {
        rmSync(this.conversationFile(task.conversationId), { force: true });
      }
      if (--excess === 0) break;
    }
  }
}
