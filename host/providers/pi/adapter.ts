// Pi, through `pi --mode rpc`. Spawns and supervises Pi, turns its RPC events
// and its session's entries into normalized events, and carries out the
// core's commands. The settle fallback (a `get_state` probe after a quiet
// spell) lives here because it is Pi's.
import { execFile } from "node:child_process";
import { basename, dirname, join, resolve } from "node:path";
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import lockfile from "proper-lockfile";
import { Minimatch } from "minimatch";
import { PiProcess } from "./rpc.ts";
import { withEnv } from "../../process.ts";
import type { PiRecord, Oversized } from "./rpc.ts";
import { contentText, echoText, countImages, imageBlocks, resultText, resultImages, summaryText } from "./content.ts";
import { PiSessionTail } from "./tail.ts";
import { agentDir, describeSession, sessionDirs, tilde } from "./sessions.ts";
import { jsonlFiles } from "../../jsonl.ts";
import { newId } from "../../timeline.ts";
import { EXTENSION_SENDER } from "../../sender.ts";
import type {
  AdapterHost, AdapterOptions, StartInfo, NormalizedEvent, AssistantBlock, AskAnswer, ImageBlock,
  ModelInfo, AgentCommand, AgentModel, SessionSource, UsageInfo, Prompt, Disposition, SkillLead, StopReason, Usage, EventOf, ForkPoint, ClosingQuestion, SessionTail,
} from "../types.ts";
import { AgentError } from "../types.ts";
import { expandSkills, piSkillBlock, PiSkillFiles, userText } from "./skill.ts";
import { typedText } from "../../skill.ts";

/** A message as the person typed it: Pi's expanded skill blocks back to `/skill:a /skill:b rest`. */
const typed = (text: string) => {
  const u = userText(text);
  return typedText(u.text, u.skills);
};

type Rec = Record<string, any>;

/** The key of the status that carries the next prompt that extension/pi-chat-suggestions.ts suggests (its SUGGESTION_KEY). */
const SUGGESTION_KEY = "pi-chat-suggestion";

/** The key of the status that carries the list of subagents from extension/pi-chat-subagents-processes.ts (its SUBAGENTS_KEY). */
const SUBAGENTS_KEY = "pi-chat-subagents";

/** The list of subagents in that status, as a widget: a line for each subagent. */
function subagentsWidget(statusText: unknown): EventOf<"widget"> {
  const list: Rec[] = typeof statusText === "string" && statusText ? JSON.parse(statusText) : [];
  return {
    type: "widget", key: "subagents", placement: "aboveEditor", lines: list.length ? list.map((a) => String(a.line)) : null,
    subagents: list.map((a) => ({ id: String(a.id), name: String(a.name), running: a.running === true, ...(typeof a.sessionFile === "string" ? { sessionFile: a.sessionFile } : {}) })),
  };
}

/** The question that a call of extension/ask-closing-question.ts asked, from the call's result. */
function closingQuestion(toolName: unknown, isError: unknown, result: Rec | undefined): { closingQuestion?: ClosingQuestion } {
  const d = result?.details;
  if (toolName !== "ask_closing_question" || isError || !d?.question || !Array.isArray(d.answers)) return {};
  return { closingQuestion: { question: String(d.question), answers: d.answers.map(String), ...(typeof d.closesChat === "string" ? { closesChat: d.closesChat } : {}) } };
}

/**
 * What extensions have set, asked or shown during one session change, each with the id of the session that Pi was on
 * right after that (undefined until Pi has answered). `set`: statuses, widgets, titles and questions, which the chat shows
 * at once, and which the change shows again after it has cleared them. `held`: notices and texts for the composer, which
 * wait for the end of the change. `sent` marks one that a change has passed on, so that two overlapping changes pass it
 * on only once. An extension's command, which may change the session too, has no `held`: it can run for a long time,
 * and its notices show at once.
 */
type SetUi = { ev: EventOf<"status" | "suggestion" | "widget" | "title" | "ask">; session?: string };
type HeldUi = { ev: EventOf<"notice" | "editor_text">; session?: string; sent?: boolean };
type ExtensionUi = { set: SetUi[]; held: HeldUi[] | null };

/** What an event of `set` sets: a later event with the same key replaces it. */
function uiKey(ev: SetUi["ev"]): string {
  switch (ev.type) {
    case "status":
      return `status:${ev.key}`;
    case "widget":
      return `widget:${ev.key}`;
    case "title":
      return "title";
    case "suggestion":
      return "suggestion";
    case "ask":
      return `ask:${ev.ask.id}`;
  }
}

function str(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}
function num(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

export function mapModel(m: Rec | undefined | null): ModelInfo | null {
  if (!m || typeof m !== "object" || typeof m.id !== "string") return null;
  return {
    provider: String(m.provider ?? ""),
    id: m.id,
    name: String(m.name ?? m.id),
    reasoning: m.reasoning === true,
    contextWindow: typeof m.contextWindow === "number" ? m.contextWindow : null,
    input: Array.isArray(m.input) ? m.input.map(String) : ["text"],
  };
}

const levelSuffix = /:(off|minimal|low|medium|high|xhigh|max)$/;

type Favorite = { provider: string; modelId: string; favorite: boolean };

// Unlike a settings lookup, a failed read must never become an empty file on save.
function settingsForEdit(path: string) {
  let settings;
  try {
    settings = JSON.parse(readFileSync(path, "utf8"));
  } catch (e: any) {
    if (e.code === "ENOENT") return {};
    throw e;
  }
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) throw new Error(`Invalid settings in ${path}`);
  return settings;
}

function modelSettings(cwd: string, args: string[]): string {
  const flags = args.includes("--") ? args.slice(0, args.indexOf("--")) : args;
  const trust = flags.findLast(a => ["--no-approve", "-na", "--approve", "-a"].includes(a));
  if (trust !== "--no-approve" && trust !== "-na") {
    const project = join(cwd, ".pi", "settings.json");
    if (Object.hasOwn(settingsForEdit(project), "enabledModels")) return project;
  }
  const i = flags.lastIndexOf("--agent-dir");
  return resolve(cwd, tilde(i < 0 ? agentDir() : flags[i + 1]!), "settings.json");
}

async function saveFavorite(path: string, models: AgentModel[], change: Favorite) {
  mkdirSync(dirname(path), { recursive: true });
  const release = await lockfile.lock(path, { realpath: false, retries: { retries: 4, minTimeout: 30 } });
  try {
    if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(`Cannot edit linked settings: ${path}`);
    const settings = settingsForEdit(path);
    const patterns = editPatterns(settings.enabledModels, models, change);
    if (patterns !== settings.enabledModels) {
      settings.enabledModels = patterns;
      const tmp = `${path}.${newId()}.tmp`;
      try {
        writeFileSync(tmp, JSON.stringify(settings, null, 2) + "\n", { flag: "wx", mode: 0o600 });
        renameSync(tmp, path);
      } finally { rmSync(tmp, { force: true }); }
    }
    return patterns;
  } finally { await release(); }
}

