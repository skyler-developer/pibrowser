// Task history on disk: one directory per task under userData/tasks/<id>/, holding task.json (meta) and
// task.jsonl (every agent event of that task, one JSON object per line). The history is pruned to a
// fixed number of tasks, oldest first.

import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { CONVERSATION_TITLE_MAX, type AgentEvent, type AgentMode, type ConversationDetail, type ConversationSummary, type ProjectRef, type PromptImage, type TaskMeta, type TaskOutcome } from "../shared/ipc";
import { attachmentFor } from "./prompt-images";

/** New tasks are kept, oldest removed beyond this count. */
const MAX_TASKS = 500;

/** Conversation grouping key: tasks of one session file form one conversation, others stand alone. */
function conversationKey(task: TaskMeta): string {
  return task.sessionFile ? `session:${task.sessionFile}` : `task:${task.id}`;
}

/** task.json is read back as data, so an attachment entry only counts when it names a file this
 * store could have written; anything else is ignored instead of being joined into a path. */
const ATTACHMENT_FILE = /^attachment-\d+\.(png|jpg|gif|webp|bin)$/;

/** task.json ids are path segments (userData/tasks/<id>): begin() and forkCopy() only ever generate
 * letters, digits and dashes, so a disk record whose id has any other shape (for example "../..")
 * is quarantined like a parse failure instead of reaching a filesystem path. */
const SAFE_TASK_ID = /^[A-Za-z0-9-]+$/;

export class TaskStore {
  private readonly userData: string;

