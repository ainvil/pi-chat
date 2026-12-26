// One chat: supervises Pi through its adapter (providers/pi/adapter.ts), turns
// normalized events into ChatState + Items, runs ops.
import { mkdirSync, writeFileSync, rmSync, readFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { execFile } from "node:child_process";
import { commandLinesWithEnv, hasWord, programName, unwrapEnv } from "./process.ts";
import { randomUUID } from "node:crypto";
import { Timeline, toWire } from "./timeline.ts";
import type { Item, WireItem, UserSource, ImageBlock, NoticeItem, ProposalDetail } from "./timeline.ts";
import { toSpans, toSpanLines, stripAnsi } from "./ansi.ts";
import type { Span } from "./ansi.ts";
import { mergeCommands, parseBuiltin, builtins } from "./commands.ts";
import { splitSkills, typedText } from "./skill.ts";
import { parseHcEnvelope } from "./sender.ts";
import type { SkillLead, SkillRef } from "./skill.ts";
import type { Command } from "./commands.ts";
import { takeLock, releaseLock, lockHolder, pidAlive, readRegistry } from "./registry.ts";
import type { LockInfo } from "./registry.ts";
import { ChatClient, Refused } from "./client.ts";
import { PROTOCOL_VERSION } from "./server.ts";
import { EditorTexts } from "./editortext.ts";
import type { Returned } from "./editortext.ts";
import { sendFirstMessage } from "./firstmessage.ts";
import { Outcomes } from "./proposals.ts";
import type { Outcome } from "./proposals.ts";
import { FileIndex } from "./files.ts";
import { GitWatch } from "./git.ts";
import type { GitState } from "./git.ts";
import { WorkDir, agentPath } from "./workdir.ts";
import { SessionCatalog } from "./sessions.ts";
import type { SessionList } from "./sessions.ts";
import { Subagents } from "./subagents.ts";
import type { SubagentState } from "./subagents.ts";
import { loadImages } from "./clipboard.ts";
import type { Attachments } from "./attachments.ts";
import type { ImageFile } from "./imagesize.ts";
import { Renderer, warmRender } from "./render.ts";
import type { PiAdapter } from "./providers/pi/adapter.ts";
import { AgentError } from "./providers/types.ts";
import type { AdapterHost, NormalizedEvent, EventOf, Ask, AskAnswer, ModelInfo, AgentModel, ForkPoint, ClosingQuestion } from "./providers/types.ts";

export const MAX_SNAPSHOT_ITEMS = 200;
/** For the items of a snapshot or of a `history` page: a record holds at most 8 MiB. */
const MAX_PAGE_BYTES = 6 * 1024 * 1024;

type Page = { items: WireItem[]; hasOlder: boolean };
const SEND_REPLY_WAIT_MS = 1500;
const STARTUP_DIALOG_HINT_MS = 10_000;
const STARTUP_TIMEOUT_MS = 45_000;
/** How long `resume` waits for the TUI to end. Herdr ends the program of a terminal that it closes within about a second. */
const TUI_END_MS = 3000;
const COMMAND_HINT_MS = 10_000;
const CHANGE_WAIT_MS = 30_000;
// The chat shows this many of the last lines that an exited Pi printed. They have to reach back to Node's
// message, which Node prints above its stack (19 lines above the end at most, with Node 24).
const LAST_LINES = 25;
/** The error for a request that stops the agent, if another request starts or stops an agent before the old one is gone. */
const REPLACED = "Another request replaced this one while Pi was stopping.";
// A chat host's own command line (bin/herdr-chat-host, or host/main.ts run by node): not a TUI.
const CHAT_HOST = /herdr-chat-host$|host\/main\.ts$/;

export type Phase = "starting" | "idle" | "working" | "compacting" | "handoff" | "conflict" | "exited" | "error";
/** The session is in Pi's TUI: `argv` runs it, `terminal` is the TUI's terminal once the client reports it. */
export type Handoff = { argv: string[]; terminal: string | null; since: number };
/** Another live process holds the session's lock. Its `chat` and `terminal` come from the lock: a process outside any chat has no `chat`. */
export type Conflict = { chat: string | null; terminal: string | null; pid: number };
const conflictWith = (l: LockInfo | null): Conflict | null => l && { chat: l.chat ?? null, terminal: l.terminal ?? null, pid: l.pid };
export type Dialog = {
  id: string; method: "select" | "confirm" | "input" | "editor"; title: string;
  message?: string; options?: { id: string; text: string }[]; placeholder?: string; prefill?: string; timeoutAt?: number;
};
export type ChatState = {
  phase: Phase;
  error: string | null;
  cwd: string;
  sessionFile: string | null;
  sessionName: string | null;
  agentVersion: string | null;
  model: ModelInfo | null;
  thinking: string | null;
  /** The model's thinking levels, lowest first; [] = it has none, or the agent hasn't answered yet. */
  thinkingLevels: string[];
  usage: { contextTokens: number | null; contextWindow: number | null; percent: number | null; cost: number | null } | null;
  queue: Queue;
  dialog: Dialog | null;
  dialogsPending: number;
  statuses: { key: string; spans: Span[] }[];
  /** The prompt that the person is likely to send next, which an extension suggests once a run has ended. The host drops it when a run starts. */
  suggestion: string | null;
  /** The question that the agent ended its work with, until the person writes or a run starts. The chat view shows it once no run works. */
  closingQuestion: ClosingQuestion | null;
  /** In the list of subagents, `opens` names for each line the subagent whose conversation it opens (`open_subagent`), or null if it can't be opened. */
  widgets: { key: string; placement: "aboveEditor" | "belowEditor"; lines: Span[][]; opens?: (string | null)[] }[];
  title: string | null;
  commands: Command[];
  handoff: Handoff | null;
  conflict: Conflict | null;
  /** The branch of the folder (git.ts); null outside a repo. */
  git: GitState | null;
  /**
   * The agent is starting on a session whose history isn't in the timeline yet. A client
   * that already shows the conversation (a restarted host) keeps it until this clears.
   */
  historyPending: boolean;
};
/** The state as one client gets it: `editorText` is the text for its own composer (editortext.ts). */
export type ClientState = ChatState & { editorText: string | null };

const URGENT = new Set<keyof ChatState>(["phase", "dialog", "dialogsPending", "queue", "error", "handoff", "conflict"]);

/**
 * The two lanes above the composer. Steering is the agent's queue; the
 * follow-ups are the agent's (rare) then the ones the host holds until the run
 * settles. The arrays are aligned with the texts and present when a lane has
 * something: `…Ids` the host's message id (null = not the host's: it can't be
 * removed, moved or edited), `…Removable` whether the host can take it back
 * now, `…From` who sent it (an `hc send` report's `from`, null = the user;
 * present only when some entry has a sender).
 */
export type Queue = {
  steering: string[]; followUp: string[];
  steeringIds?: (string | null)[]; followUpIds?: (string | null)[];
  steeringRemovable?: boolean[]; followUpRemovable?: boolean[];
  steeringFrom?: (string | null)[]; followUpFrom?: (string | null)[];
};

export type Patch = { state: Partial<ChatState>; upsert: WireItem[]; remove: string[] };
export type Sink = {
  patch(p: Patch): void;
  snapshot(): void;
  /** The conversation of the subagent `id` went on. Only a sink that can show one takes this. */
  subagentPatch?(id: string, p: { state: Partial<SubagentState>; upsert: WireItem[] }): void;
  /** The conversation of the subagent `id` is another one now. */
  subagentSnapshot?(id: string): void;
  toast(level: "info" | "warning" | "error", text: string): void;
  bye(reason: string): void;
};

export type ChatOptions = {
  chat: string;
  cwd: string;
  session: string | null;
  adapter: PiAdapter;
  /** Where images from tool results and user messages are saved (<stateDir>/images/<chat>). */
  imageDir?: string | null;
  /** The composer's pasted and dropped images (<stateDir>/attachments/<chat>). The folder outlives this host: main.ts removes it once the chat's pane is gone. */
  attachments: Attachments;
  /** The state dir: other chats' registries (take_over) and the hand-off file (<stateDir>/handoff/<chat>.json). */
  stateDir?: string | null;
  /** The `hc` binary that watches the hand-off's terminal. */
  hcCommand?: string;
  /** Hand-off watch: poll interval, and how long to wait for the TUI's terminal before watching processes. */
  handoffPollMs?: number;
  handoffGraceMs?: number;
  log: (msg: string) => void;
  onSessionFile?: (file: string | null) => void;
  /** The branch of the folder `cwd`, each time the host has read it (git.ts); null outside a repo. */
  onBranch?: (cwd: string, git: GitState | null) => void;
  onVersion?: (v: string | null) => void;
  /** The person sent a message. The host may hold it, and send it to the agent later. */
  onOwnMessage?: () => void;
  onShutdown?: () => void;
};

/**
 * A message the host sent that its echo hasn't confirmed yet. `item`: its user
 * item, shown at send time (a queued one shows in the queue until delivered).
 * `text` and `images` (paths) are what was sent, for taking a queued one back.
 * `view`: the chat view that sent it, which gets the text back.
 */
type Sent = { source: UserSource; from?: string; view?: string; item?: string; text: string; images: string[] };
/** A follow-up the host holds until the run settles. */
type Held = { id: string; text: string; images: string[]; from?: string; view?: string };
const NO_QUEUE: EventOf<"queue_changed"> = { type: "queue_changed", steering: [], followUp: [], steeringIds: [], followUpIds: [] };
/** Unconfirmed messages kept: one whose echo never comes (aborted before its turn started) is dropped after this many newer ones. */
const MAX_UNCONFIRMED = 100;

/** The requests that a chat view sends by itself: they don't show that the person is at that view. */
const AUTOMATIC = new Set(["ack_editor_text", "set_theme", "sweep_attachments"]);

type Rec = Record<string, any>;

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** The file that a tool item wrote or edited, as the agent named it: only a call that succeeded. */
function writtenPath(it: Item | undefined): string | null {
  if (it?.kind !== "tool" || it.status !== "done") return null;
  return it.detail.type === "edit" || it.detail.type === "write" ? it.detail.path || null : null;
}

/** The file that a tool item read, wrote or edited, as the agent named it: only a call that succeeded. */
function touchedPath(it: Item): string | null {
  return it.kind === "tool" && it.status === "done" && it.detail.type === "read" ? it.detail.path || null : writtenPath(it);
}

export class Chat {
  opts: ChatOptions;
  adapter: PiAdapter;
  state: ChatState;
  timeline: Timeline;
  render: Renderer;
  private warm: Promise<unknown> = Promise.resolve();
  sinks: Sink[] = [];

  private editorTexts = new EditorTexts();
  private editorTextsChanged = false;
  private dirtyState = new Set<keyof ChatState>();
  private flushTimer: NodeJS.Timeout | null = null;
  private urgentQueued = false;

  private dialogs: Dialog[] = [];
  private dialogOptions = new Map<string, string[]>(); // dialog id -> a select's options as the extension gave them, with their ANSI
  private dialogRun = new Map<string, number>(); // dialog id -> the run it opened in
  private dialogTimers = new Map<string, NodeJS.Timeout>();

  private runActive = false;
  private runAborted = false;
  private expectRun = 0;
  private autonomousNotice: string | null = null;
  private autonomousCause: string | null = null;
  private activity = 0;
  /** By the host's message id (the adapter puts it on the echo as `clientId`). */
  private unconfirmed = new Map<string, Sent>();
  /** The agent's last queue (`queue_changed`). */
  private agentQueue: EventOf<"queue_changed"> = NO_QUEUE;
  /** Follow-ups the host holds: the next goes as a prompt when the run settles, one per run. */
  private held: Held[] = [];
  private heldSending = false;
  private retryNotice: string | null = null;
  private compactionNotice: string | null = null;
  /**
   * The compact requests that the agent hasn't answered, oldest first. A request's `ended` is set when the agent reports
   * the end of its compaction. That report already shows how the compaction ended, so the request's error is not shown again.
   */
  private compactRequests: { ended: boolean }[] = [];
  private onceRun = new Map<string, number>(); // notice key -> the run it was shown in
  private runSeq = 0;
  /** The session changes under way (see changingSession): how many there are, and the notices and composer texts that wait for their end. */
  private sessionChange: { depth: number; held: EventOf<"notice" | "editor_text">[] } | null = null;
  /** The session changes through Pi under way, each from its request to its end (see alone()). */
  private changes = new Set<Promise<unknown>>();
  private lastRunError: string | null = null;
  private ready: Promise<void> = Promise.resolve();
  /** Resolves `ready`; null once it has. */
  private readyResolve: (() => void) | null = null;
  private startupTimers: NodeJS.Timeout[] = [];
  private commandHint: NodeJS.Timeout | null = null;
  private statsBusy = false;
  private statsAgain = false;
  private lockedFile: string | null = null;
  private files: FileIndex;
  private git: GitWatch;
  private workDir: WorkDir;
  private catalog: SessionCatalog;
  subagents: Subagents;
  private outcomes: Outcomes | null;
  /** The proposed chats that this host is starting, by the proposal's id, each with the new chat. */
  private starting = new Map<string, string>();
  /** Goes up each time the host starts or stops the agent. An event or a wait that began with a lower number is out of date. */
  private generation = 0;

  constructor(opts: ChatOptions) {
    this.opts = opts;
    this.adapter = opts.adapter;
    this.outcomes = opts.stateDir ? new Outcomes(opts.stateDir) : null;
    this.timeline = this.newTimeline();
    this.render = new Renderer(opts.imageDir ?? null, (id) => this.timelines().find((t) => t.rawOutput.has(id))?.rawOutput.get(id), opts.log);
    this.subagents = new Subagents({
      tail: (file) => opts.adapter.follow(file), newTimeline: () => this.newTimeline(), added: (t) => this.showOutcomes(t), dropped: (t) => this.removeImages(t), log: opts.log,
      changed: (id, state, items) => this.sendSubagent(id, state, items),
      replaced: (id) => { for (const s of this.sinks) s.subagentSnapshot?.(id); },
    });
    this.files = new FileIndex(opts.cwd);
    this.catalog = new SessionCatalog(opts.adapter.sessions, opts.cwd, () => this.state.sessionFile);
    this.state = {
      phase: "starting", error: null, cwd: opts.cwd, sessionFile: opts.session, sessionName: null, agentVersion: null,
      model: null, thinking: null, thinkingLevels: [], usage: null, queue: { steering: [], followUp: [] }, dialog: null, dialogsPending: 0,
      statuses: [], suggestion: null, closingQuestion: null, widgets: [], title: null, commands: [],
      // Until start() knows the session: a client may connect before it runs (main.ts listens first).
      handoff: null, conflict: null, git: null, historyPending: true,
    };
    this.state.commands = this.menu();
    this.git = new GitWatch(opts.cwd, (git) => {
      if (!git) this.workDir.check(); // a worktree removed while the chat is idle
      this.set({ git });
      opts.onBranch?.(this.git.cwd, git);
    }, opts.log);
    this.workDir = new WorkDir(opts.cwd, (dir) => {
      opts.log(`following the repo ${dir}`);
      this.git.setCwd(dir);
    }, opts.log);
  }

  /** The agent's own commands, from the last `commands()`. */
  private agentCommands: unknown = [];

  /** The slash menu: the built-ins, then the agent's commands. */
  private menu(): Command[] {
    const builtin = builtins({ utility: this.adapter.utilityCommand(), tuiCommands: this.adapter.tuiCommands() });
    return mergeCommands(builtin, this.agentCommands);
  }

  /** The chat's own timeline, and those of the subagents that are open. */
  private timelines(): Timeline[] {
    return [this.timeline, ...this.subagents.timelines()];
  }

  private newTimeline(): Timeline {
    const dir = this.opts.imageDir;
    if (!dir) return new Timeline(this.opts.cwd);
    const EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/jpg": "jpg", "image/gif": "gif", "image/webp": "webp" };
    return new Timeline(this.opts.cwd, ({ itemId, n, bytes, mimeType }) => {
      const ext = EXT[mimeType.toLowerCase()];
      if (!ext) return null;
      try {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        const path = join(dir, `${itemId}-${n}.${ext}`);
        writeFileSync(path, bytes, { mode: 0o600 });
        return path;
      } catch (e) {
        this.opts.log(`could not save an image: ${errText(e)}`);
        return null;
      }
    });
  }

  // ---------------------------------------------------------------- publishing

  private set(patch: Partial<ChatState>): void {
    for (const k of Object.keys(patch) as (keyof ChatState)[]) {
      const v = patch[k];
      if (JSON.stringify(this.state[k]) === JSON.stringify(v)) continue;
      (this.state as Record<string, unknown>)[k] = v;
      this.dirtyState.add(k);
      if (URGENT.has(k)) this.urgent();
    }
    this.schedule();
  }

  /** Changes the texts for the composers. Each client gets its own (`editorTextFor`) with the next patch. */
  private changeEditorTexts(change: (t: EditorTexts) => void): void {
    change(this.editorTexts);
    this.editorTextsChanged = true;
    this.urgent();
  }

  editorTextFor(view: string): string | null {
    return this.editorTexts.for(view);
  }

  viewConnected(view: string): void {
    this.changeEditorTexts((t) => t.connected(view));
  }

  viewDisconnected(view: string): void {
    this.changeEditorTexts((t) => t.disconnected(view));
  }

  /** Something in the timeline changed: flush within 50 ms. */
  schedule(): void {
    if (this.flushTimer || this.urgentQueued) return;
    this.flushTimer = setTimeout(() => this.flush(), 50);
  }

  private urgent(): void {
    if (this.urgentQueued) return;
    this.urgentQueued = true;
    setImmediate(() => this.flush());
  }

  flush(): void {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    this.urgentQueued = false;
    if (!this.dirtyState.size && !this.timeline.dirty.size && !this.timeline.removed.size && !this.editorTextsChanged) return;
    this.editorTextsChanged = false;
    const state: Partial<ChatState> = {};
    for (const k of this.dirtyState) (state as Record<string, unknown>)[k] = this.state[k];
    this.dirtyState.clear();
    const upsert: Item[] = [];
    for (const it of this.timeline.items) if (this.timeline.dirty.has(it.id)) upsert.push(it);
    for (const it of upsert) this.render.prepare(it);
    const remove = [...this.timeline.removed];
    this.timeline.dirty.clear();
    this.timeline.removed.clear();
    const p = { state, upsert: upsert.map(toWire), remove };
    for (const s of this.sinks) s.patch(p);
  }

  snapshotData(): { state: ChatState } & Page {
    const last = this.timeline.items.length - 1;
    return { state: structuredClone(this.state), ...this.page(this.timeline, last, { before: MAX_SNAPSHOT_ITEMS - 1, after: 0 }) };
  }

  /** What a client gets when it opens a subagent. */
  subagentData(id: string): { name: string; state: SubagentState } & Page {
    const { name, state, timeline } = this.subagents.get(id);
    return { name, state, ...this.page(timeline, timeline.items.length - 1, { before: MAX_SNAPSHOT_ITEMS - 1, after: 0 }) };
  }

  private sendSubagent(id: string, state: Partial<SubagentState>, items: Item[]): void {
    for (const it of items) this.render.prepare(it);
    for (const s of this.sinks) s.subagentPatch?.(id, { state, upsert: items.map(toWire) });
  }

  /**
   * The item at `at` of the timeline `t` with up to `after` items after it, then up to `before` items before it,
   * as long as they fit in one record.
   */
  private page(t: Timeline, at: number, { before, after }: { before: number; after: number }): Page {
    const all = t.items;
    if (!all[at]) return { items: [], hasOlder: false };
    let bytes = 0;
    const fits = (it: Item): boolean => {
      this.render.prepare(it);
      bytes += JSON.stringify(toWire(it)).length;
      return bytes <= MAX_PAGE_BYTES;
    };
    fits(all[at]);
    let start = at;
    let end = at + 1;
    while (end < all.length && end - at <= after && fits(all[end]!)) end++;
    while (start > 0 && at - start < before && fits(all[start - 1]!)) start--;
    return { items: all.slice(start, end).map(toWire), hasOlder: start > 0 };
  }

  /**
   * Replace the whole timeline (new session, switch, resume). `state`: changes that go out in
   * the same snapshot (the end of historyPending must not arrive before the history).
   */
  private replaceTimeline(t: Timeline, state: Partial<ChatState> = {}): void {
    this.flush();
    const old = this.timeline;
    this.timeline = t;
    Object.assign(this.state, state, { closingQuestion: t.closingQuestion });
    t.dirty.clear();
    this.dirtyState.clear();
    for (const s of this.sinks) s.snapshot();
    this.removeImages(old, t);
    if (t !== old) void this.workDir.followLast(t.items.flatMap((it) => writtenPath(it) ?? []));
  }

  /** Removes the image files of a timeline that is gone, except those that `now` still refers to. */
  private removeImages(old: Timeline, now?: Timeline): void {
    const files = (it: Item) => (it.kind === "tool" || it.kind === "user" ? it.imageFiles ?? [] : []).map((f) => f.path);
    const keep = new Set(now?.items.flatMap(files));
    for (const p of old.items.flatMap(files)) if (!keep.has(p)) rmSync(p, { force: true });
  }

  private toast(level: "info" | "warning" | "error", text: string): void {
    for (const s of this.sinks) s.toast(level, text);
  }

  notice(level: NoticeItem["level"], text: string, source: NoticeItem["source"] = "host"): string {
    const n = this.timeline.addNotice(level, source, text);
    if (level === "error") this.urgent();
    this.schedule();
    return n.id;
  }

  // ---------------------------------------------------------------- proposed chats (proposals.ts)

  /** Puts what the person did with each proposed chat on its item, or only for the proposal `id`. */
  private showOutcomes(t: Timeline, id?: string): void {
    for (const it of t.items) {
      if (it.kind !== "tool" || it.detail.type !== "proposal" || (id !== undefined && it.detail.id !== id)) continue;
      const { type, id: own, title, reason, folder, message } = it.detail;
      const chat = this.starting.get(own);
      let outcome: Outcome | { problem: string } | null = null;
      try {
        outcome = this.outcomes?.read(own) ?? null;
      } catch (e) {
        this.opts.log(`can't read what became of the proposal ${own}: ${errText(e)}`);
        outcome = { problem: "The host can't read whether you started or dismissed this chat." };
      }
      it.detail = { type, id: own, title, reason, folder, message, state: "open", ...(chat ? { state: "starting", chat } : outcome) };
      t.touch(it.id);
    }
  }

  private proposal(item: string): ProposalDetail {
    const it = this.timelines().map((t) => t.byId.get(item)).find(Boolean);
    if (it?.kind !== "tool" || it.detail.type !== "proposal") throw new Error("No such proposal");
    return it.detail;
  }

  /** Records the outcome and shows it. Throws if the proposal has one already. */
  private settleProposal(p: ProposalDetail, outcome: Outcome): void {
    if (!this.outcomes) throw new Error("This chat has no state folder.");
    const first = this.outcomes.claim(p.id, outcome);
    if (first && outcome.state === "started") this.starting.set(p.id, outcome.chat);
    for (const t of this.timelines()) this.showOutcomes(t, p.id);
    this.urgent();
    if (first) return;
    const before = this.outcomes.read(p.id);
    throw new Error(before?.state === "dismissed" ? "This chat was dismissed already." : "This chat was started already.");
  }

  /**
   * Starts a proposed chat for the chat view `view`: `open` opens its tab, once the outcome is on disk. So a second click, a host that ends
   * now, or another chat with the same proposal never opens a second tab. Resolves as soon as the tab opens: the
   * item then says how the first message goes.
   */
  async startProposal(item: string, view: string, prepare: (cwd: string) => Promise<{ chat: string; open: () => void }>): Promise<{ chat: string }> {
    this.editorTexts.asked(view);
    const p = this.proposal(item);
    const { chat, open } = await prepare(p.folder);
    const unsure: Outcome = { state: "started", chat, problem: "The first message may not have reached the new chat." };
    this.settleProposal(p, unsure);
    open();
    void this.deliver(p, chat);
    return { chat };
  }

  private async deliver(p: ProposalDetail, chat: string): Promise<void> {
    const outcome: Outcome = { state: "started", chat };
    try {
      const disposition = await sendFirstMessage(this.opts.stateDir!, chat, p.message, this.opts.chat);
      if (disposition === "pending") outcome.problem = "Pi hasn't confirmed the first message.";
    } catch (e) {
      outcome.problem = `The first message wasn't sent. ${errText(e)}`;
      const cause = e instanceof Error && e.cause ? ` (${errText(e.cause)})` : "";
      this.opts.log(`proposal ${p.id}, chat ${chat}: ${errText(e)}${cause}`);
    }
    try {
      this.outcomes!.update(p.id, outcome);
    } catch (e) {
      this.opts.log(`can't save what became of the proposal ${p.id}: ${errText(e)}`);
    }
    this.starting.delete(p.id);
    for (const t of this.timelines()) this.showOutcomes(t, p.id);
    this.schedule();
  }

  // ---------------------------------------------------------------- agent lifecycle

  /** The adapter's view of this chat, bound to one start: events from an older process are dropped. */
  private hostFor(gen: number): AdapterHost {
    const chat = this;
    return {
      emit: (ev) => {
        if (gen === chat.generation) chat.onEvent(ev);
      },
      log: (msg) => chat.opts.log(msg),
      get running() {
        return chat.runActive;
      },
      get working() {
        return chat.state.phase === "working";
      },
    };
  }

  /**
   * Starts the agent on `sessionFile`, unless the chat can't have that session (`refuse`).
   * The new agent starts only once the last one is gone, because two would write the same session.
   */
  start(sessionFile: string | null = this.state.sessionFile): void {
    const stopped = this.stopAgent();
    const gen = ++this.generation; // once more, so that stopAgent() doesn't let go of the lock
    this.git.refresh();
    // A request that still waits for an agent that never got ready waits for this one instead.
    if (!this.readyResolve) {
      this.ready = new Promise((r) => (this.readyResolve = () => {
        this.readyResolve = null;
        r();
      }));
    }
    const refusal = this.setLock(sessionFile, stopped); // before the agent opens the session: another chat may start on it right now
    if (refusal) return this.refuse(sessionFile!, refusal);
    this.set({ phase: "starting", error: null, sessionFile, conflict: null, historyPending: sessionFile !== null });
    // The run or the error that Herdr shows is over: the stopped Pi's events don't reach onEvent() to say so.
    this.terminalState("idle");
    this.warm = warmRender().catch((e) => this.opts.log(`render warm-up failed: ${errText(e)}`)); // while the agent starts
    void this.boot(gen, sessionFile, stopped);
  }

  // ---------------------------------------------------------------- one writer per session

  /** The chat can't have the session `file`. Its phase becomes "conflict" if another live process holds the lock, and "error" if the lock can't be taken. No agent may still run. */
  private refuse(file: string, why: Conflict | Error): void {
    if (!(why instanceof Error)) return this.enterConflict(file, why);
    this.opts.log(why.message);
    if (file !== this.state.sessionFile) this.replaceTimeline(this.newTimeline());
    this.set({ sessionFile: file, conflict: null });
    this.fatal(why.message);
    this.onTerminalState("error", why.message);
    this.readyResolve?.();
  }

  private enterConflict(file: string, c: Conflict): void {
    for (const t of this.startupTimers) clearTimeout(t);
    this.releaseLock();
    if (file !== this.state.sessionFile && this.timeline.items.length) this.replaceTimeline(this.newTimeline());
    const again = this.state.phase === "conflict" && JSON.stringify(this.state.conflict) === JSON.stringify(c);
    this.set({ phase: "conflict", conflict: c, sessionFile: file, error: null, handoff: null, historyPending: false });
    this.dropQueue();
    if (!again) this.notice("warning", `${this.conflictText(c)} ${this.conflictWayOut(c)}`);
    this.terminalState("idle");
    this.opts.onSessionFile?.(file);
    this.readyResolve?.();
  }

  private conflictText(c: Conflict): string {
    if (c.chat === this.opts.chat) return `This session is open in a second host of this chat (pid ${c.pid}).`;
    if (c.chat) return `This session is open in another chat${c.terminal ? ` (terminal ${c.terminal})` : ""}.`;
    return `This session is open in Pi outside a chat (${c.terminal ? `terminal ${c.terminal}, ` : ""}pid ${c.pid}).`;
  }

  private conflictWayOut(c: Conflict): string {
    if (c.chat === this.opts.chat) return "The chat ends that host within a minute; then use resume.";
    return c.chat ? "Go to that chat, or use take_over to move it here." : "Quit it there, then use resume.";
  }

  /** take_over: close the other chat's host (through its registry), then open the session here. */
  async takeOver(): Promise<void> {
    const file = this.state.sessionFile;
    if (this.state.phase !== "conflict" || !file) throw new Error("Nothing to take over: no other chat has this session.");
    const c = conflictWith(lockHolder(file, this.opts.chat));
    if (c && pidAlive(c.pid)) {
      if (!c.chat) throw new Error(`${this.conflictText(c)} Quit it there, then use resume.`);
      await this.closeOtherChat(c);
    }
    if (this.state.sessionFile !== file) throw new Error("Another request moved this chat to another session while the other chat was closing.");
    // Unless another request has opened the session meanwhile.
    if (this.state.phase === "conflict") {
      this.set({ conflict: null });
      this.start(file);
    }
    await this.whenStarted();
    if (this.state.phase === "conflict" && this.state.conflict) throw new Error(this.conflictText(this.state.conflict));
  }

  private async closeOtherChat(c: Conflict): Promise<void> {
    const where = c.terminal ? `terminal ${c.terminal}` : c.chat;
    const reg = this.opts.stateDir && c.chat ? readRegistry(this.opts.stateDir, c.chat) : null;
    // A host that is already ending has cleared its entry, or may not answer any more. So wait until its process is gone.
    const refused: { v?: number } = {};
    if (reg?.port && reg.pid === c.pid) {
      ChatClient.connect(reg.port, reg.token, "host", 5000)
        .then((client) => client.req("shutdown", {}, 5000).finally(() => client.close()))
        .catch((e) => {
          if (e instanceof Refused) refused.v = e.v;
          this.opts.log(`shutdown of chat ${c.chat} failed: ${errText(e)}`);
        });
    } else if (!reg || reg.pid !== null) throw new Error(`Can't reach the other chat (${where}). Close it there, then use resume.`);
    const t0 = Date.now();
    while (pidAlive(c.pid)) {
      if (refused.v !== undefined) {
        throw new Error(`The other chat (${where}) runs a pi-chat whose protocol version (${refused.v}) is too far from this chat's (${PROTOCOL_VERSION}). Close it there, then use resume.`);
      }
      if (Date.now() - t0 > 15_000) throw new Error(`The other chat (${where}) did not close. Close it there, then use resume.`);
      await new Promise((r) => setTimeout(r, 100));
    }
    this.opts.log(`took the session over from chat ${c.chat} (pid ${c.pid})`);
  }

  private stalledPrefixes(): string[] {
    return ["An extension is waiting", "Pi did not answer"];
  }

  private async boot(gen: number, sessionFile: string | null, stopped: Promise<unknown>): Promise<void> {
    await stopped;
    if (gen !== this.generation) return;
    for (const t of this.startupTimers) clearTimeout(t);
    this.startupTimers = [
      setTimeout(() => {
        if (gen !== this.generation || this.state.phase !== "starting") return;
        const d = this.dialogs[0];
        if (d) {
          const msg = `An extension is waiting for input during startup, which Pi RPC can't deliver: "${d.title}". Disable that extension or answer it in the TUI${d.timeoutAt ? " (Pi will resolve it itself when its timeout runs out)" : ""}.`;
          this.set({ error: msg });
          this.notice("warning", msg);
        } else {
          this.notice("warning", "Pi is taking a long time to start.");
        }
      }, STARTUP_DIALOG_HINT_MS),
      setTimeout(() => {
        if (gen !== this.generation || this.state.phase !== "starting") return;
        if (this.dialogs.length) return; // the hint already explains it; keep waiting
        const msg = "Pi did not answer within 45 s of starting.";
        this.set({ error: msg });
        this.notice("error", msg);
      }, STARTUP_TIMEOUT_MS),
    ];
    let info: Awaited<ReturnType<PiAdapter["start"]>>;
    try {
      info = await this.adapter.start(sessionFile, this.hostFor(gen));
    } catch (e) {
      if (gen !== this.generation) return;
      if (this.adapter.alive) this.fatal(`Pi failed to start: ${errText(e)}`);
      return;
    }
    if (gen !== this.generation) return;
    await this.warm; // history and live items are rendered from here on
    if (gen !== this.generation) return;
    for (const it of this.timeline.items) if (this.render.renderedCold(it)) this.timeline.touch(it.id); // re-sent highlighted
    for (const t of this.startupTimers) clearTimeout(t);
    if (this.stalledPrefixes().some((p) => this.state.error?.startsWith(p))) this.set({ error: null });
    // A startup dialog with a timeout: the agent resolved it itself, which is how it got past startup.
    for (const d of this.dialogs.filter((d) => d.timeoutAt !== undefined)) this.removeDialog(d.id);
    this.refreshCommands();
    this.refreshStats();
    // Stay "starting" until the history is in, so a send can't race the timeline swap.
    if (sessionFile !== null || info.hasHistory) {
      try {
        const events = await this.adapter.history();
        if (gen !== this.generation) return;
        this.loadHistory(events);
      } catch (e) {
        if (gen !== this.generation) return;
        // What a client kept from before is no longer this timeline: it takes this one.
        this.replaceTimeline(this.timeline, { historyPending: false });
        this.notice("warning", `Could not load the session history: ${errText(e)}`);
      }
    } else if (this.state.historyPending) this.set({ historyPending: false });
    if (info.streaming) this.adoptRun();
    if (this.state.phase === "starting") this.set({ phase: this.runActive || info.streaming ? "working" : "idle" });
    this.readyResolve?.();
  }

  /** History's user messages with their skills split off, as live ones are. */
  private historyWithSkills(events: NormalizedEvent[]): NormalizedEvent[] {
    return events.map((ev) => (ev.type === "user_message" ? { ...ev, ...this.withSkills(ev.text, ev.skills) } : ev));
  }

  private loadHistory(events: NormalizedEvent[]): void {
    const t = this.newTimeline();
    t.load(this.historyWithSkills(events));
    this.showOutcomes(t);
    // Keep what arrived during startup (extension notices) after the history, and what the chat showed before a /reload.
    // The history has its own notices again, such as those of the compactions.
    const keep = this.timeline.items.filter((i) => i.kind === "notice" && i.source !== "compaction" && !this.timeline.loaded.has(i.id));
    for (const it of keep) {
      t.items.push(it);
      t.byId.set(it.id, it);
    }
    this.replaceTimeline(t, { historyPending: false });
  }

  /** Takes the session's lock, unless another live process holds it: returns that one. Throws if the lock can't be taken. */
  private takeLock(file: string): Conflict | null {
    try {
      return conflictWith(takeLock(file, this.opts.chat));
    } catch (e) {
      throw new Error(`Can't open this session, because the chat can't lock it: ${errText(e)}`, { cause: e });
    }
  }

  /** The chat goes on to `file`: lets go of its last session's lock, once `lastGone` resolves, and takes this one's. Returns what is in the way: the other live process that holds the lock, or the error. */
  private setLock(file: string | null, lastGone?: Promise<unknown>): Conflict | Error | null {
    if (file === this.lockedFile) return null;
    const last = this.lockedFile;
    this.lockedFile = null;
    // The last agent may still write its session until it is gone, so the chat holds that lock until then.
    if (last && lastGone) void lastGone.then(() => this.lockedFile !== last && releaseLock(last));
    else if (last) releaseLock(last);
    this.opts.onSessionFile?.(file);
    if (!file) return null;
    try {
      const other = this.takeLock(file);
      if (!other) this.lockedFile = file;
      return other;
    } catch (e) {
      return e as Error;
    }
  }

  releaseLock(): void {
    if (this.lockedFile) releaseLock(this.lockedFile);
    this.lockedFile = null;
  }

  private fatal(msg: string): void {
    this.set({ phase: "error", error: msg, historyPending: false });
    this.notice("error", msg);
    this.readyResolve?.();
  }

  /**
   * The extensions ended, with the agent or with their session, so their statuses, suggestion, widgets and title go.
   * The extensions that start next don't know of them, so they would never clear them.
   */
  private clearExtensionUi(): void {
    this.set({ statuses: [], suggestion: null, widgets: [], title: null });
    this.subagents.setList([]);
  }

  private onExit(ev: EventOf<"exited">): void {
    for (const t of this.startupTimers) clearTimeout(t);
    this.clearDialogs(false);
    this.clearExtensionUi();
    const wasStarting = this.state.phase === "starting";
    this.runActive = false;
    this.expectRun = 0;
    this.timeline.autonomous = false;
    this.timeline.closeOpen("exited");
    this.releaseLock();
    this.readyResolve?.();
    const why = ev.spawnError
      ? `Could not start Pi (${ev.command}): ${ev.spawnError}`
      : `Pi ${wasStarting ? "failed to start" : "exited"} (${ev.signal ? `signal ${ev.signal}` : `code ${ev.code}`})`;
    const tail = stripAnsi(ev.stderrTail).trim().split("\n").filter(Boolean).slice(-LAST_LINES).join("\n");
    const msg = tail ? `${why}:\n${tail}` : why;
    this.opts.log(msg);
    this.set({ phase: wasStarting || ev.spawnError ? "error" : "exited", error: msg, historyPending: false });
    this.dropQueue();
    this.onTerminalState("error", why);
    // The notice gives only the reason: Pi's lines can be many, and a new chat shows its notices in a block
    // that doesn't scroll. The banner shows them from `error`, and the log keeps them.
    this.notice("error", `${why}\nSend a message or use /reload to restart Pi on this session.`);
  }

  /**
   * Waits until the agent is gone, then lets go of the session's lock. False if another request has
   * started or stopped the agent meanwhile: the agent and the lock are then up to that request.
   */
  async stopAgent(): Promise<boolean> {
    const gen = ++this.generation;
    this.runActive = false;
    this.expectRun = 0;
    this.clearDialogs(false);
    this.clearExtensionUi();
    this.timeline.closeOpen("aborted");
    this.dropQueue();
    await this.adapter.dispose();
    if (gen !== this.generation) return false;
    this.releaseLock();
    return true;
  }

  /** Synchronous last resort (process exit handlers). */
  killAgent(): void {
    this.adapter.kill();
  }

  /** Waits until the agent answered (or exited). */
  whenReady(timeoutMs = 60_000): Promise<void> {
    return Promise.race([this.ready, new Promise<void>((r) => setTimeout(r, timeoutMs))]);
  }

  /**
   * Waits until the agent is ready or has failed to start, for 30 s at most. Throws if it failed
   * (phase "error"), but not if it needs longer, or if the chat is in a conflict or a hand-off instead.
   */
  private async whenStarted(): Promise<void> {
    await this.whenReady(30_000);
    if (this.state.phase === "error") throw new Error(this.state.error ?? "Pi failed to start");
  }

  /**
   * Waits until the session changes that started before this call have ended (see alone()). Throws if they take
   * longer than 30 s, as when an extension waits for the person to answer a dialog.
   */
  private async changesEnded(): Promise<void> {
    const before = [...this.changes]; // now, before any await: a change that starts later waits for this request instead
    if (!before.length) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<boolean>((r) => (timer = setTimeout(() => r(true), CHANGE_WAIT_MS)));
    const timedOut = await Promise.race([Promise.allSettled(before).then(() => false), late]);
    clearTimeout(timer);
    if (timedOut) throw new Error("Pi is still changing the session. Send it again once Pi is done.");
  }

  /**
   * Waits until the session changes that started before this call have ended, and until Pi has started. A message
   * or a command then reaches the session that the chat shows next. Pi takes a prompt during `new_session` on the
   * session that it leaves. The new session doesn't receive the prompt.
   */
  private async afterChanges(): Promise<void> {
    await this.changesEnded();
    if (this.state.phase === "starting") await this.whenStarted();
  }

  /**
   * Runs `f`, a session change through Pi (`new_session`, `switch_session`, `fork`), once those that started before
   * it have ended. These requests that come after it wait until `f` has ended: a message, a command, another session
   * change, the requests that set the model, the thinking level or the name, and a hand-off. A request that restarts
   * Pi doesn't wait: the later one of two restarts wins. Nor do `abort` and the answer to a dialog, which may be what
   * the change waits for.
   */
  private alone<T>(f: () => Promise<T>): Promise<T> {
    const p = this.afterChanges().then(f);
    this.changes.add(p);
    const done = () => this.changes.delete(p);
    p.then(done, done);
    return p;
  }

  // ---------------------------------------------------------------- events

  private onEvent(ev: NormalizedEvent): void {
    switch (ev.type) {
      case "heartbeat":
        this.activity++;
        return;
      case "run_started":
        this.onRunStart();
        return;
      case "run_settled":
        this.settle(ev.aborted);
        return;
      case "run_cause":
        this.setCause(ev.text);
        return;
      case "turn_end":
        this.refreshStats();
        return;
      case "queue_changed":
        this.agentQueue = ev;
        this.publishQueue();
        return;
      case "user_message":
        if (ev.source) {
          this.timeline.apply({ ...ev, ...this.withSkills(ev.text, ev.skills) });
          this.schedule();
        } else this.onUserEcho(ev);
        return;
      case "compaction":
        this.onCompaction(ev);
        return;
      case "retry":
        this.onRetry(ev);
        return;
      case "notice":
      case "editor_text":
        if (this.sessionChange) this.sessionChange.held.push(ev);
        else if (ev.type === "notice") this.onNotice(ev);
        else this.changeEditorTexts((t) => t.replace(ev.text));
        return;
      case "ask":
        this.onAsk(ev.ask);
        return;
      case "status": {
        const statuses = new Map(this.state.statuses.map((s) => [s.key, s]));
        if (ev.text !== null) statuses.set(ev.key, { key: ev.key, spans: toSpans(ev.text.replace(/\n/g, " ")) });
        else statuses.delete(ev.key);
        this.set({ statuses: [...statuses.values()] });
        return;
      }
      case "suggestion":
        // A suggestion can come before Pi says that the run has ended, as when another extension's agent_settled handler is slow.
        // The chat view shows the suggestion only once no run works.
        this.set({ suggestion: ev.text });
        this.refreshStats(); // the extension has added the call to the session's cost
        return;
      case "widget": {
        const widgets = new Map(this.state.widgets.map((w) => [w.key, w]));
        const opens = ev.subagents?.slice(0, 200).map((a) => (a.sessionFile ? a.id : null));
        if (ev.lines) widgets.set(ev.key, { key: ev.key, placement: ev.placement, lines: toSpanLines(ev.lines.slice(0, 200)), ...(opens ? { opens } : {}) });
        else widgets.delete(ev.key);
        this.set({ widgets: [...widgets.values()] });
        if (ev.subagents) this.subagents.setList(ev.subagents);
        return;
      }
      case "title":
        this.set({ title: ev.text ? stripAnsi(ev.text) : null });
        return;
      case "extension_ui_cleared":
        // Like Pi's terminal UI, this doesn't answer the old session's asks: their extensions have ended.
        this.clearDialogs(false);
        this.clearExtensionUi();
        return;
      case "session": {
        if (ev.name !== undefined) this.set({ sessionName: ev.name });
        if (ev.file === undefined) return;
        const refusal = this.setLock(ev.file);
        if (!refusal) return this.set({ sessionFile: ev.file });
        // Pi opened this session by itself: an extension's command or the user's Pi arguments (`--continue`) made it do so.
        void this.stopAgent().then((last) => {
          if (last) this.refuse(ev.file!, refusal); // else another agent has started meanwhile (`resume`)
        });
        return;
      }
      case "model":
        this.set({ model: ev.model });
        return;
      case "thinking_levels":
        this.set({ thinkingLevels: ev.levels });
        return;
      case "thinking":
        this.set({ thinking: ev.level });
        return;
      case "version":
        this.set({ agentVersion: ev.version });
        this.opts.onVersion?.(ev.version);
        return;
      case "exited":
        this.onExit(ev);
        return;
    }
    if (this.timeline.apply(ev)) {
      if (ev.type === "assistant_end" && ev.stopReason === "error") this.lastRunError = ev.error ?? "error";
      if (ev.type === "tool_ended") {
        const path = writtenPath(this.timeline.items.findLast((it) => it.kind === "tool" && it.toolCallId === ev.callId));
        if (path) void this.workDir.follow(path);
      }
      this.set({ closingQuestion: this.timeline.closingQuestion });
      this.schedule();
    }
  }

  private onNotice(ev: EventOf<"notice">): void {
    if (ev.once === "run") {
      const key = `${ev.source}:${ev.level}`;
      if (this.onceRun.get(key) === this.runSeq) return;
      this.onceRun.set(key, this.runSeq);
    }
    this.notice(ev.level, ev.text, ev.source);
  }

  /** The lanes: the agent's queue, then the follow-ups the host holds, with each one's id, sender and whether it can be taken back. */
  private publishQueue(): void {
    const ev = this.agentQueue;
    // A queued text in an `hc send` envelope (one the agent queued itself) shows without it, its sender in `…From`.
    const steeringEnv = ev.steering.map((x) => parseHcEnvelope(x));
    const followUpEnv = [...ev.followUp, ...this.held.map((h) => h.text)].map((x) => parseHcEnvelope(x));
    const steering = steeringEnv.map((e) => e.text);
    const followUp = followUpEnv.map((e) => e.text);
    if (!steering.length && !followUp.length) {
      this.set({ queue: { steering: [], followUp: [] } });
      return;
    }
    const steeringIds = ev.steeringIds;
    const followUpIds = [...ev.followUpIds, ...this.held.map((h) => h.id)];
    const fromOf = (id: string | null): string | null => (id && (this.unconfirmed.get(id)?.from ?? this.held.find((h) => h.id === id)?.from)) || null;
    const q: Queue = {
      steering, followUp, steeringIds, followUpIds,
      steeringRemovable: steeringIds.map((id) => this.removable(id)), followUpRemovable: followUpIds.map((id) => this.removable(id)),
    };
    const steeringFrom = steeringIds.map((id, i) => fromOf(id) ?? steeringEnv[i]!.from ?? null);
    const followUpFrom = followUpIds.map((id, i) => fromOf(id) ?? followUpEnv[i]!.from ?? null);
    if ([...steeringFrom, ...followUpFrom].some(Boolean)) Object.assign(q, { steeringFrom, followUpFrom });
    this.set({ queue: q });
  }

  /** The host can take this queued message back now: one it holds, or one in the agent's queue that the adapter can remove. */
  private removable(id: string | null): boolean {
    if (!id) return false;
    if (this.held.some((h) => h.id === id)) return true;
    return this.unconfirmed.has(id) && this.adapter.alive && this.adapter.canRemoveQueued(id);
  }

  /**
   * The agent's queue is gone (it exited, or another writer has the session). Its texts go back to
   * the composer, then the held follow-ups, in the order `abort()` restores them.
   */
  private dropQueue(): void {
    const q = this.agentQueue;
    this.returnToComposer(this.forgetQueue(q, [...q.steering, ...q.followUp]));
    this.returnHeld();
    this.publishQueue();
  }

  /**
   * The agent's queue `q` is gone, and `texts` were in it. None of its messages will be echoed, so
   * the host forgets them; a held follow-up it sent as a prompt stays, since its echo may still come.
   * The texts go back without an `hc send` envelope, as the queue's lane showed them.
   */
  private forgetQueue(q: EventOf<"queue_changed">, texts: string[]): Returned[] {
    const ids = [...q.steeringIds, ...q.followUpIds];
    const queued = [...q.steering, ...q.followUp].map((text, i) => ({ text, view: this.unconfirmed.get(ids[i] ?? "")?.view ?? null }));
    for (const id of ids) if (id) this.unconfirmed.delete(id);
    this.agentQueue = NO_QUEUE;
    // The agent may have taken messages from the front of its queue since it reported `q`: so match from the end.
    const back = [...texts].reverse().map((text) => {
      const i = queued.findLastIndex((m) => m.text === text);
      const view = i < 0 ? null : queued.splice(i, 1)[0]!.view;
      return { text: parseHcEnvelope(text).text, view };
    });
    return back.reverse();
  }

  /** The held follow-ups go back to the composer, unsent: the run was stopped or failed, or the agent went away. */
  private returnHeld(): void {
    if (!this.held.length) return;
    this.returnToComposer(this.takeHeld());
    this.publishQueue();
  }

  private takeHeld(): Returned[] {
    const texts = this.held.map((h) => ({ text: h.text, view: h.view ?? null }));
    this.held = [];
    return texts;
  }

  /** Unsent text goes back to the composer that it came from (`editorText`), after any not yet acknowledged. */
  private returnToComposer(texts: Returned[]): void {
    if (texts.length) this.changeEditorTexts((t) => t.add(texts));
  }

  /** Idle with follow-ups held: send the next one as a prompt. One per run; the next waits for this one's run to settle. */
  private drainHeld(): void {
    if (this.busy || this.heldSending || !this.held.length || !this.adapter.alive) return;
    // Until `send` answers (it may wait for images before the phase says working), no second one goes.
    this.heldSending = true;
    const h = this.held.shift()!;
    this.publishQueue();
    let returned = false;
    const giveBack = () => {
      if (returned) return;
      returned = true;
      this.returnToComposer([{ text: h.text, view: h.view ?? null }]);
    };
    this.send({ text: h.text, images: h.images, mode: "auto", source: "queued", from: h.from, view: h.view }, { onRejected: giveBack })
      .catch((e) => {
        if (!returned) this.notice("error", `Could not send the follow-up: ${errText(e)}`);
        giveBack();
      })
      .finally(() => {
        this.heldSending = false;
        this.drainHeld(); // its run may have settled already
      });
  }

  private onCompaction(ev: EventOf<"compaction">): void {
    if (ev.phase === "start") {
      this.compactionNotice = this.timeline.addNotice("info", "compaction", ev.reason === "overflow" ? "Context overflow: compacting the conversation…" : "Compacting the conversation…").id;
      this.set({ phase: "compacting" });
      this.schedule();
      return;
    }
    const text = ev.outcome === "done"
      ? `Compacted the conversation: ${Math.round((ev.tokensBefore ?? 0) / 1000)}k → ${Math.round((ev.tokensAfter ?? 0) / 1000)}k tokens.`
      : ev.outcome === "aborted"
        ? "Compaction cancelled."
        : ev.error ?? "Compaction failed.";
    const level = ev.outcome === "failed" ? "error" : "info";
    if (this.compactionNotice) this.timeline.updateNotice(this.compactionNotice, { text, level, summary: ev.summary });
    else this.timeline.addNotice(level, "compaction", text, undefined, ev.summary);
    this.compactionNotice = null;
    const request = this.compactRequests.find((r) => !r.ended);
    if (request) request.ended = true;
    this.set({ phase: this.runActive ? "working" : "idle" });
    this.refreshStats();
    if (!this.runActive && this.held.length) this.drainHeld();
    else if (!this.runActive) this.terminalState("idle");
  }

  private onRetry(ev: EventOf<"retry">): void {
    if (ev.phase === "start") {
      const text = `Retrying (attempt ${ev.attempt}/${ev.maxAttempts ?? "?"}) in ${Math.round(ev.delayMs / 100) / 10} s: ${ev.error}`;
      if (this.retryNotice) this.timeline.updateNotice(this.retryNotice, { text, level: "warning" });
      else this.retryNotice = this.timeline.addNotice("warning", "retry", text).id;
      this.schedule();
      return;
    }
    // Pi may report the failed attempt as an errored message before retrying; a successful retry supersedes it.
    if (ev.success) this.lastRunError = null;
    const text = ev.success ? `Retry succeeded (attempt ${ev.attempt ?? "?"}).` : `Retry failed: ${ev.error ?? "error"}`;
    if (this.retryNotice) this.timeline.updateNotice(this.retryNotice, { text, level: ev.success ? "info" : "error" });
    else this.timeline.addNotice(ev.success ? "info" : "error", "retry", text);
    this.retryNotice = null;
    this.schedule();
  }

  /** The core follows a run that Pi reports as under way. If Pi never says that the run is over, a probe settles it. */
  private adoptRun(): void {
    if (this.runActive) return;
    this.runActive = true;
    this.adapter.watchRun();
  }

  private onRunStart(): void {
    if (this.runActive) return; // a nested low-level run (retry, follow-up) in the same session-level run
    this.runActive = true;
    this.runAborted = false;
    this.runSeq++;
    this.lastRunError = null;
    this.clearCommandHint();
    if (this.expectRun > 0) {
      this.expectRun--;
      this.timeline.autonomous = false;
      this.autonomousNotice = null;
    } else {
      this.timeline.autonomous = true;
      this.autonomousCause = null;
      this.autonomousNotice = this.timeline.addNotice("info", "host", "Pi started a run on its own.").id;
    }
    this.timeline.dropClosingQuestion();
    this.set({ phase: "working", suggestion: null, closingQuestion: null });
    this.terminalState("working");
  }

  private setCause(text: string): void {
    if (!this.autonomousNotice || this.autonomousCause) return;
    this.autonomousCause = text;
    this.timeline.updateNotice(this.autonomousNotice, { text });
  }

  /** A user message's skills: the adapter's, else the ones its text starts with (by the chat's skill commands). */
  private withSkills(text: string, skills?: SkillRef[]): { text: string; skills?: SkillRef[] } {
    if (skills?.length) return { text, skills };
    const lead = this.skillLead(text);
    return lead ? { text: lead.rest, skills: lead.skills } : { text };
  }

  /** The skills `text` starts with, by the chat's skill commands. */
  private skillLead(text: string): SkillLead | null {
    return splitSkills(text, this.state.commands.filter((c) => c.source === "skill").map((c) => c.name));
  }

  /** The echo of a message: confirms (and enriches) the item `send` showed, adds a queued one's, or adds one from elsewhere. */
  private onUserEcho(ev: EventOf<"user_message">): void {
    // Also a message that a run took in while it worked: it may have answered the question already.
    this.timeline.dropClosingQuestion();
    this.set({ closingQuestion: null });
    const p = ev.clientId ? this.unconfirmed.get(ev.clientId) : undefined;
    if (p) this.unconfirmed.delete(ev.clientId!);
    const shown = p?.item ? this.timeline.get(p.item) : undefined;
    const { text, skills } = this.withSkills(ev.text, ev.skills);
    if (shown?.kind === "user") this.timeline.confirmUser(shown, text, ev.imageBlocks ?? [], ev.ts, skills);
    // Not one the chat sent: an extension's when the adapter names one as its sender, else a send the chat no longer tracks or one too large to read.
    else this.timeline.addUser(text, ev.images, p ? p.source : ev.from ? "extension" : "external", p?.from ?? ev.from, ev.ts ?? Date.now(), ev.imageBlocks ?? [], skills);
    if (p?.from) this.setCause(`Started by a message from ${p.from}.`);
    else if (!p) this.setCause("Started by an extension message.");
    this.schedule();
  }

  private settle(aborted: boolean): void {
    const wasRun = this.runActive || this.state.phase === "working";
    // A dialog opened inside this run can't outlive it (an aborted hook); cancel it.
    for (const [id, run] of [...this.dialogRun]) {
      if (run === this.runSeq) {
        this.adapter.answer(id, { cancelled: true });
        this.removeDialog(id);
      }
    }
    this.runActive = false;
    this.expectRun = 0;
    this.timeline.autonomous = false;
    this.autonomousNotice = null;
    const stopped = aborted || this.runAborted;
    this.timeline.closeOpen(stopped ? "aborted" : "settled");
    if (this.state.phase === "working" || this.state.phase === "starting") this.set({ phase: "idle" });
    this.clearCommandHint();
    this.refreshStats();
    this.workDir.check(); // a worktree removed during the run
    this.git.refresh(); // a repo the run made, or a switch the watcher missed
    this.schedule();
    // Stopped (from elsewhere: our own abort took them already) or failed: the follow-ups wait in the composer.
    if (stopped || this.lastRunError) this.returnHeld();
    // The next follow-up continues the work: no "done" in between.
    if (this.held.length && this.adapter.alive) return this.drainHeld();
    if (wasRun) this.terminalState(stopped ? "idle" : this.lastRunError ? "error" : "done", this.lastRunError ?? undefined);
  }

  // ---------------------------------------------------------------- dialogs (asks)

  private onAsk(ask: Ask): void {
    const id = ask.id;
    const title = stripAnsi(ask.title) || "Pi asks";
    const d: Dialog = { id, method: ask.kind, title };
    if (typeof ask.message === "string") d.message = stripAnsi(ask.message);
    if (Array.isArray(ask.options)) {
      d.options = ask.options.map((o, i) => ({ id: String(i), text: stripAnsi(o) }));
      this.dialogOptions.set(id, ask.options);
    }
    if (typeof ask.placeholder === "string") d.placeholder = stripAnsi(ask.placeholder);
    if (typeof ask.prefill === "string") d.prefill = stripAnsi(ask.prefill);
    if (ask.timeoutAt !== undefined) {
      d.timeoutAt = ask.timeoutAt;
      // The agent resolves it itself at the timeout; drop it then.
      this.dialogTimers.set(id, setTimeout(() => this.removeDialog(id), Math.max(0, ask.timeoutAt - Date.now())));
    }
    this.dialogs.push(d);
    if (this.runActive) this.dialogRun.set(id, this.runSeq);
    this.clearCommandHint();
    this.syncDialogs();
  }

  private syncDialogs(): void {
    this.set({ dialog: this.dialogs[0] ?? null, dialogsPending: this.dialogs.length });
    const d = this.dialogs[0];
    if (d) this.terminalState("blocked", d.title);
    else this.terminalState(this.runActive || this.state.phase === "working" || this.state.phase === "compacting" ? "working" : "idle");
  }

  private removeDialog(id: string): boolean {
    const i = this.dialogs.findIndex((d) => d.id === id);
    const t = this.dialogTimers.get(id);
    if (t) clearTimeout(t);
    this.dialogTimers.delete(id);
    this.dialogRun.delete(id);
    this.dialogOptions.delete(id);
    if (i < 0) return false;
    this.dialogs.splice(i, 1);
    this.syncDialogs();
    return true;
  }

  private clearDialogs(answer: boolean): void {
    for (const d of [...this.dialogs]) {
      if (answer) this.adapter.answer(d.id, { cancelled: true });
      this.removeDialog(d.id);
    }
  }

  /** The terminal title: session name, else the extension title, else the first prompt, else "Pi". */
  chatTitle(): string {
    const pick = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
    const name = pick(this.state.sessionName) || pick(this.state.title);
    if (name) return name;
    const first = this.timeline.items.find((i) => i.kind === "user");
    const text = first && first.kind === "user" ? pick(first.text) || pick(typedText("", first.skills)) : "";
    if (text) return text.length > 60 ? text.slice(0, 59) + "…" : text;
    return "Pi";
  }

  // ---------------------------------------------------------------- terminal status hook

  onTerminalState: (state: "working" | "blocked" | "done" | "error" | "idle", msg?: string) => void = () => {};
  private terminalState(state: "working" | "blocked" | "done" | "error" | "idle", msg?: string): void {
    if (this.dialogs.length && state !== "blocked") {
      this.onTerminalState("blocked", this.dialogs[0]!.title);
      return;
    }
    // A turn's end: its last items reach the terminal first, so `hc wait` then `hc read` has the answer.
    if (state !== "working") this.flush();
    this.onTerminalState(state, msg ?? (state === "working" || state === "done" ? this.state.sessionName ?? undefined : undefined));
  }

  // ---------------------------------------------------------------- stats & commands

  private refreshStats(): void {
    if (!this.adapter.alive) return;
    if (this.statsBusy) {
      this.statsAgain = true;
      return;
    }
    this.statsBusy = true;
    this.adapter
      .usage()
      .then((u) => {
        this.set({
          usage: {
            contextTokens: u.contextTokens,
            contextWindow: u.contextWindow ?? this.state.model?.contextWindow ?? null,
            percent: u.percent,
            cost: u.cost,
          },
        });
      })
      .catch(() => {})
      .finally(() => {
        this.statsBusy = false;
        if (this.statsAgain) {
          this.statsAgain = false;
          this.refreshStats();
        }
      });
  }

  private refreshCommands(): void {
    if (!this.adapter.alive) return;
    this.adapter
      .commands()
      .then((list) => {
        this.agentCommands = list;
        this.set({ commands: this.menu() });
      })
      .catch(() => {});
  }

  private clearCommandHint(): void {
    if (this.commandHint) clearTimeout(this.commandHint);
    this.commandHint = null;
  }

  // ---------------------------------------------------------------- ops

  private requireAgent(): PiAdapter {
    if (!this.adapter.alive) {
      if (this.state.phase === "handoff") {
        const t = this.state.handoff?.terminal;
        throw new Error(`Pi is open in the terminal UI${t ? ` (terminal ${t})` : ""}. Quit it there, or use resume (Return to chat) to come back.`);
      }
      if (this.state.phase === "conflict" && this.state.conflict) throw new Error(`${this.conflictText(this.state.conflict)} ${this.conflictWayOut(this.state.conflict)}`);
      throw new Error("Pi is not running. Use /reload to restart it.");
    }
    return this.adapter;
  }

  private get busy(): boolean {
    return this.runActive || this.state.phase === "working" || this.state.phase === "compacting";
  }

  /**
   * `onRejected`: the agent refused the message after it was sent, or exited before it replied (the
   * timeline item is gone again). `unheard`: `send` has answered without an error (`pending`), so its
   * caller won't learn of it: the caller gives the text back if it is anyone's to keep.
   */
  async send(args: { text?: string; images?: string[]; mode?: string; source?: UserSource; from?: string; view?: string }, opts: { onRejected?: (unheard: boolean) => void } = {}): Promise<{ disposition: string }> {
    const text = String(args.text ?? "");
    const imagePaths = Array.isArray(args.images) ? args.images.map(String) : [];
    if (!text.trim() && !imagePaths.length) throw new Error("Nothing to send");
    // A follow-up while working: the host holds it (a command too: it runs after the run) and sends it when the run settles.
    // The host doesn't hold a follow-up during a session change. The change ends the run and drops what the host holds.
    // Such a follow-up waits for the change instead (below).
    if (args.mode === "followUp" && this.busy && this.adapter.alive && !this.changes.size) {
      this.held.push({ id: randomUUID(), text, images: imagePaths, ...(args.from ? { from: args.from } : {}), view: args.view });
      this.publishQueue();
      return { disposition: "queued" };
    }
    const builtin = imagePaths.length ? null : parseBuiltin(text, this.state.commands.filter((c) => c.source === "builtin"));
    if (builtin) {
      await this.runBuiltin(builtin.name, builtin.rest);
      // No run, so no settle sends the next follow-up (a compaction's end does).
      if (builtin.name !== "compact") this.drainHeld();
      return { disposition: "handled" };
    }
    await this.afterChanges();
    if (this.state.phase === "exited" || (this.state.phase === "error" && !this.adapter.alive)) this.start();
    if (this.state.phase === "starting") await this.whenStarted();
    const agent = this.requireAgent();
    let message = text;
    let images: ImageBlock[] = imagePaths.length ? (await loadImages(imagePaths)).map((i) => ({ data: i.data, mimeType: i.mimeType })) : [];
    if (images.length && this.state.model && !this.state.model.input.includes("image")) {
      message += (message ? "\n\n" : "") + imagePaths.map((p) => `[Image available at: ${p}]`).join("\n");
      images = [];
    }
    const mode = args.mode === "steer" || args.mode === "followUp" ? args.mode : "auto";
    const working = this.busy;
    const source: UserSource = working ? "queued" : args.source ?? "composer";
    // The message is on the timeline at once (the agent may echo it seconds later, when its turn starts); the echo confirms it.
    const id = randomUUID();
    const sent: Sent = { source, text, images: imagePaths, ...(args.from ? { from: args.from } : {}), view: args.view };
    // One split: the pills shown and the skills the agent gets.
    const lead = this.skillLead(message);
    if (!working) {
      sent.item = this.timeline.addUser(lead ? lead.rest : message, images.length, source, args.from, Date.now(), images, lead?.skills).id;
      this.urgent();
    }
    this.unconfirmed.set(id, sent);
    if (this.unconfirmed.size > MAX_UNCONFIRMED) this.unconfirmed.delete(this.unconfirmed.keys().next().value!);
    const counted = !working;
    if (counted) {
      this.expectRun++;
      this.set({ phase: "working" });
      this.terminalState("working");
    }
    const isCommand = /^\/\S/.test(message);
    if (isCommand) {
      this.clearCommandHint();
      const rev = this.activity;
      this.commandHint = setTimeout(() => {
        if (rev === this.activity && !this.dialogs.length) {
          this.notice("warning", `${message.split(/\s/)[0]} hasn't answered. It may need Pi's terminal UI: use /tui to open the session there, or press Esc to stop.`);
        }
      }, COMMAND_HINT_MS);
    }
    let undone = false;
    const undo = () => {
      if (undone) return;
      undone = true;
      this.unconfirmed.delete(id);
      if (sent.item && this.timeline.remove(sent.item)) this.schedule();
      if (counted && this.expectRun > 0 && !this.runActive) {
        this.expectRun--;
        if (this.expectRun === 0 && this.state.phase === "working") {
          this.set({ phase: "idle" });
          this.terminalState("idle");
        }
      }
    };
    // The chat stops expecting a run as soon as Pi says it handled the command, before a run that the command starts.
    const reply = agent.prompt({ id, text: message, ...(lead ? { lead } : {}), images, mode, busy: working, onHandled: undo }).then(async (d) => {
      if (isCommand) this.clearCommandHint();
      if (d.disposition === "handled") {
        // The command put Pi on another session (an extension's `ctx.newSession()`): the chat shows that one, as after /new.
        // If another chat holds that session, the chat has stopped Pi and shows why instead (the "session" event).
        if (d.sessionChanged && this.adapter.alive) {
          await this.afterSessionChange();
          // The command started a run in the new session and didn't wait for it, so Pi still works.
          if (d.streaming && this.adapter.alive) {
            this.adoptRun();
            this.set({ phase: "working" });
            this.terminalState("working");
          }
        }
        // An extension command answered without a run: no settle will send the next follow-up.
        this.drainHeld();
      }
      return { disposition: String(d.disposition) };
    });
    const exited = (e: unknown) => e instanceof AgentError && e.agentExited;
    // `send` answers `pending` if the agent hasn't replied in SEND_REPLY_WAIT_MS.
    let answeredPending = false;
    let pendingTimer: ReturnType<typeof setTimeout> | undefined;
    const pending = new Promise<{ disposition: string }>((r) => {
      pendingTimer = setTimeout(() => {
        answeredPending = true;
        r({ disposition: "pending" });
      }, SEND_REPLY_WAIT_MS);
    });
    reply.catch((e) => {
      if (isCommand) this.clearCommandHint();
      undo();
      opts.onRejected?.(answeredPending || exited(e));
      if (!exited(e)) {
        this.toast("error", errText(e));
        this.notice("error", `Pi rejected the message: ${errText(e)}`);
      }
    });
    // The agent exiting before it replies is reported by the exit notice, not as a failed send.
    const settled = reply
      .catch((e) => {
        if (exited(e)) return { disposition: "pending" };
        throw e;
      })
      .finally(() => clearTimeout(pendingTimer));
    return Promise.race([settled, pending]);
  }

  private async runBuiltin(name: string, rest: string): Promise<void> {
    switch (name) {
      case "compact":
        return this.compact(rest || undefined);
      case "new":
      case "clear":
        return this.newSession();
      case "name":
        if (!rest) throw new Error("Usage: /name <name>");
        return this.setName(rest);
      case "reload":
        return this.resume();
      case "model": {
        const m = /^([^/\s]+)\/(\S+)$/.exec(rest);
        if (m) return this.setModel(m[1]!, m[2]!);
        break;
      }
      case "thinking":
        if (rest) return this.setThinking(rest);
        break;
    }
    this.toast("info", `/${name} is available in the chat window.`);
  }

  /**
   * `restored`: the queued texts for the composer of `view`, which asked. The texts for other views go to
   * their `editorText`, and so do all texts if no view asked.
   */
  async abort(view?: string): Promise<{ restored: string[] }> {
    if (!this.adapter.alive) return { restored: [] };
    // The held follow-ups first: none of them may start a run when this one settles.
    const held = this.takeHeld();
    // Its ids before `clear_queue`: the agent may report the emptied queue before it answers.
    const queue = this.agentQueue;
    const texts = [...this.forgetQueue(queue, await this.adapter.clearQueue()), ...held];
    const isFor = (t: Returned) => view !== undefined && this.editorTexts.recipient(t.view) === view;
    this.returnToComposer(texts.filter((t) => !isFor(t)));
    this.publishQueue();
    // Before the dialogs' cancels: a tool that waits on one then knows that the run was stopped, not its question skipped.
    if (this.busy || this.expectRun > 0) {
      this.runAborted = true;
      this.adapter.abort();
    }
    this.clearDialogs(true);
    return { restored: texts.filter(isFor).map((t) => t.text) };
  }

  // ---------------------------------------------------------------- the queue's rows

  /** Takes a queued message out of its lane: a held follow-up, or one the agent lets go of. Its text and images are returned. */
  private async takeQueued(id: string): Promise<{ lane: "steer" | "followUp"; text: string; images: string[]; from?: string; view?: string }> {
    if (!id) throw new Error("Which message? Pass `message`: its id from state.queue");
    const i = this.held.findIndex((h) => h.id === id);
    if (i >= 0) {
      const [h] = this.held.splice(i, 1);
      this.publishQueue();
      return { lane: "followUp", text: h!.text, images: h!.images, ...(h!.from ? { from: h!.from } : {}), view: h!.view };
    }
    const q = this.agentQueue;
    const lane = q.steeringIds?.includes(id) ? "steer" : q.followUpIds?.includes(id) ? "followUp" : null;
    const sent = this.unconfirmed.get(id);
    if (!lane || !sent) throw new Error("That message is no longer queued");
    if (!this.adapter.alive || !this.adapter.canRemoveQueued(id)) {
      throw new Error("Pi can't take back a message it already has: it gets it at its next step.");
    }
    if (!(await this.adapter.removeQueued(id))) throw new Error("Too late: Pi already took that message.");
    this.unconfirmed.delete(id);
    this.publishQueue();
    return { lane, text: sent.text, images: sent.images, ...(sent.from ? { from: sent.from } : {}), view: sent.view };
  }

  /** queue_remove: the row's ×. */
  async queueRemove(id: string): Promise<Record<string, never>> {
    await this.takeQueued(id);
    return {};
  }

  /** queue_edit: a click on the row. It leaves the queue; its text and images go back to the composer, and sending again re-queues it. */
  async queueEdit(id: string): Promise<{ text: string; images: string[] }> {
    const m = await this.takeQueued(id);
    return { text: m.text, images: m.images };
  }

  /** queue_move: the row's ⇄. A follow-up becomes a steer now; a steer the agent gives back waits for the run's end. */
  async queueMove(id: string, to: string): Promise<Record<string, never>> {
    if (to !== "steer" && to !== "followUp") throw new Error("queue_move needs `to`: \"steer\" or \"followUp\"");
    const inLane = to === "steer" ? this.agentQueue.steeringIds.includes(id) : this.held.some((h) => h.id === id) || this.agentQueue.followUpIds.includes(id);
    if (inLane) return {};
    const m = await this.takeQueued(id);
    const args = { text: m.text, images: m.images, ...(m.from ? { from: m.from } : {}), view: m.view };
    // It has left its lane: rejected, it goes back to the composer, as a held follow-up does (drainHeld).
    const onRejected = () => this.returnToComposer([{ text: m.text, view: m.view ?? null }]);
    if (to === "steer") await this.send({ ...args, mode: "steer" }, { onRejected });
    else await this.send({ ...args, mode: "followUp" }, { onRejected }); // held while working; sent now if the run just ended
    return {};
  }

  dialogAnswer(args: { dialog?: string; option?: unknown; value?: unknown; confirmed?: unknown; cancelled?: unknown }): Record<string, never> {
    const id = String(args.dialog ?? "");
    const d = this.dialogs.find((x) => x.id === id);
    if (!d) throw new Error("That dialog is no longer open");
    const agent = this.requireAgent();
    let resp: AskAnswer;
    if (args.cancelled === true) resp = { cancelled: true };
    else if (d.method === "confirm") {
      if (typeof args.confirmed !== "boolean") throw new Error("confirm needs `confirmed: true|false`");
      resp = { confirmed: args.confirmed };
    } else if (d.method === "select") {
      const i = (d.options ?? []).findIndex((o) => o.id === args.option);
      if (i < 0) throw new Error("select needs `option`: an id from the dialog's `options`");
      resp = { value: this.dialogOptions.get(id)![i]! };
    } else {
      if (typeof args.value !== "string") throw new Error(`${d.method} needs a string \`value\``);
      resp = { value: args.value };
    }
    agent.answer(id, resp);
    this.removeDialog(id);
    return {};
  }

  ackEditorText(view: string): Record<string, never> {
    this.flush(); // the confirmation clears all of the view's text, so the view must have all of it
    this.changeEditorTexts((t) => t.ack(view));
    return {};
  }

  async models(): Promise<{ models: AgentModel[] }> {
    await this.afterChanges();
    return { models: await this.requireAgent().listModels() };
  }

  async setModel(provider: string, id: string): Promise<void> {
    await this.afterChanges();
    await this.requireAgent().setModel(provider, id);
    this.refreshStats();
  }

  async setThinking(level: string): Promise<void> {
    await this.afterChanges();
    await this.requireAgent().setThinking(level);
  }

  async compact(instructions?: string): Promise<void> {
    await this.afterChanges();
    const agent = this.requireAgent();
    if (this.runActive) throw new Error("Wait until Pi is done, or press Esc, before compacting.");
    // The agent may answer after the next compaction has started. The flag tells whether this request's compaction has ended.
    const request = { ended: false };
    this.compactRequests.push(request);
    agent.compact(instructions)
      .catch((e) => {
        if (request.ended) return;
        if (this.state.phase === "compacting") this.set({ phase: "idle" });
        this.drainHeld();
        this.toast("error", `Compaction failed: ${errText(e)}`);
        if (!this.compactionNotice) this.notice("error", `Compaction failed: ${errText(e)}`);
      })
      .finally(() => this.compactRequests.splice(this.compactRequests.indexOf(request), 1));
  }

  /**
   * Runs a session change. The new session's extensions can show notices and put text into the composer as they start,
   * before Pi answers, and later. The chat holds these notices and texts until it has the new session's timeline, and
   * then adds them after its history. If the change fails, the chat adds them to the timeline that it has then.
   */
  private async changingSession<T>(change: () => Promise<T>): Promise<T> {
    const c = (this.sessionChange ??= { depth: 0, held: [] });
    c.depth++;
    try {
      return await change();
    } finally {
      if (--c.depth === 0) {
        this.sessionChange = null;
        for (const ev of c.held) this.onEvent(ev);
      }
    }
  }

  private async afterSessionChange(): Promise<void> {
    // Another session: the last one's "done" (or error) isn't this one's.
    this.terminalState("idle");
    let events: NormalizedEvent[] = [];
    try {
      events = await this.requireAgent().history();
    } catch {}
    const t = this.newTimeline();
    t.load(this.historyWithSkills(events));
    this.showOutcomes(t);
    this.replaceTimeline(t);
    if (!this.adapter.alive) return; // onExit(), or the request that stopped the agent, sets the phase
    this.changeEditorTexts((t) => t.clear());
    this.set({ usage: null, phase: "idle" });
    this.refreshCommands();
    this.refreshStats();
  }

  async newSession(): Promise<void> {
    if (this.state.phase === "conflict") {
      this.replaceTimeline(this.newTimeline());
      this.start(null);
      await this.whenStarted();
      const phase = this.state.phase as Phase; // start() changed it
      if (phase === "conflict") throw new Error("Pi opened a session that another Pi has open, instead of a new one. The arguments in `pi.args` make it do so.");
      return;
    }
    return this.alone(async () => {
      const agent = this.requireAgent();
      if (this.runActive) await this.abort();
      await this.changingSession(async () => {
        await agent.newSession();
        await this.afterSessionChange();
      });
    });
  }

  async switchSession(path: string): Promise<void> {
    // The lock goes beside this file, so Pi must not read the path as another one (a relative path, `~` or a `file:` URL).
    if (resolve(path) !== path) throw new Error(`switch_session needs \`path\`, the session's absolute path, not "${path}"`);
    if (this.state.phase === "conflict") {
      if (path !== this.state.sessionFile) this.replaceTimeline(this.newTimeline());
      this.start(path);
      return this.whenStarted();
    }
    const conflict = this.takeLock(path); // before Pi opens it, as in start()
    if (conflict) {
      if (this.runActive) await this.abort();
      if (!(await this.stopAgent())) throw new Error(REPLACED);
      this.enterConflict(path, conflict);
      return;
    }
    try {
      await this.alone(async () => {
        const agent = this.requireAgent();
        if (this.runActive) await this.abort();
        await this.changingSession(async () => {
          await agent.switchSession(path);
          await this.afterSessionChange();
        });
      });
    } finally {
      if (path !== this.lockedFile) releaseLock(path); // Pi didn't open it
    }
  }

  async setName(name: string): Promise<void> {
    await this.afterChanges();
    await this.requireAgent().setName(name);
  }

  /** /fork's list: the person's messages in this session, newest first. */
  async forkPoints(): Promise<{ points: ForkPoint[] }> {
    await this.afterChanges();
    const agent = this.requireAgent();
    return { points: (await agent.forkPoints()).reverse().map((p) => ({ id: p.id, text: this.asTyped(p.text) })) };
  }

  /** A message as the person would type it again: a skill as its `/command`. */
  private asTyped(text: string): string {
    const s = this.withSkills(text);
    return typedText(s.text, s.skills);
  }

  /** A new session holding what came before that message; its text goes back to the client's composer. */
  async fork(point: string): Promise<{ text: string }> {
    return this.alone(async () => {
      if (!point) throw new Error("fork needs `point`: an id from fork_points");
      const agent = this.requireAgent();
      if (this.runActive) await this.abort();
      const { text } = await this.changingSession(async () => {
        const r = await agent.fork(point);
        await this.afterSessionChange();
        return r;
      });
      this.notice("info", "Forked: a new session up to that message. The original is unchanged (/resume).");
      return { text: this.asTyped(text) };
    });
  }

  /** /resume's list (host/sessions.ts): `here` sessions switch this chat; another folder's opens a chat there (the client's). */
  async sessions(a: Rec, view?: string): Promise<SessionList> {
    return this.catalog.list(a.scope === "all" ? "all" : "cwd", {
      query: typeof a.query === "string" ? a.query : "", refresh: a.refresh === true, view,
    });
  }

  async filesOp(query: string, limit?: number): Promise<{ files: string[] }> {
    return { files: await this.files.search(String(query ?? ""), typeof limit === "number" ? limit : 50) };
  }

  /** A click on a path in an answer that isn't a file as written: the files that it can mean. */
  async findFile(path: string): Promise<{ files: string[]; partial: boolean }> {
    const touched = this.timeline.items.flatMap((it) => touchedPath(it) ?? []).map((p) => agentPath(this.opts.cwd, p));
    return this.files.find(path, touched);
  }

  async clipboardImage(): Promise<ImageFile | { path: null }> {
    return (await this.opts.attachments.fromClipboard()) ?? { path: null };
  }

  /** detach_image: the chip's ✕. A held or queued message that lists the image keeps it (a guard for other clients: protocol.md "Attachments"). */
  detachImage(path: string): Record<string, never> {
    if (![...this.held, ...this.unconfirmed.values()].some((m) => m.images.includes(path))) this.opts.attachments.remove(path);
    return {};
  }

  /** sweep_attachments: `open`, the chats with a pane in the app's layout (the mod's orphan sweep). */
  sweepAttachments(open: unknown): { removed: string[] } {
    if (!Array.isArray(open)) throw new Error("sweep_attachments needs open: the chats with a pane");
    const stateDir = this.opts.stateDir;
    const live = (chat: string) => {
      const r = stateDir ? readRegistry(stateDir, chat) : null;
      return Boolean(r?.pid && pidAlive(r.pid));
    };
    const removed = this.opts.attachments.sweepClosed(new Set(open.map(String)), live);
    if (removed.length) this.opts.log(`removed the attachments of closed chats: ${removed.join(", ")}`);
    return { removed };
  }

  /** The timeline that a request is about: an open subagent's if it names one (`subagent`), else the chat's own. */
  private timelineFor(a: Rec): Timeline {
    return a.subagent === undefined ? this.timeline : this.subagents.get(String(a.subagent)).timeline;
  }

  /** Up to `limit` items next to the item `before` or `after`, or with the item `around` in them. */
  history(a: Rec): Page {
    const t = this.timelineFor(a);
    const limit = typeof a.limit === "number" && a.limit > 0 ? Math.min(Math.ceil(a.limit), 500) : 100;
    const at = (id: unknown): number => t.items.findIndex((it) => it.id === id);
    if (a.around !== undefined) {
      const i = at(a.around);
      if (i < 0) throw new Error("That message is no longer in this conversation");
      const before = Math.floor(limit / 4); // mostly what follows: it fills the pane under the message
      return this.page(t, i, { before, after: limit - 1 - before });
    }
    if (a.after !== undefined) {
      const i = at(a.after);
      return this.page(t, i < 0 ? -1 : i + 1, { before: 0, after: limit - 1 });
    }
    return this.page(t, at(a.before) - 1, { before: limit - 1, after: 0 });
  }

  toolOutput(a: Rec): { text: string } {
    const t = this.timelineFor(a);
    const it = t.get(String(a.item ?? ""));
    if (!it || it.kind !== "tool") throw new Error("No such tool item");
    return { text: t.fullOutput.get(it.id) ?? it.output };
  }

  // ---------------------------------------------------------------- hand-off to the agent's TUI

  /** Where the TUI reports the session it is on (Pi's lock extension, HERDR_CHAT_HANDOFF). */
  private handoffPath(): string | null {
    return this.opts.stateDir ? join(this.opts.stateDir, "handoff", `${this.opts.chat}.json`) : null;
  }

  private readHandoffFile(): { sessionFile?: string; pid?: number } | null {
    const p = this.handoffPath();
    if (!p) return null;
    try {
      const r = JSON.parse(readFileSync(p, "utf8"));
      return r && typeof r === "object" ? r : null;
    } catch {
      return null;
    }
  }

  private handoffTimer: NodeJS.Timeout | null = null;
  private handoffBusy = false;
  private hcFailures = 0;

  private watchHandoff(): void {
    this.stopHandoffWatch();
    this.hcFailures = 0;
    this.handoffTimer = setInterval(() => void this.handoffTick(), this.opts.handoffPollMs ?? 2000);
    this.handoffTimer.unref();
  }

  private stopHandoffWatch(): void {
    if (this.handoffTimer) clearInterval(this.handoffTimer);
    this.handoffTimer = null;
  }

  /** One look at the hand-off: resume once the TUI's terminal is finished or gone and no TUI process is left. */
  private async handoffTick(): Promise<void> {
    const h = this.state.handoff;
    if (this.state.phase !== "handoff" || !h) return this.stopHandoffWatch();
    if (this.handoffBusy) return;
    this.handoffBusy = true;
    try {
      if (h.terminal && this.hcFailures < 5) {
        const t = await this.tuiTerminal(h.terminal);
        if (t === "live") return;
        if (t === "unknown") {
          this.hcFailures++;
          return;
        }
        // Finished or gone: resume once the TUI process is gone too (it may still be writing).
      } else if (Date.now() - h.since < (this.opts.handoffGraceMs ?? 60_000)) return;
      if (await this.tuiHolder()) return;
      if (this.state.phase !== "handoff" || this.state.handoff?.since !== h.since) return;
      this.opts.log(`hand-off over (${h.terminal ? `terminal ${h.terminal} ended` : "no TUI process left"}): resuming`);
      // Not awaited: it waits until the agent has started, and the next hand-off can begin before that.
      void this.resume({ auto: true }).catch((e) => this.opts.log(`resume after the hand-off failed: ${errText(e)}`));
    } finally {
      this.handoffBusy = false;
    }
  }

  /** `hc get <terminal>`: "live", "gone" (finished or no such terminal), or "unknown" (hc failed). */
  private tuiTerminal(address: string): Promise<"live" | "gone" | "unknown"> {
    return new Promise((resolve) => {
      execFile(this.opts.hcCommand ?? "hc", ["get", address, "--json"], { timeout: 5000 }, (err, stdout, stderr) => {
        for (const text of [stdout, stderr]) {
          let r: Rec;
          try {
            r = JSON.parse(String(text));
          } catch {
            continue;
          }
          if (r?.error?.kind === "not_found") return resolve("gone");
          if (r?.state === "finished") return resolve("gone");
          if (r?.state === "live") return resolve("live");
        }
        this.opts.log(`hc get ${address} failed: ${err ? errText(err) : "unexpected output"}`);
        resolve("unknown");
      });
    });
  }

  /** A live TUI process on the session: the pid the lock extension reported, else a process scan. */
  private async tuiHolder(): Promise<number | null> {
    const f = this.readHandoffFile();
    if (typeof f?.pid === "number" && f.pid !== process.pid && pidAlive(f.pid)) return f.pid;
    return this.processHolder(this.state.handoff?.argv ?? []);
  }

  /** Waits until `tuiHolder` finds no TUI process, for up to TUI_END_MS. Returns the pid of one that still runs then. */
  private async waitForTuiEnd(): Promise<number | null> {
    const t0 = Date.now();
    for (;;) {
      const pid = await this.tuiHolder();
      if (pid === null || Date.now() - t0 > TUI_END_MS) return pid;
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  /**
   * A process of the agent's program that has the hand-off's variable in its environment.
   * Pi sets its process title to `pi`, so `ps` doesn't show its arguments, but it shows its environment.
   * The variable (HERDR_CHAT_HANDOFF=<stateDir>/handoff/<chat>.json) names this chat, and Pi's children inherit it.
   */
  private processHolder(argv: string[]): Promise<number | null> {
    const { env, argv: cmd } = unwrapEnv(argv);
    const mark = Object.entries(env).map(([k, v]) => `${k}=${v}`)[0];
    const program = cmd[0]; // the TUI's own program, past its env (process.ts withEnv)
    if (!mark || !program) return Promise.resolve(null);
    const names = new Set(["pi", programName(program)]);
    return commandLinesWithEnv().then((procs) => {
      for (const { pid, line } of procs) {
        if (pid === process.pid || !hasWord(line, mark)) continue;
        const args = line.split(/\s+/);
        if (args.some((a) => CHAT_HOST.test(a))) continue; // a chat host, not a TUI
        if (args.slice(0, 3).some((a) => names.has(programName(a)))) return pid;
      }
      return null;
    }, () => null);
  }

  /** handoff_started: the client reports the TUI's terminal; the host watches it from now on. */
  handoffStarted(terminal: string): Record<string, never> {
    if (!terminal) throw new Error("handoff_started needs `terminal`");
    const h = this.state.handoff;
    if (this.state.phase !== "handoff" || !h) throw new Error("Pi is not open in its terminal UI.");
    this.hcFailures = 0;
    if (h.terminal !== terminal) this.set({ handoff: { ...h, terminal } });
    return {};
  }

  /** Stops the agent so its TUI can take the session. `argv` is the TUI's command, run in the chat's cwd. */
  async handoff(): Promise<{ sessionFile: string; argv: string[] }> {
    // The hand-off waits for a session change under way. The terminal UI then opens the session that the chat shows next.
    if (this.changes.size) await this.changesEnded();
    const file = this.state.sessionFile;
    if (!file) throw new Error("This chat has no session file to hand off");
    if (this.state.phase === "handoff" && this.state.handoff) return { sessionFile: file, argv: this.state.handoff.argv };
    if (this.state.phase === "conflict" && this.state.conflict) throw new Error(`${this.conflictText(this.state.conflict)} ${this.conflictWayOut(this.state.conflict)}`);
    const hf = this.handoffPath();
    if (hf) rmSync(hf, { force: true });
    const argv = this.adapter.tuiCommand(file, hf);
    if (this.adapter.alive && this.busy) {
      await this.abort();
      const t0 = Date.now();
      while (this.runActive && Date.now() - t0 < 5000) await new Promise((r) => setTimeout(r, 50));
    }
    if (!(await this.stopAgent())) throw new Error(REPLACED);
    this.set({ phase: "handoff", error: null, handoff: { argv, terminal: null, since: Date.now() } });
    this.readyResolve?.(); // no agent will answer
    this.watchHandoff();
    this.terminalState("idle");
    this.opts.onSessionFile?.(file);
    return { sessionFile: file, argv };
  }

  /**
   * Restarts the agent on the session. After a hand-off: on the session the
   * TUI ended on (a fork or /resume there), when it reported one. `auto`: the
   * hand-off watch saw the TUI end. Without it, the TUI may be ending just now:
   * "Return to chat" closes its terminal and resumes at the same moment. If the
   * TUI runs on and holds the session's lock, the hand-off goes on too.
   */
  async resume(opts: { auto?: boolean } = {}): Promise<void> {
    this.stopHandoffWatch();
    const handoff = this.state.phase === "handoff" ? this.state.handoff : null;
    let file = this.state.sessionFile;
    if (handoff) {
      const tui = opts.auto ? null : await this.waitForTuiEnd();
      // Another request, such as a second click, has ended this hand-off meanwhile: wait for the agent that it started.
      if (this.state.handoff?.since !== handoff.since) return this.whenStarted();
      const r = this.readHandoffFile();
      const last = typeof r?.sessionFile === "string" && existsSync(r.sessionFile) ? r.sessionFile : file;
      if (tui && last && lockHolder(last, this.opts.chat)?.pid === tui) {
        this.watchHandoff();
        throw new Error(`Pi still has this session open in the terminal UI${handoff.terminal ? ` (terminal ${handoff.terminal})` : ""}. Quit it there to come back.`);
      }
      const hf = this.handoffPath();
      if (hf) rmSync(hf, { force: true });
      if (last !== file) {
        file = last;
        this.set({ sessionFile: file });
        this.opts.onSessionFile?.(file);
        this.notice("info", "Continuing on the session the terminal UI ended on.");
      }
      // It doesn't have the session's lock: it may run without the lock extension.
      if (tui) this.notice("warning", `Pi's terminal UI is still running (pid ${tui}). Quit it there: two Pi processes writing one session corrupt it.`);
      this.set({ handoff: null });
    }
    this.start(file);
    return this.whenStarted();
  }

  async shutdown(): Promise<void> {
    this.stopHandoffWatch();
    for (const s of this.sinks) s.bye("shutdown");
    await this.stopAgent();
    this.opts.onShutdown?.();
  }

  /** Colors for host-rendered SVGs; the closed mermaid blocks are re-rendered and re-sent. */
  setTheme(colors: unknown, dark: unknown): void {
    if (!colors || typeof colors !== "object") throw new Error("set_theme needs `colors`");
    if (!this.render.setTheme(colors as Rec, dark !== false)) return;
    for (const it of this.timeline.items) if (this.render.hasMermaid(it)) this.timeline.touch(it.id);
    this.schedule();
    this.subagents.touch((it) => this.render.hasMermaid(it));
  }

  /** The `op` dispatcher used by the server. `view`: the chat view that asks. */
  async op(name: string, a: Rec, view?: string): Promise<unknown> {
    const otherSender = name === "send" && (a.source === "external" || typeof a.from === "string");
    if (view && !AUTOMATIC.has(name) && !otherSender) this.editorTexts.asked(view);
    switch (name) {
      case "send": {
        const from = typeof a.from === "string" ? a.from : undefined;
        const own = a.source !== "external" && !from; // the person's draft, not another sender's message
        if (own) this.opts.onOwnMessage?.();
        const text = String(a.text ?? "");
        // A draft the client won't hear was rejected (the failed `send` gives it back otherwise) goes back to the composer.
        const onRejected = own ? (unheard: boolean) => { if (unheard) this.returnToComposer([{ text, view: view ?? null }]); } : undefined;
        return this.send({ text: a.text, images: a.images, mode: a.mode, source: own ? "composer" : "external", from, view: own ? view : undefined }, { onRejected });
      }
      case "abort":
        return this.abort(view);
      // `message`, not `id`: `id` is the request's own.
      case "queue_remove":
        return this.queueRemove(String(a.message ?? ""));
      case "queue_edit":
        return this.queueEdit(String(a.message ?? ""));
      case "queue_move":
        return this.queueMove(String(a.message ?? ""), String(a.to ?? ""));
      case "dialog_answer":
        return this.dialogAnswer(a);
      case "ack_editor_text":
        return view ? this.ackEditorText(view) : {};
      case "models":
        return this.models();
      case "set_favorite": {
        const { provider, modelId, favorite } = a;
        if (!provider || !modelId) throw new Error("set_favorite needs `provider` and `modelId`");
        if (typeof favorite !== "boolean") throw new Error("`favorite` must be true or false");
        await this.afterChanges();
        return { models: await this.requireAgent().setFavorite({ provider, modelId, favorite }) };
      }
      case "set_model": {
        // `id` is the request's own id, so the model id is `modelId` (or `model: "provider/id"`).
        let provider = String(a.provider ?? "");
        let modelId = String(a.modelId ?? "");
        const m = typeof a.model === "string" ? /^([^/]+)\/(.+)$/.exec(a.model) : null;
        if (m) [provider, modelId] = [m[1]!, m[2]!];
        if (!provider || !modelId) throw new Error("set_model needs `provider` and `modelId`");
        await this.setModel(provider, modelId);
        return {};
      }
      case "set_thinking":
        await this.setThinking(String(a.level ?? ""));
        return {};
      case "compact":
        await this.compact(typeof a.instructions === "string" && a.instructions ? a.instructions : undefined);
        return {};
      case "new_session":
        await this.newSession();
        return {};
      case "set_name":
        await this.setName(String(a.name ?? ""));
        return {};
      case "fork_points":
        return this.forkPoints();
      case "fork":
        return this.fork(String(a.point ?? ""));
      case "sessions":
        return this.sessions(a, view);
      case "switch_session":
        await this.switchSession(String(a.path ?? ""));
        return {};
      case "files":
        return this.filesOp(a.query, a.limit);
      case "find_file":
        return this.findFile(String(a.path ?? ""));
      case "clipboard_image":
        return this.clipboardImage();
      case "attach_image":
        return this.opts.attachments.fromFile(String(a.path ?? ""));
      case "detach_image":
        return this.detachImage(String(a.path ?? ""));
      case "sweep_attachments":
        return this.sweepAttachments(a.open);
      case "history":
        return this.history(a);
      case "turns":
        return { turns: this.timelineFor(a).turns() };
      case "tool_output":
        return this.toolOutput(a);
      case "dismiss_proposal":
        this.settleProposal(this.proposal(String(a.item ?? "")), { state: "dismissed" });
        return {};
      case "handoff":
        return this.handoff();
      case "handoff_started":
        return this.handoffStarted(String(a.terminal ?? ""));
      case "take_over":
        await this.takeOver();
        return {};
      case "utility": {
        // A terminal utility built-in (/login, /settings…): the argv to run, cwd = the chat's.
        const c = this.state.commands.find((x) => x.source === "builtin" && x.name === String(a.name ?? "") && x.argv);
        if (!c) throw new Error(`Pi has no /${String(a.name ?? "")}`);
        return { argv: c.argv };
      }
      case "resume":
        await this.resume();
        return {};
      case "shutdown":
        setImmediate(() => void this.shutdown());
        return {};
      case "set_theme":
        this.setTheme(a.colors, a.dark);
        return {};
    }
    throw new Error(`Unknown op: ${name}`);
  }
}