const modelKey = (m: AgentModel) => `${m.provider}/${m.id}`;

// Resolve a qualified reference before considering bare ids: another provider
// can offer a model whose id is itself "openai/gpt-5".
function scopeMatches(models: AgentModel[], patterns: string[] = []) {
  if (!Array.isArray(patterns) || patterns.some(p => typeof p !== "string")) throw new Error("Expected enabledModels to be a list of model patterns");
  const full = new Map(models.map(m => [modelKey(m), m]));
  const bare = new Map<string, AgentModel[]>();
  for (const m of models) {
    const group = bare.get(m.id);
    if (group) group.push(m);
    else bare.set(m.id, [m]);
  }
  return patterns.map(pattern => {
    const level = pattern.match(levelSuffix)?.[0] ?? "";
    const base = pattern.slice(0, pattern.length - level.length);
    const exact = full.get(pattern) ?? full.get(base);
    let matches = exact ? [exact] : bare.get(pattern) ?? bare.get(base);
    if (!matches && /[*?\[]/.test(base)) {
      const glob = new Minimatch(base, { nocase: true });
      matches = models.filter(m => glob.match(modelKey(m)) || glob.match(m.id));
    }
    return { pattern, level, matches: matches ?? [] };
  });
}

function editPatterns(patterns: string[] = [], models: AgentModel[], { provider, modelId, favorite }: Favorite) {
  const target = models.find(m => m.provider === provider && m.id === modelId);
  if (!target) throw new Error("Model not found");
  const entries = scopeMatches(models, patterns);
  if (entries.some(e => e.matches.includes(target)) === favorite) return patterns;
  if (favorite) return [...patterns, modelKey(target)];
  return entries.flatMap(({ pattern, level, matches }) => matches.includes(target)
    ? matches.filter(m => m !== target).map(m => modelKey(m) + level) : [pattern]);
}

/** Pi message usage in protocol form (`cost` is Pi's `cost.total`). */
function usageOf(m: Rec): Usage | undefined {
  const u = m.usage;
  if (!u || typeof u !== "object") return undefined;
  const n = (v: unknown) => num(v) ?? 0;
  const cost = typeof u.cost === "object" && u.cost ? num(u.cost.total) ?? null : num(u.cost) ?? null;
  return { input: n(u.input), output: n(u.output), cacheRead: n(u.cacheRead), cacheWrite: n(u.cacheWrite), cost };
}

/** A finished Pi assistant message → `assistant_end`. */
export function assistantEnd(m: Rec): EventOf<"assistant_end"> {
  const raw: Rec[] = Array.isArray(m.content) ? m.content : typeof m.content === "string" ? [{ type: "text", text: m.content }] : [];
  const content: (AssistantBlock | null)[] = raw.map((b) => {
    if (!b || typeof b !== "object") return null;
    if (b.type === "text") return { type: "text", text: String(b.text ?? "") };
    if (b.type === "thinking") return { type: "thinking", text: String(b.thinking ?? "") };
    if (b.type === "toolCall") return { type: "toolCall", callId: String(b.id), name: String(b.name ?? "tool"), args: b.arguments };
    return null;
  });
  let stopReason = str(m.stopReason) as StopReason | undefined;
  const error = str(m.errorMessage);
  // Pi 1.5 ends an aborted request with stopReason "error" and "This operation was aborted".
  if (stopReason === "error" && error && /\babort(ed)?\b/i.test(error)) stopReason = "aborted";
  const usage = usageOf(m);
  const durationMs = num(m.durationMs);
  const model = str(m.provider) && str(m.model) ? `${m.provider}/${m.model}` : undefined;
  return {
    type: "assistant_end", content,
    ...(stopReason ? { stopReason } : {}), ...(error ? { error } : {}), ...(model ? { model } : {}),
    ...(usage ? { usage } : {}), ...(durationMs !== undefined ? { durationMs } : {}),
  };
}

/**
 * `get_entries` → the messages of the current branch, oldest first, with each compaction at the place where it happened.
 * Pi's `get_messages` has only what the model still sees: it leaves out what a compaction summarized.
 */
export function branchMessages(entries: Rec[], leafId: string | null): Rec[] {
  const byId = new Map(entries.map((e) => [e.id, e]));
  const branch: Rec[] = [];
  for (let e = byId.get(leafId); e; e = byId.get(e.parentId)) branch.push(e);
  return branch.reverse().map(entryMessage).filter((m) => m !== null);
}

/** The message that Pi makes of a session's entry, or null if the entry has none. */
export function entryMessage(e: Rec): Rec | null {
  const timestamp = Date.parse(e.timestamp);
  switch (e.type) {
    case "message":
      return e.message;
    case "custom_message":
      return { ...e, role: "custom", timestamp };
    case "compaction":
      return { ...e, role: "compactionSummary", timestamp };
    case "branch_summary":
      return { ...e, role: "branchSummary", timestamp };
    default: // a change of the model or the name, an extension's state, ...
      return null;
  }
}

/** Pi's messages → the events that rebuild the timeline. */
export function historyEvents(messages: Rec[]): NormalizedEvent[] {
  const out: NormalizedEvent[] = [];
  for (const m of messages) {
    const ts = num(m.timestamp) ?? Date.now();
    switch (m.role) {
      case "user":
        out.push({ type: "user_message", ...userText(echoText(m.content)), images: countImages(m.content), imageBlocks: imageBlocks(m.content), source: "composer", ts });
        break;
      case "assistant":
        out.push({ ...assistantEnd(m), ts });
        break;
      case "toolResult": {
        const result = { content: m.content, details: m.details };
        const durationMs = num(m.durationMs);
        out.push({
          type: "tool_ended", callId: String(m.toolCallId), name: str(m.toolName) ?? "tool", isError: m.isError === true,
          output: resultText(result), images: resultImages(result), result, ...(durationMs !== undefined ? { durationMs } : {}), ts,
          ...closingQuestion(m.toolName, m.isError, result),
        });
        break;
      }
      case "custom":
        if (m.display !== false) out.push({ type: "custom", customType: str(m.customType) ?? "custom", text: contentText(m.content), ts });
        break;
      case "bashExecution": {
        const callId = newId("bash");
        const args = { command: m.command };
        const output = String(m.output ?? "");
        out.push({ type: "tool_call", callId, name: "bash", args, ts });
        out.push({
          type: "tool_ended", callId, name: "bash", isError: m.cancelled === true || (m.exitCode ?? 0) !== 0, output,
          result: { content: [{ type: "text", text: output }], structuredContent: { exit_code: m.exitCode ?? null } }, ts,
        });
        break;
      }
      case "compactionSummary":
        out.push({ type: "notice", level: "info", source: "compaction", text: `Compacted the conversation (${Math.round((num(m.tokensBefore) ?? 0) / 1000)}k tokens before).`, summary: summaryText(m.summary), ts });
        break;
      case "branchSummary":
        out.push({ type: "notice", level: "info", source: "host", text: "Continued from another branch.", summary: summaryText(m.summary), ts });
        break;
    }
  }
  return out;
}

export class PiAdapter {
  private opts: AdapterOptions;
  private proc: PiProcess | null = null;
  private host: AdapterHost | null = null;
  private activity = 0;
  private probeTimer: NodeJS.Timeout | null = null;
  /** Resolves once the last Pi that `dispose` stopped is gone. */
  private stopped: Promise<void> = Promise.resolve();
  /**
   * The host's messages Pi hasn't echoed yet, oldest first. Pi has no message
   * ids, so its echoes are matched in the order it delivers them: a prompt at
   * once, then steers, then follow-ups (Pi drains the steers before a follow-up).
   */
  private unechoed: { id: string; kind: "prompt" | "steer" | "followUp"; text: string; lead?: SkillLead; images: ImageBlock[] }[] = [];
  /** Every entry of Pi's last queue_update is one of ours: a steer can be taken back (clear, re-add the others). */
  private queueOurs = false;
  /** Removals run one at a time (each clears Pi's queue and re-adds). */
  private queueOp: Promise<unknown> = Promise.resolve();
  /** Each skill command's SKILL.md, by Pi's `get_commands` (skills.ts): a message's second and later skills are read from it. */
  private skillFiles = new PiSkillFiles(() => this.require().request("get_commands", {}, 15_000) as Promise<Rec>);
  /**
   * Prompts reach Pi one at a time, in the order `prompt` was called: one that
   * first looks up skill files can't be overtaken (Pi matches echoes by order).
   */
  private sendOrder: Promise<unknown> = Promise.resolve();
  /** For each session change under way, and each extension's command (it may change the session): what extensions have set since its command. */
  private sessionChanges = new Set<ExtensionUi>();
  /** The session Pi was on when it last answered `get_state`. */
  private sessionId: unknown = undefined;
  /** Changes of the model and the thinking level run one at a time: until Pi has switched the model, it answers about the old one. */
  private changes: Promise<unknown> = Promise.resolve();

  constructor(opts: AdapterOptions) {
    this.opts = opts;
  }

  /** The Pi process is up. */
  get alive(): boolean {
    return !!this.proc && !this.proc.exited;
  }

  private emit(ev: NormalizedEvent): void {
    this.host?.emit(ev);
  }

  private require(): PiProcess {
    if (!this.proc) throw new Error("Pi is not running. Use /reload to restart it.");
    return this.proc;
  }

  // ---------------------------------------------------------------- lifecycle

  /**
   * Spawn Pi on `session` (null = a new one). Emits `version`, `session`,
   * `model`, `thinking_levels` and `thinking` events as they become known.
   * Resolves when Pi answers; rejects when it doesn't start (an `exited` event
   * follows if the process died).
   */
  async start(session: string | null, host: AdapterHost): Promise<StartInfo> {
    this.host = host;
    this.unechoed = [];
    this.queueOurs = false;
    const args = ["--mode", "rpc", ...this.opts.args, ...(session ? ["--session", session] : [])];
    // They come from the host's own install, so they always fit this adapter.
    for (const name of ["open-chat.ts", "ask-closing-question.ts", "pi-chat-subagents-processes.ts", "pi-chat-suggestions.ts"])
      args.push("-e", join(import.meta.dirname, "../../../extension", name));
    const { chat, stateDir } = this.opts.registry;
    const env = { ...process.env, HERDR_CHAT_HOST: "1", PI_CHAT_ID: chat, PI_CHAT_STATE_DIR: stateDir, PI_CHAT_SUBAGENTS: "1" };
    host.log(`spawn ${this.opts.command} ${args.join(" ")}`);
    const pi = new PiProcess({ command: this.opts.command, args, cwd: this.opts.cwd, env });
    this.proc = pi;
    pi.onEvent = (rec) => this.proc === pi && this.onRecord(rec);
    pi.onOversized = (o) => this.proc === pi && this.onOversized(o);
    pi.onBadLine = (line) => host.log(`pi stdout (not JSON): ${line.slice(0, 200)}`);
    pi.onExit = (info) => {
      if (this.proc !== pi) return;
      this.proc = null;
      host.emit({
        type: "exited", code: info.code, signal: info.signal, stderrTail: info.stderr,
        ...(info.spawnError ? { spawnError: info.spawnError } : {}), command: this.opts.command,
      });
    };
    this.probeVersion(host);
    const { st } = await this.readState(0);
    return { streaming: st.isStreaming === true, hasHistory: (st.messageCount ?? 0) > 0 };
  }

  /** The core adopted the run Pi reported at start; settle it by probe if Pi never says so. */
  watchRun(): void {
    this.probe(3000);
  }

  private probeVersion(host: AdapterHost): void {
    execFile(this.opts.command, ["--version"], { timeout: 10_000, env: { ...process.env, HERDR_CHAT_HOST: "1" } }, (err, stdout) => {
      const v = err ? null : (/\d+\.\d+\.\d+[\w.-]*/.exec(stdout)?.[0] ?? null);
      host.emit({ type: "version", version: v });
      if (v && /^(0\.|1\.[0-4]\.)/.test(v)) host.emit({ type: "notice", level: "warning", source: "host", text: `Pi ${v} is older than 1.5; the chat needs Pi 1.5 or newer.` });
    });
  }

  /** Asks Pi for its state and its model's thinking levels, and emits both. The requests go out together, so that both answers are about the same model. */
  private async readState(timeoutMs: number): Promise<{ st: Rec; levels: string[] }> {
    const pi = this.require();
    const [st, available] = (await Promise.all([
      pi.request("get_state", {}, timeoutMs),
      pi.request("get_available_thinking_levels", {}, timeoutMs),
    ])) as [Rec, { levels: string[] }];
    const model = mapModel(st.model);
    if (model) this.emit({ type: "model", model });
    // A model without reasoning has only "off": nothing to choose from.
    const levels = available.levels.join() === "off" ? [] : available.levels;
    this.emit({ type: "thinking_levels", levels });
    if (typeof st.thinkingLevel === "string") this.emit({ type: "thinking", level: st.thinkingLevel });
    this.emit({ type: "session", file: typeof st.sessionFile === "string" ? st.sessionFile : null, name: typeof st.sessionName === "string" ? st.sessionName : null });
    this.sessionId = st.sessionId;
    return { st, levels };
  }

  private async refreshState(): Promise<void> {
    if (!this.proc) return;
    try {
      await this.readState(10_000);
    } catch {}
  }

  /**
   * Pi doesn't say when an extension switches its model or its session (`pi.setModel()`, `ctx.switchSession()`).
   * An extension does so in a run or in a command. `prompt` reads the state after a command, and this reads it when a run settles.
   */
  private refreshAfterExtensions(): void {
    void this.inOrder(async () => {
      if (!this.proc) return;
      try {
        await this.readState(10_000);
      } catch (e) {
        // If Pi has exited, the chat's notice of the exit says so.
        if (!this.proc || (e instanceof AgentError && e.agentExited)) return;
        this.emit({ type: "notice", level: "warning", source: "host", text: `The chat couldn't ask Pi for its model and session after the run: ${e instanceof Error ? e.message : String(e)}. If an extension switched them, the chat still shows the old ones.` });
      }
    });
  }

  /** Close stdin, wait, then kill the process tree. No `exited` event follows. Waits too for a Pi that an earlier call stopped. */
  async dispose(): Promise<void> {
    const pi = this.proc;
    if (pi) {
      this.proc = null;
      if (this.probeTimer) clearTimeout(this.probeTimer);
      this.probeTimer = null;
      this.stopped = pi.stop();
    }
    await this.stopped;
  }

  /** Synchronous last resort (process exit handlers). */
  kill(): void {
    this.proc?.killNow();
  }

  // ---------------------------------------------------------------- events

  private onRecord(rec: PiRecord): void {
    const ev = rec as Rec;
    const t = ev.type;
    if (t !== "extension_ui_request" && t !== "response") {
      this.activity++;
      this.emit({ type: "heartbeat" });
    }
    switch (t) {
      case "response":
        if (ev.command === "parse" && ev.success === false) this.host?.log(`pi parse error: ${ev.error}`);
        return;
      case "agent_start":
        this.emit({ type: "run_started" });
        return;
      case "agent_end":
        this.probe(3000);
        return;
      case "agent_settled":
        if (this.probeTimer) clearTimeout(this.probeTimer);
        this.probeTimer = null;
        // A prompt's echo comes inside its run.
        this.unechoed = this.unechoed.filter((u) => u.kind !== "prompt");
        this.emit({ type: "run_settled", aborted: ev.aborted === true });
        this.refreshAfterExtensions();
        return;
      case "turn_end":
        this.emit({ type: "turn_end" });
        return;
      case "message_start": {
        const m: Rec = ev.message ?? {};
        if (m.role === "user") {
          // Not one the chat sent: in RPC mode only an extension's sendUserMessage sends one.
          const clientId = this.takeEchoed();
          this.emit({ type: "user_message", ...userText(echoText(m.content)), images: countImages(m.content), imageBlocks: imageBlocks(m.content), ...(clientId ? { clientId } : { from: EXTENSION_SENDER }) });
        } else if (m.role === "custom" && m.display !== false) {
          this.emit({ type: "custom", customType: String(m.customType ?? "custom"), text: contentText(m.content) });
          this.emit({ type: "run_cause", text: `Started by ${m.customType ?? "an extension"}.` });
        } else if (m.role === "assistant") {
          this.emit({ type: "assistant_start" });
        }
        return;
      }
      case "message_update":
        this.onMessageUpdate(ev.assistantMessageEvent ?? {});
        return;
      case "message_end":
        if (ev.message?.role === "assistant") this.emit(assistantEnd(ev.message));
        return;
      case "tool_execution_start":
        this.emit({ type: "tool_started", callId: String(ev.toolCallId), name: str(ev.toolName) ?? "tool", args: ev.args });
        return;
      case "tool_execution_update":
        this.emit({
          type: "tool_progress", callId: String(ev.toolCallId), name: str(ev.toolName) ?? "tool", args: ev.args,
          ...(ev.partialResult !== undefined ? { output: resultText(ev.partialResult) } : {}),
        });
        return;
      case "tool_execution_end": {
        const durationMs = num(ev.durationMs);
        this.emit({
          type: "tool_ended", callId: String(ev.toolCallId), name: str(ev.toolName) ?? "tool", args: ev.args, isError: ev.isError === true,
          output: resultText(ev.result), images: resultImages(ev.result), result: ev.result, ...(durationMs !== undefined ? { durationMs } : {}),
          ...closingQuestion(ev.toolName, ev.isError, ev.result),
        });
        return;
      }
      case "queue_update": {
        const steering = (ev.steering ?? []).map(String);
        const followUp = (ev.followUp ?? []).map(String);
        // Ours, in order, when Pi's queue holds only ours.
        const ids = (kind: "steer" | "followUp", texts: string[]) => {
          const mine = this.unechoed.filter((u) => u.kind === kind);
          return mine.length === texts.length ? mine.map((u) => u.id) : texts.map(() => null);
        };
        const steeringIds = ids("steer", steering);
        const followUpIds = ids("followUp", followUp);
        this.queueOurs = [...steeringIds, ...followUpIds].every(Boolean);
        this.emit({ type: "queue_changed", steering, followUp, steeringIds, followUpIds });
        return;
      }
      case "compaction_start": {
        const reason = String(ev.reason ?? "manual");
        this.emit({ type: "compaction", phase: "start", reason: reason === "overflow" ? "overflow" : reason === "manual" ? "manual" : "auto" });
        return;
      }
      case "compaction_end":
        this.emit({
          type: "compaction", phase: "end", outcome: ev.result ? "done" : ev.aborted ? "aborted" : "failed",
          ...(ev.result ? { tokensBefore: ev.result.tokensBefore ?? 0, tokensAfter: ev.result.estimatedTokensAfter ?? 0, summary: summaryText(ev.result.summary) } : {}),
          ...(ev.errorMessage !== undefined && ev.errorMessage !== null ? { error: String(ev.errorMessage) } : {}),
        });
        return;
      case "auto_retry_start":
        this.emit({ type: "retry", phase: "start", attempt: ev.attempt ?? 1, maxAttempts: ev.maxAttempts ?? null, delayMs: ev.delayMs ?? 0, error: String(ev.errorMessage ?? "error") });
        return;
      case "auto_retry_end":
        this.emit({ type: "retry", phase: "end", success: !!ev.success, attempt: ev.attempt ?? null, ...(ev.finalError !== undefined && ev.finalError !== null ? { error: String(ev.finalError) } : {}) });
        return;
      case "extension_error": {
        const ext = typeof ev.extensionPath === "string" ? basename(ev.extensionPath) : "an extension";
        this.emitExtensionUi({ type: "notice", level: "error", source: "extension_error", text: `Extension error in ${ext}${ev.event ? ` (${ev.event})` : ""}: ${ev.error ?? ""}` });
        return;
      }
      case "extension_ui_request":
        this.onUi(ev);
        return;
      case "session_info_changed":
        this.emit({ type: "session", name: typeof ev.name === "string" && ev.name ? ev.name : null });
        return;
      case "thinking_level_changed":
        if (typeof ev.level === "string") this.emit({ type: "thinking", level: ev.level });
        return;
    }
  }

  private onMessageUpdate(u: Rec): void {
    const index = num(u.contentIndex) ?? 0;
    switch (u.type) {
      case "text_start":
      case "thinking_start":
        this.emit({ type: "assistant_block_start", index, kind: u.type === "text_start" ? "text" : "thinking" });
        return;
      case "text_delta":
      case "thinking_delta": {
        const kind = u.type === "text_delta" ? "text" : "thinking";
        if (typeof u.delta === "string") this.emit({ type: "assistant_delta", index, kind, delta: u.delta });
        else this.emit({ type: "assistant_block_start", index, kind });
        return;
      }
      case "text_end":
      case "thinking_end":
        this.emit({ type: "assistant_block_end", index, kind: u.type === "text_end" ? "text" : "thinking", ...(typeof u.content === "string" ? { text: u.content } : {}) });
        return;
      case "toolcall_start":
        this.emit({ type: "tool_call_start", index, callId: str(u.id) ?? `call-${index}`, name: str(u.toolName) ?? "tool" });
        return;
      case "toolcall_delta":
        this.emit({ type: "tool_call_delta", index, delta: str(u.delta) ?? "" });
        return;
      case "toolcall_end": {
        const call: Rec = u.toolCall ?? {};
        this.emit({ type: "tool_call", index, callId: str(call.id) ?? `call-${index}`, name: str(call.name) ?? "tool", args: call.arguments });
        return;
      }
    }
  }

  private onUi(ev: Rec): void {
    const id = String(ev.id ?? "");
    switch (ev.method) {
      case "select":
      case "confirm":
      case "input":
      case "editor":
        this.emitExtensionUi({
          type: "ask",
          ask: {
            id, kind: ev.method, title: String(ev.title ?? ""),
            ...(typeof ev.message === "string" ? { message: ev.message } : {}),
            ...(Array.isArray(ev.options) ? { options: ev.options.map((o: unknown) => String(o)) } : {}),
            ...(typeof ev.placeholder === "string" ? { placeholder: ev.placeholder } : {}),
            ...(typeof ev.prefill === "string" ? { prefill: ev.prefill } : {}),
            ...(typeof ev.timeout === "number" && ev.timeout > 0 ? { timeoutAt: Date.now() + ev.timeout } : {}),
          },
        });
        return;
      case "notify": {
        const level = ev.notifyType === "error" ? "error" : ev.notifyType === "warning" ? "warning" : "info";
        this.emitExtensionUi({ type: "notice", level, source: "notify", text: String(ev.message ?? "") });
        return;
      }
      case "setStatus":
        // Our extension pi-chat-suggestions.ts sends the next prompt that it suggests as a status with this key.
        if (ev.statusKey === SUGGESTION_KEY) {
          this.emitExtensionUi({ type: "suggestion", text: typeof ev.statusText === "string" && ev.statusText.trim() ? ev.statusText.trim() : null });
          return;
        }
        if (ev.statusKey === SUBAGENTS_KEY) {
          this.emitExtensionUi(subagentsWidget(ev.statusText));
          return;
        }
        this.emitExtensionUi({ type: "status", key: String(ev.statusKey ?? ""), text: typeof ev.statusText === "string" && ev.statusText.length ? ev.statusText : null });
        return;
      case "setWidget":
        this.emitExtensionUi({
          type: "widget", key: String(ev.widgetKey ?? ""), placement: ev.widgetPlacement === "belowEditor" ? "belowEditor" : "aboveEditor",
          lines: Array.isArray(ev.widgetLines) ? ev.widgetLines.slice(0, 200).map(String) : null,
        });
        return;
      case "setTitle":
        this.emitExtensionUi({ type: "title", text: typeof ev.title === "string" && ev.title ? ev.title : null });
        return;
      case "set_editor_text":
        this.emitExtensionUi({ type: "editor_text", text: typeof ev.text === "string" ? ev.text : null });
        return;
      default:
        // An unknown method that may await an answer: cancel it so Pi doesn't hang.
        if (id) this.proc?.write({ type: "extension_ui_response", id, cancelled: true });
    }
  }

  /**
   * During a session change, this also asks Pi which session it is on (see changeSession). A notice and text for the
   * composer wait until the change ends. Then changeSession passes on only those from the session that Pi ends on.
   * It drops those that the old session's extensions show as they end.
   */
  private emitExtensionUi(ev: SetUi["ev"] | HeldUi["ev"]): void {
    if (!this.sessionChanges.size) return this.emit(ev);
    let ui: SetUi | HeldUi;
    if (ev.type === "notice" || ev.type === "editor_text") {
      const holding = [...this.sessionChanges].filter((change) => change.held);
      if (!holding.length) return this.emit(ev);
      const held: HeldUi = (ui = { ev });
      for (const change of holding) change.held!.push(held);
    } else {
      const set: SetUi = (ui = { ev });
      // Only the last event for each status, widget, title or question is shown again, so `set` keeps no other.
      // A command can run for a long time, as `/handoff` does with a run in the new session.
      const key = uiKey(ev);
      for (const change of this.sessionChanges) {
        const i = change.set.findIndex((x) => uiKey(x.ev) === key);
        if (i >= 0) change.set.splice(i, 1);
        change.set.push(set);
      }
      this.emit(ev);
    }
    this.proc?.request("get_state", {}, 0).then((st) => (ui.session = (st as Rec).sessionId), () => {});
  }

  /**
   * Settle fallback: if Pi shows no activity for `delay` ms while the core
   * thinks a run is on, ask get_state and settle when Pi is idle.
   */
  private probe(delay: number): void {
    if (this.probeTimer) clearTimeout(this.probeTimer);
    const rev = this.activity;
    this.probeTimer = setTimeout(async () => {
      this.probeTimer = null;
      const pi = this.proc;
      const host = this.host;
      if (!pi || !host || rev !== this.activity) return;
      if (!host.running && !host.working) return;
      let st: Rec;
      try {
        st = (await pi.request("get_state", {}, 10_000)) as Rec;
      } catch {
        return;
      }
      if (rev !== this.activity) return;
      if (!st.isStreaming && !st.isCompacting && !(st.pendingMessageCount > 0)) {
        host.log("settled by get_state probe");
        host.emit({ type: "run_settled", aborted: false });
        this.refreshAfterExtensions();
      } else {
        this.probe(Math.max(delay, 2000));
      }
    }, delay);
  }

  /** A record over the 8 MiB cap: recover what it was from its head, so the timeline stays consistent. */
  private onOversized(o: Oversized): void {
    this.activity++;
    this.emit({ type: "heartbeat" });
    const type = /^\{"type":"([a-z_]+)"/.exec(o.head)?.[1] ?? null;
    const mb = (o.size / 1048576).toFixed(1);
    this.host?.log(`dropped an oversized Pi record (${type ?? "unknown"}, ${o.size} bytes)`);
    const tool = /^\{"type":"tool_execution_(start|update|end)","toolCallId":"([^"\\]+)","toolName":"([^"\\]+)"/.exec(o.head);
    if (tool) {
      const [, phase, callId, name] = tool as unknown as [string, string, string, string];
      this.emit({ type: "tool_started", callId, name });
      if (phase === "end") {
        const durationMs = Number(/"durationMs":(\d+)/.exec(o.head)?.[1]);
        this.emit({ type: "tool_ended", callId, name, isError: false, output: "", lostBytes: o.size, ...(Number.isFinite(durationMs) ? { durationMs } : {}) });
      }
    } else if (type === "message_end" && /^\{"type":"message_end","message":\{"role":"assistant"/.test(o.head)) {
      this.emit({ type: "assistant_end", content: [] });
    } else if (type === "message_start" && /"role":"user"/.test(o.head.slice(0, 64))) {
      // Whose it was is in the part dropped: no sender.
      this.emit({ type: "user_message", text: `[message too large to show: ${mb} MiB]`, images: 0, source: "external" });
    }
    this.emit({ type: "notice", level: "warning", source: "host", text: `Pi sent an update too large to show (${mb} MiB), so part of this turn is missing here.`, once: "run" });
    if (this.host?.running) this.probe(3000);
  }

  // ---------------------------------------------------------------- commands

  /**
   * The result has `sessionChanged` when the message was an extension's command that put Pi on another session, as
   * `ctx.newSession()` does. Pi doesn't say so in RPC mode, so this asks Pi for its state once the command is done.
   * Then `streaming` says whether Pi is still running in that session, as after an unawaited `sendUserMessage()`.
   */
  async prompt(p: Prompt): Promise<{ disposition: Disposition; sessionChanged?: boolean; streaming?: boolean }> {
    if (!/^\/\S/.test(p.text)) return this.send(p);
    // A command may change the session too, so the adapter keeps what extensions set while it runs, as changeSession does.
    const before = this.sessionId;
    const change: ExtensionUi = { set: [], held: null };
    this.sessionChanges.add(change);
    try {
      const r = await this.send(p);
      if (r.disposition !== "handled") return r;
      let st: Rec;
      try {
        st = (await this.readState(0)).st;
      } catch (e) {
        // If Pi has exited, the chat's notice of the exit says so.
        if (!(e instanceof AgentError && e.agentExited)) {
          const command = p.text.split(/\s/)[0];
          this.emit({ type: "notice", level: "warning", source: "host", text: `The chat couldn't ask Pi which session it is on after ${command}: ${e instanceof Error ? e.message : String(e)}. If ${command} opened another session, the chat still shows the old one.` });
        }
        return r;
      }
      if (st.sessionId === before) return r;
      this.sessionChanges.delete(change);
      this.showSet(change, st);
      return { ...r, sessionChanged: true, streaming: st.isStreaming === true };
    } finally {
      this.sessionChanges.delete(change);
    }
  }

  private async send(p: Prompt): Promise<{ disposition: Disposition }> {
    const pi = this.require();
    const behavior: "steer" | "followUp" | undefined = p.busy ? (p.mode === "followUp" ? "followUp" : "steer") : undefined;
    const images = p.images.map((i) => ({ type: "image", data: i.data, mimeType: i.mimeType }));
    // Recorded before anything awaits: the echo can come before the reply, and
    // Pi delivers in the order the messages were sent.
    const entry: (typeof this.unechoed)[number] = { id: p.id, kind: behavior ?? "prompt", text: p.text, lead: p.lead, images: p.images };
    this.unechoed.push(entry);
    const forget = () => {
      const i = this.unechoed.indexOf(entry);
      if (i >= 0) this.unechoed.splice(i, 1);
    };
    // An extension's command can start a run as it ends, and Pi sends that run's events right after its answer.
    // The adapter handles the answer before them, so the echo and the chat don't take the run for this message's.
    const onReply = (d: unknown) => {
      if ((d as Rec)?.disposition !== "handled") return;
      forget(); // an extension command: no message
      p.onHandled?.();
    };
    const d = (await this.sendOrder
      .then(async () => pi.request("prompt", { message: await this.asSent(p), ...(images.length ? { images } : {}), ...(behavior ? { streamingBehavior: behavior } : {}) }, 0, onReply))
      .catch((e) => {
        forget();
        throw e;
      })) as Rec;
    const disposition = String(d?.disposition ?? "started");
    if (disposition === "started") this.probe(5000);
    return { disposition };
  }

  /** The host's message a user echo is, in Pi's delivery order. */
  private takeEchoed(): string | undefined {
    const next = this.unechoed.find((u) => u.kind === "prompt") ?? this.unechoed.find((u) => u.kind === "steer") ?? this.unechoed.find((u) => u.kind === "followUp");
    if (!next) return undefined;
    this.unechoed.splice(this.unechoed.indexOf(next), 1);
    return next.id;
  }

  /** Drops queued messages and returns their text (for the composer). Called before `abort`. */
  async clearQueue(): Promise<string[]> {
    const pi = this.proc;
    if (!pi) return [];
    try {
      const q = (await pi.request("clear_queue", {}, 5_000)) as Rec;
      this.unechoed = this.unechoed.filter((u) => u.kind === "prompt");
      return [...(q?.steering ?? []), ...(q?.followUp ?? [])].map(String);
    } catch {
      return [];
    }
  }

  /**
   * The host can take this queued message (its id, from `prompt`) back now.
   * Pi's RPC has no per-message removal: clear its queue and re-add the rest.
   * Their order holds only while the whole queue is ours (we have their images too).
   */
  canRemoveQueued(id: string): boolean {
    return this.queueOurs && this.unechoed.some((u) => u.id === id && u.kind === "steer");
  }

  /** Takes the queued message back. Resolves false when Pi already took it. It emits the new `queue_changed`. */
  removeQueued(id: string): Promise<boolean> {
    const run = this.queueOp.then(() => this.clearAndReadd(id));
    this.queueOp = run.catch(() => {});
    return run;
  }

  private async clearAndReadd(id: string): Promise<boolean> {
    const pi = this.require();
    const q = (await pi.request("clear_queue", {}, 5_000)) as Rec;
    const steering = (q?.steering ?? []).map(String);
    const followUp = (q?.followUp ?? []).map(String);
    // Pi delivers its oldest steers first: the ones it gave back are our newest.
    const mine = this.unechoed.filter((u) => u.kind === "steer");
    const back = steering.length <= mine.length ? mine.slice(mine.length - steering.length) : [];
    const ours = new Set(back.map((u) => u.id));
    this.unechoed = this.unechoed.filter((u) => !ours.has(u.id) && u.kind !== "followUp");
    const found = ours.has(id);
    const busy = this.host?.running ?? true;
    if (back.length === steering.length) {
      for (const u of back) if (u.id !== id) await this.prompt({ id: u.id, text: u.text, ...(u.lead ? { lead: u.lead } : {}), images: u.images, mode: "steer", busy });
    } else {
      // Not all ours after all (an extension queued one meanwhile): put back what Pi returned, as text.
      for (const text of steering) await pi.request("prompt", { message: text, streamingBehavior: "steer" }, 0);
    }
    for (const text of followUp) await pi.request("prompt", { message: text, streamingBehavior: "followUp" }, 0);
    return found;
  }

  /** Stops the run. Fire and forget: `run_settled` follows. */
  abort(): void {
    const pi = this.proc;
    if (!pi) return;
    pi.request("abort", {}, 0)
      .then(() => this.probe(300))
      .catch(() => {});
    this.probe(5000);
  }

  answer(askId: string, a: AskAnswer): void {
    // An answered question is over: a session change under way doesn't show it again.
    for (const change of this.sessionChanges) {
      const i = change.set.findIndex((ui) => ui.ev.type === "ask" && ui.ev.ask.id === askId);
      if (i >= 0) change.set.splice(i, 1);
    }
    this.proc?.write({ type: "extension_ui_response", id: askId, ...a });
  }

  /** The normalized events that rebuild the current session's timeline. */
  async history(): Promise<NormalizedEvent[]> {
    const pi = this.require();
    try {
      const { entries, leafId } = (await pi.request("get_entries", {}, 30_000)) as Rec;
      return historyEvents(branchMessages(entries, leafId));
    } catch (e) {
      if (!(e instanceof AgentError) || e.agentExited) throw e;
      // The entries of a very long session can be too large for one reply (MAX_REPLY_BYTES). What the model still sees is smaller.
      const { messages } = (await pi.request("get_messages", {}, 30_000)) as Rec;
      const text = `The turns from before a compaction may be missing here: ${e.message}`;
      return [{ type: "notice", level: "warning", source: "host", text, ts: num(messages[0]?.timestamp) ?? Date.now() }, ...historyEvents(messages)];
    }
  }

  /** Reads the session file of an agent that isn't this one, such as a subagent, as it grows. */
  follow(file: string): SessionTail {
    return new PiSessionTail(file);
  }

  /**
   * /resume's sessions: as Pi's own picker (Tab for `all`), plus the current session's
   * folder (a --session given by path). The core keeps only this folder's for `cwd`, by
   * `SessionInfo.cwd` (a --session-dir holds every folder's).
   */
  readonly sessions: SessionSource = {
    files: (current, scope) => jsonlFiles([...sessionDirs(this.opts.cwd, this.opts.args, scope), ...(current ? [dirname(current)] : [])]),
    describe: describeSession,
  };

  listModels() { return this.modelsWithFavorites(); }

  setFavorite(change: Favorite) { return this.modelsWithFavorites(change); }

  private async modelsWithFavorites(change?: Favorite): Promise<AgentModel[]> {
    const d = (await this.require().request("get_available_models", {}, 30_000)) as Rec;
    const list = Array.isArray(d?.models) ? d.models : [];
    const models: AgentModel[] = list.map((m: Rec) => ({
      provider: String(m.provider), id: String(m.id), name: String(m.name ?? m.id), reasoning: m.reasoning === true, enabled: false,
    }));
    try {
      const path = modelSettings(this.opts.cwd, this.opts.args);
      const patterns = change ? await saveFavorite(path, models, change) : settingsForEdit(path).enabledModels;
      for (const { matches } of scopeMatches(models, patterns)) for (const m of matches) m.enabled = true;
    } catch (e) {
      // A broken settings file must not prevent picking a model, but never overwrite it.
      if (change) throw e;
    }
    return models;
  }

  /** Read at start and on a session change. */
  async commands(): Promise<AgentCommand[]> {
    const d = (await this.require().request("get_commands", {}, 15_000)) as Rec;
    const list: Rec[] = (Array.isArray(d?.commands) ? d.commands : []).filter((c: Rec) => c && typeof c === "object" && typeof c.name === "string");
    return list
      .map((c: Rec) => ({ name: c.name, description: typeof c.description === "string" ? c.description : "", source: c.source === "prompt" || c.source === "skill" ? c.source : "extension" }));
  }

  /**
   * A message as Pi gets it: Pi expands only its first `/skill:`, so one with
   * more skills carries the others' blocks after it (skill.ts). Throws when a
   * skill's file can't be found or read: nothing goes without it.
   */
  private async asSent(p: Prompt): Promise<string> {
    const lead = p.lead;
    if (!lead) return p.text;
    const [first, ...more] = lead.skills;
    const blocks = more.length ? await Promise.all(more.map(async (s) => piSkillBlock(s.name, await this.skillFiles.path(s.command)))) : [];
    return expandSkills(first!, blocks, lead.rest);
  }

  async usage(): Promise<UsageInfo> {
    const s = (await this.require().request("get_session_stats", {}, 15_000)) as Rec;
    const cu: Rec = s?.contextUsage ?? {};
    return {
      contextTokens: typeof cu.tokens === "number" ? cu.tokens : null,
      contextWindow: typeof cu.contextWindow === "number" ? cu.contextWindow : null,
      percent: typeof cu.percent === "number" ? cu.percent : null,
      cost: typeof s?.cost === "number" ? s.cost : null,
    };
  }

  /**
   * The argv of Pi's own TUI on this session, run in the chat's cwd. `handoffFile`: where
   * the lock extension writes the session the TUI ends on (HERDR_CHAT_HANDOFF; a fork, a
   * /resume), so the chat resumes that one.
   */
  tuiCommand(session: string, handoffFile: string | null): string[] {
    return withEnv(handoffFile ? { HERDR_CHAT_HANDOFF: handoffFile } : {}, this.opts.command, ["--session", session]);
  }

  /**
   * Pi's built-in commands its RPC mode doesn't run and the chat has no way of its own for
   * (Pi's BUILTIN_SLASH_COMMANDS). The chat lists them; picked, one opens the TUI on this
   * session and types `/<name>` there.
   */
  tuiCommands(): { name: string; description: string }[] {
    return [
      { name: "tree", description: "Navigate the session tree (switch branches)" },
      { name: "export", description: "Export the session (HTML, or a .html/.jsonl path)" },
      { name: "import", description: "Import a JSONL session" },
      { name: "share", description: "Share the session" },
      { name: "clone", description: "Duplicate the session at the current position" },
      { name: "session", description: "Show session info and stats" },
      { name: "changelog", description: "Show Pi's changelog" },
      { name: "hotkeys", description: "Show Pi's keyboard shortcuts" },
      { name: "trust", description: "Save the project trust decision" },
      { name: "logout", description: "Remove provider authentication" },
      { name: "bug", description: "Report a bug to the Pi developers" },
    ];
  }

  /** The argv of /login, /settings and /scoped-models: Pi's TUI with no session. The chat types `/<name>` there, which opens that screen. */
  utilityCommand(): string[] {
    return [this.opts.command, "--no-session"];
  }

  private inOrder(change: () => Promise<void>): Promise<void> {
    const run = this.changes.then(change);
    this.changes = run.catch(() => {});
    return run;
  }

  setModel(provider: string, id: string): Promise<void> {
    return this.inOrder(async () => {
      const m = (await this.require().request("set_model", { provider, modelId: id }, 30_000)) as Rec;
      const model = mapModel(m);
      if (model) this.emit({ type: "model", model });
      await this.refreshState();
    });
  }

  /** Rejects a level that the model lacks: Pi would use another one without saying so. */
  setThinking(level: string): Promise<void> {
    return this.inOrder(async () => {
      const { levels } = await this.readState(15_000);
      if (!levels.length) throw new Error("Pi has no thinking levels for this model");
      if (!levels.includes(level)) throw new Error(`Pi has no thinking level "${level}" for this model, only ${levels.join(", ")}`);
      await this.require().request("set_thinking_level", { level }, 15_000);
      this.emit({ type: "thinking", level });
      await this.refreshState();
    });
  }

  /** Resolves when compaction is done; rejects when it fails. */
  async compact(instructions?: string): Promise<void> {
    await this.require().request("compact", instructions ? { customInstructions: instructions } : {}, 0);
  }

  /**
   * Has Pi change its session. Before Pi answers, it ends the old session's extensions and starts the new session's.
   * Pi's terminal UI clears what the old ones showed and closes their open questions, but in RPC mode Pi doesn't say
   * that these have to go. So this clears everything, then shows again what the new ones have set and asked, and only
   * then the notices and the text for the composer that the new ones have shown. If the change is cancelled or fails,
   * Pi stays on its session. Then this passes on every notice and text that it held.
   *
   * The old ones can set something after the command too, such as a title as they end. So emitExtensionUi asks Pi each
   * time which session it is on, and only what came from the final session is shown again. If the chat switches to the
   * session that it is already on, this can't tell the old ones from the new ones, so all that came after the command stays.
   *
   * Neither the command nor get_state has a time limit. An extension may ask the person before Pi changes the session,
   * and the person takes as long as they need. The host locks the session that Pi is on, so it has to learn which one
   * that is, however late Pi answers.
   */
  private async changeSession(command: string, args: Rec, cancelled: string): Promise<Rec> {
    const change: ExtensionUi = { set: [], held: [] };
    this.sessionChanges.add(change);
    const pass = (ui: HeldUi) => {
      if (ui.sent) return;
      ui.sent = true;
      this.emit(ui.ev);
    };
    // Pi echoes a message only in the session it was sent to. One that Pi hasn't echoed by now, such as an extension's
    // command that still waits for an answer, would otherwise take the echo of the next message in the new session.
    const before = new Set(this.unechoed);
    try {
      const d = (await this.require().request(command, args, 0)) as Rec;
      if (d?.cancelled) throw new Error(cancelled);
      this.unechoed = this.unechoed.filter((u) => !before.has(u));
      const { st } = await this.readState(0);
      this.sessionChanges.delete(change);
      // No session yet: Pi answers in order, so this came after its answer to the command.
      const fromFinal = (ui: SetUi | HeldUi) => ui.session === undefined || ui.session === st.sessionId;
      this.showSet(change, st);
      for (const ui of change.held!) if (fromFinal(ui)) pass(ui);
      return d;
    } catch (e) {
      this.sessionChanges.delete(change);
      for (const ui of change.held!) pass(ui);
      throw e;
    }
  }

  /** Clears what the old session's extensions showed, then shows again what the session that Pi ends on (`st`) has set since the command. */
  private showSet(change: ExtensionUi, st: Rec): void {
    this.emit({ type: "extension_ui_cleared" });
    // No session yet: Pi answers in order, so this came after its answer to the command.
    for (const ui of change.set) if (ui.session === undefined || ui.session === st.sessionId) this.emit(ui.ev);
  }

  async newSession(): Promise<void> {
    await this.changeSession("new_session", {}, "An extension cancelled the new session");
  }

  async switchSession(path: string): Promise<void> {
    await this.changeSession("switch_session", { sessionPath: path }, "An extension cancelled the switch");
  }

  async setName(name: string): Promise<void> {
    await this.require().request("set_session_name", { name }, 15_000);
    this.emit({ type: "session", name: name || null });
  }

  /** The person's messages in this session, oldest first. */
  async forkPoints(): Promise<ForkPoint[]> {
    const d = (await this.require().request("get_fork_messages", {}, 15_000)) as Rec;
    const list: Rec[] = Array.isArray(d?.messages) ? d.messages : [];
    return list.filter((m) => typeof m?.entryId === "string").map((m) => ({ id: m.entryId, text: typed(String(m.text ?? "")) }));
  }

  /**
   * Pi's own fork: a new session file holding everything before that message (the one it
   * was forked from stays as it was). Pi switches to it, and the message's text comes
   * back for the composer.
   */
  async fork(point: string): Promise<{ text: string }> {
    const d = await this.changeSession("fork", { entryId: point }, "An extension cancelled the fork");
    return { text: typed(String(d?.text ?? "")) };
  }
}