  constructor(userData: string) {
    this.userData = userData;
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
  cliReceiptDirectory(task: string): string {
    const safe = task.replace(/[^\w.-]+/g, "-").replace(/^[.-]+|[.-]+$/g, "") || "task";
    // Two distinct names can sanitise to the same segment ("a b" and "a/b"): when the name had to
    // be rewritten, a short digest of the original keeps their receipt journals apart.
    const unique = safe === task ? safe : `${safe}-${createHash("sha256").update(task).digest("hex").slice(0, 8)}`;
    return join(this.userData, "cli-tasks", unique);
  }

  begin(input: { text: string; mode: AgentMode; providerId?: string; providerName?: string; modelId?: string; modelName?: string; projectId?: string; projectName?: string; projectPath?: string; sourceUrl?: string; images?: PromptImage[]; markup?: string; htmlContent?: string }): TaskMeta {
    const startedAt = new Date();
    const id = `${startedAt.toISOString().replace(/[:.]/g, "-")}-${randomUUID()}`;
    mkdirSync(this.dir(id), { recursive: true });
    // Pasted images are stored as files beside task.json, never inside it: every history listing
    // parses all task.json files, and image bytes would make that expensive.
    const attachments = input.images?.map((image, index) => {
      const attachment = attachmentFor(index, image);
      writeFileSync(join(this.dir(id), attachment.file), Buffer.from(image.data, "base64"));
      return attachment;
    });
    const meta: TaskMeta = {
      id,
      startedAt: startedAt.toISOString(),
      text: input.text,
      mode: input.mode,
      providerId: input.providerId,
      providerName: input.providerName,
      modelId: input.modelId,
      modelName: input.modelName,
      projectId: input.projectId,
      projectName: input.projectName,
      projectPath: input.projectPath,
      ...(input.sourceUrl ? { sourceUrl: input.sourceUrl } : {}),
      ...(attachments?.length ? { attachments } : {}),
      ...(attachments?.length && input.markup ? { markup: input.markup } : {}),
      ...(input.htmlContent ? { htmlContent: input.htmlContent } : {}),
    };
    this.writeMeta(meta);
    return meta;
  }

  append(id: string, event: AgentEvent): void {
    const dir = this.dir(id);
    if (!existsSync(dir)) return;
    appendFileSync(join(dir, "task.jsonl"), `${JSON.stringify({ at: new Date().toISOString(), ...event })}\n`);
  }

  /** Records which conversation file the task ran in, so it can be continued later. A new turn of
   * a starred or renamed conversation inherits the star and the title, so pruning old turns never
   * silently loses them. */
  attachSession(id: string, sessionFile: string): void {
    const file = join(this.dir(id), "task.json");
    if (!existsSync(file)) return;
    const meta = this.readMeta(file);
    if (!meta) return;
    const earlier = this.list().find((task) => task.sessionFile === sessionFile);
    const starred = earlier?.starred;
    const title = meta.title ?? earlier?.title;
    this.writeMeta({ ...meta, sessionFile, ...(starred ? { starred } : {}), ...(title ? { title } : {}) } satisfies TaskMeta);
  }

  finish(id: string, outcome: TaskOutcome, extra: { sessionFile?: string } = {}): void {
    const file = join(this.dir(id), "task.json");
    if (!existsSync(file)) return;
    const meta = this.readMeta(file);
    if (!meta) {
      this.prune();
      return;
    }
    this.writeMeta({ ...meta, ...extra, outcome, endedAt: new Date().toISOString() } satisfies TaskMeta);
    this.prune();
  }

  /** Reads one task.json as data. A truncated, hand-corrupted or foreign-shaped file must not
   * break the history listing, finish() or prune(), so it is moved aside like settings.json and
   * skipped; an id outside the generated shapes never reaches dir(). A file that exists but cannot
   * be read at all (an I/O error) says nothing about its contents: it is skipped for this read and
   * left in place, never renamed away. */
  private readMeta(file: string): TaskMeta | null {
    let raw: string;
    try {
      raw = readFileSync(file, "utf8");
    } catch {
      return null;
    }
    try {
      const meta = JSON.parse(raw) as TaskMeta;
      if (typeof meta.id !== "string" || !SAFE_TASK_ID.test(meta.id)) throw new Error("task id is not a generated shape");
      return meta;
    } catch {
      try { renameSync(file, `${file}.corrupt`); } catch { /* unreadable file stays; it is skipped next time too */ }
      return null;
    }
  }

  /** Most recently active conversations first, where a real rename counts as activity (Tabbit moves
   * a renamed chat to the top) without changing the turn time the row shows. Tasks without a
   * session remain independent. */
  listConversations(): ConversationSummary[] {
    const conversations = new Map<string, ConversationSummary>();
    // The newest turn or rename per conversation, the key the returned list is ordered by.
    const orderAt = new Map<ConversationSummary, string>();
    const touch = (conversation: ConversationSummary, task: TaskMeta) => {
      const at = task.renamedAt && task.renamedAt > task.startedAt ? task.renamedAt : task.startedAt;
      if (at > (orderAt.get(conversation) ?? "")) orderAt.set(conversation, at);
    };
    // Turn modes per conversation in iteration order (newest first); reversed below into the
    // chronological trajectory the tooltip shows.
    const modesByKey = new Map<string, AgentMode[]>();
    for (const task of this.list()) {
      const key = conversationKey(task);
      const modes = modesByKey.get(key);
      if (modes) modes.push(task.mode);
      else modesByKey.set(key, [task.mode]);
      const existing = conversations.get(key);
      if (existing) {
        // The oldest retained turn supplies the title and ID; the newest supplies status and ordering.
        existing.id = task.id;
        existing.title = task.title ?? task.text;
        existing.turnCount += 1;
        existing.starred ||= Boolean(task.starred);
        if (task.sourceUrl) existing.sourceUrls = [...new Set([...(existing.sourceUrls ?? []), task.sourceUrl])];
        touch(existing, task);
      } else {
        const conversation: ConversationSummary = {
          id: task.id,
          title: task.title ?? task.text,
          updatedAt: task.startedAt,
          turnCount: 1,
          mode: task.mode,
          latestOutcome: task.outcome,
          starred: Boolean(task.starred),
          sessionFile: task.sessionFile,
          providerName: task.providerName,
          modelName: task.modelName,
          projectId: task.projectId,
          projectName: task.projectName,
          projectPath: task.projectPath,
          ...(task.sourceUrl ? { sourceUrls: [task.sourceUrl] } : {}),
        };
        conversations.set(key, conversation);
        touch(conversation, task);
      }
    }
    for (const [key, conversation] of conversations) {
      // Only conversations that switched modes mid-way carry the trajectory; otherwise `mode` is
      // the whole story and the tooltip stays one label. Runs of one mode collapse to their last
      // turn, so chat → local → chat reads back as its three runs with the current mode last.
      const chronological = (modesByKey.get(key) ?? []).slice().reverse();
      const trajectory = chronological.filter((mode, index) => mode !== chronological[index - 1]);
      if (trajectory.length > 1) conversation.modes = trajectory;
    }
    // A stable sort: conversations a rename did not touch keep the turn order they were built in.
    return [...conversations.values()].sort((a, b) => (orderAt.get(b) ?? "").localeCompare(orderAt.get(a) ?? ""));
  }

  /** Returns the main-recorded project for a resumed session after its recent entry was evicted. */
  projectForSession(sessionFile: string, projectId: string): ProjectRef | null {
    const task = this.list().find((candidate) => candidate.sessionFile === sessionFile && candidate.projectId === projectId && candidate.projectName && candidate.projectPath);
    return task?.projectId && task.projectName && task.projectPath
      ? { id: task.projectId, name: task.projectName, path: task.projectPath }
      : null;
  }

  readConversation(id: string): ConversationDetail | null {
    const tasks = this.list();
    const selected = tasks.find((task) => task.id === id);
    if (!selected) return null;
    const sessionFile = selected.sessionFile || undefined;
    const turns = sessionFile ? tasks.filter((task) => task.sessionFile === sessionFile).reverse() : [selected];
    return { sessionFile, turns: turns.map((task) => ({ ...task, events: this.readEvents(task.id), ...this.readImages(task) })) };
  }

  /** The prompt images of a task as data URLs (with their names) for the history replay. A missing
   * file (a record restored without its attachment) is skipped whole, name included, instead of
   * failing the history or shifting the names of the images after it. */
  private readImages(task: TaskMeta): { images?: string[]; imageNames?: string[] } {
    const images: string[] = [];
    const imageNames: string[] = [];
    for (const attachment of task.attachments ?? []) {
      if (!ATTACHMENT_FILE.test(attachment.file)) continue;
      const file = join(this.dir(task.id), attachment.file);
      if (!existsSync(file)) continue;
      images.push(`data:${attachment.mimeType};base64,${readFileSync(file).toString("base64")}`);
      // The name travels with its image, so a skipped attachment never shifts the names.
      imageNames.push(attachment.name);
    }
    return images.length ? { images, imageNames } : {};
  }

  /** Conversation grouping key: tasks of one session file form one conversation, others stand alone. */
  private tasksOfConversation(id: string): TaskMeta[] | null {
    const tasks = this.list();
    const selected = tasks.find((task) => task.id === id);
    if (!selected) return null;
    return tasks.filter((task) => conversationKey(task) === conversationKey(selected));
  }

  /** Session file of the conversation containing this task, so a delete can validate the path
   * before any record is removed. */
  conversationSessionFile(id: string): string | null {
    return this.tasksOfConversation(id)?.find((task) => task.sessionFile)?.sessionFile ?? null;
  }

  /** Stars or unstars every task of one conversation, so the flag survives per-turn pruning. */
  setStarred(id: string, starred: boolean): void {
    const tasks = this.tasksOfConversation(id);
    if (!tasks) return;
    for (const task of tasks) {
      if (Boolean(task.starred) === starred) continue;
      this.writeMeta({ ...task, starred });
    }
  }

  /** Sets the user's title on every task of one conversation, so a new turn inherits it and the
   * title survives per-turn pruning. A changed title also marks the conversation as recently active,
   * which moves it to the top of `listConversations`. Refuses a blank title or one longer than the
   * limit. */
  renameConversation(id: string, title: string): string {
    const name = title.trim();
    if (!name || name.length > CONVERSATION_TITLE_MAX) throw new Error(`会话名称须为 1–${CONVERSATION_TITLE_MAX} 个字符。`);
    const tasks = this.tasksOfConversation(id);
    if (!tasks) return name;
    // Saving the title it already has is not a rename: the conversation keeps its place.
    const renamedAt = tasks.some((task) => task.title !== name) ? new Date().toISOString() : undefined;
    for (const task of tasks) {
      if (task.title === name) continue;
      this.writeMeta({ ...task, title: name, ...(renamedAt ? { renamedAt } : {}) });
    }
    return name;
  }

  /** Removes one conversation's task records. Refuses only while one of its turns is genuinely in
   * flight (`running` holds the ids the shell knows are executing): a task without an outcome that
   * is not in flight is a crash leftover, and deleting is the way out of it. Reports the session
   * file for the shell to delete. */
  deleteConversation(id: string, running: ReadonlySet<string>): { sessionFile: string | null } | null {
    const tasks = this.tasksOfConversation(id);
    if (!tasks) return null;
    const unfinished = tasks.find((task) => !task.outcome && running.has(task.id));
    if (unfinished) throw new Error("该会话还有任务在执行，请等它结束或先停止再删除。");
    for (const task of tasks) rmSync(this.dir(task.id), { recursive: true, force: true });
    return { sessionFile: tasks.find((task) => task.sessionFile)?.sessionFile ?? null };
  }

  /** Copies a conversation's task records onto a forked session file, oldest first up to
   * `turnLimit` turns (all of them when omitted), so the fork replays through the regular history
   * pipeline and continues on the new file. Returns the fork's oldest task id. */
  forkCopy(sessionFile: string, forkedFile: string, turnLimit?: number): string | null {
    const tasks = this.list().filter((task) => task.sessionFile === sessionFile).reverse();
    if (tasks.length === 0) return null;
    const copies = turnLimit === undefined ? tasks : tasks.slice(0, turnLimit);
    if (copies.length === 0) return null;
    const now = new Date().toISOString();
    let firstId: string | null = null;
    for (const [index, task] of copies.entries()) {
      const id = `${now.replace(/[:.]/g, "-")}-fork${index}-${randomUUID()}`;
      const meta: TaskMeta = {
        ...task,
        id,
        // All turns share the fork time so the conversation lists as just-forked; the id's index
        // keeps the turns in their original order (list() breaks startedAt ties by id, descending).
        startedAt: now,
        sessionFile: forkedFile,
        starred: undefined,
      };
      mkdirSync(this.dir(id), { recursive: true });
      this.writeMeta(meta);
      const log = join(this.dir(task.id), "task.jsonl");
      if (existsSync(log)) copyFileSync(log, join(this.dir(id), "task.jsonl"));
      // The copied records keep their attachment metadata, so the fork needs the image files too.
      for (const attachment of task.attachments ?? []) {
        if (!ATTACHMENT_FILE.test(attachment.file)) continue;
        const file = join(this.dir(task.id), attachment.file);
        if (existsSync(file)) copyFileSync(file, join(this.dir(id), attachment.file));
      }
      firstId ??= id;
    }
    return firstId;
  }

  /** Conversation identity, mode and retained-turn count of a session file, for forking it. The
   * turn count feeds the alignment check that refuses a fork when records and file have drifted. */
  conversationBySession(sessionFile: string): { id: string; mode: AgentMode; projectPath?: string; turnCount: number } | null {
    const tasks = this.list().filter((task) => task.sessionFile === sessionFile);
    const latest = tasks[0];
    if (!latest) return null;
    return { id: tasks.at(-1)!.id, mode: latest.mode, turnCount: tasks.length, ...(latest.projectPath ? { projectPath: latest.projectPath } : {}) };
  }

  private list(): TaskMeta[] {
    const root = join(this.userData, "tasks");
    if (!existsSync(root)) return [];
    const tasks: TaskMeta[] = [];
    for (const name of readdirSync(root)) {
      const file = join(root, name, "task.json");
      if (!existsSync(file)) continue;
      const meta = this.readMeta(file);
      if (meta) tasks.push(meta);
    }
    return tasks.sort((a, b) => b.startedAt.localeCompare(a.startedAt) || b.id.localeCompare(a.id));
  }

  /** Writes one task.json through a temp file + rename: a crash mid-write leaves the previous
   * record instead of a truncated file that readMeta() would quarantine and hide from history. */
  private writeMeta(meta: TaskMeta): void {
    const file = join(this.dir(meta.id), "task.json");
    const temporary = `${file}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify(meta));
    renameSync(temporary, file);
  }

  private readEvents(id: string): AgentEvent[] {
    const log = join(this.dir(id), "task.jsonl");
    if (!existsSync(log)) return [];
    return readFileSync(log, "utf8")
      .split("\n")
      .filter(Boolean)
      .flatMap((line) => {
        // appendFileSync is not atomic, so a crash can leave a truncated line; one bad line must
        // not take the whole conversation's history down with it.
        try {
          return [JSON.parse(line) as AgentEvent];
        } catch {
          return [];
        }
      });
  }

  prune(): void {
    const tasks = this.list();
    for (const meta of tasks.slice(MAX_TASKS)) rmSync(this.dir(meta.id), { recursive: true, force: true });
  }
}
