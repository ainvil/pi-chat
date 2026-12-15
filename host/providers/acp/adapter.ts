// An agent that speaks ACP (`<agent> acp`: JSON-RPC 2.0 over stdio, one per chat): Antigravity, omp, Devin.
// Uses the person's own CLI and login; streams text and thinking, tool cards, interactive permissions,
// model/effort/mode pickers, /resume via session/list + session/load, images, and /tui. What differs per
// agent (its name, where its sessions live, its TUI's argv, its tools) is its AcpProfile.
import { AcpProcess, AcpRpcError, type RequestId } from "./rpc.ts";
import { AcpMapper, mapStopReason, mapUsage, type TextFilter, type ToolMeta } from "./mapper.ts";
import { agentEnv } from "../env.ts";
import { num, str, type ToolMap } from "../../tools.ts";
import { AgentError } from "../types.ts";
import type {
  AdapterHost,
  AdapterOptions,
  AgentCommand,
  AgentModel,
  Ask,
  AskAnswer,
  Capabilities,
  Disposition,
  ImageBlock,
  ModelInfo,
  NormalizedEvent,
  PermissionChoice,
  PermissionMode,
  Prompt,
  ProviderAdapter,
  SessionInfo,
  SessionScope,
  SessionSource,
  StartInfo,
  StopReason,
  Usage,
  UsageInfo,
} from "../types.ts";

type Rec = Record<string, any>;

const CLIENT_NAME = "herdr-chat";
const CLIENT_VERSION = "0.1.0";

/** What one ACP agent does its own way. The rest of ACP is the same for all of them. */
export type AcpProfile = {
  /** The provider id (providers/index.ts) and the agent's name in messages ("Antigravity is not running"). */
  id: string;
  name: string;
  /** The provider half of the chat's model refs (`<modelProvider>/<model id>`). */
  modelProvider: string;
  tools: ToolMap;
  /** Until the agent's session says (its modes, its thought_level option). */
  permissionModes: PermissionMode[];
  thinkingLevels: string[];
  /** It reports the session's spend (`usage_update.cost`). */
  cost: boolean;
  /**
   * The files sessions live in (the chat's lock goes beside one), by id, in one look: an id with none on disk
   * isn't in the map.
   */
  sessionFiles(ids: string[]): Map<string, string>;
  /** The session id of a ref from sessionFiles or a /resume entry. */
  sessionIdOf(ref: string): string;
  /** The agent's TUI on a session: its arguments after the command (`/tui`). */
  tuiArgs(id: string): string[];
  /** The person's own defaults the agent's ACP mode doesn't apply itself, applied to a new session. */
  defaults?(): { model?: string; agentMode?: string };
  /** What the agent says about a tool call in its own `_meta` (its name for the tool, a declined call). */
  toolMeta?: ToolMeta;
  /** A rewrite of its reply text as it streams (its own markup shown as Markdown), one per turn. */
  replyText?(): TextFilter;
  /** A session/load error that means another process has the session open (the chat shows the conflict). */
  sessionBusy?: RegExp;
};

type PendingAsk = { rpcId: RequestId; optionIds: Set<string> };

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function mapPermissionKind(kind: unknown): PermissionChoice["kind"] {
  switch (kind) {
    case "allow_once":
      return "allow";
    case "allow_always":
      return "allow_always";
    case "reject_once":
    case "reject_always":
      return "deny";
    default:
      return "other";
  }
}

export class AcpAdapter implements ProviderAdapter {
  readonly id: string;
  readonly name: string;
  readonly tools: ToolMap;
  readonly capabilities: Capabilities;

  private opts: AdapterOptions;
  private profile: AcpProfile;
  private proc: AcpProcess | null = null;
  private host: AdapterHost | null = null;
  private mapper: AcpMapper;

  private sessionId: string | null = null;
  private configOptions: Rec[] = [];
  private availableModels: { modelId: string; name: string }[] = [];
  private currentModelId: string | null = null;
  private currentModeId: string | null = "default";
  private availableModes: PermissionMode[];
  private availableCommands: AgentCommand[] = [];

  private contextUsed: number | null = null;
  private contextWindow: number | null = null;
  private cost: number | null = null;

  private activePrompt = false;
  /** Bumped by every reset: a session/prompt reply from before it is ignored. */
  private promptGen = 0;
  private aborting = false;
  /**
   * The session's file is announced (the chat resumes and locks it). A new session's only from its first turn: agy
   * writes it no sooner, and a restart before then starts a new session.
   */
  private fileShown = false;
  private replayBuffer: NormalizedEvent[] | null = null;
  private loadedHistory: NormalizedEvent[] = [];
  private asks = new Map<string, PendingAsk>();
  /** Each conversation's title, from the last session/list (/resume names the chat with it). */
  private titles = new Map<string, string | null>();

  constructor(opts: AdapterOptions, profile: AcpProfile) {
    this.opts = opts;
    this.profile = profile;
    this.id = profile.id;
    this.name = profile.name;
    this.tools = profile.tools;
    this.availableModes = profile.permissionModes;
    this.mapper = new AcpMapper({ toolMeta: profile.toolMeta, replyText: profile.replyText });
    // No steers: ACP runs one prompt per session at a time, so the host holds what is sent mid-run until it settles.
    this.capabilities = {
      steer: false,
      followUp: true,
      thinkingLevels: profile.thinkingLevels,
      permissions: true,
      permissionModes: profile.permissionModes,
      extensionUi: false,
      compact: false,
      compactInstructions: false,
      rename: false,
      fork: false,
      images: true,
      cost: profile.cost,
      tui: true,
    };
  }

  get alive(): boolean {
    return !!this.proc && !this.proc.exited;
  }

  private emit(ev: NormalizedEvent): void {
    this.host?.emit(ev);
  }

  private emitAll(evs: NormalizedEvent[]): void {
    for (const ev of evs) this.emit(ev);
  }

  private require(): AcpProcess {
    if (!this.proc || this.proc.exited) throw new AgentError(`${this.name} is not running. Use /reload to restart it.`, true);
    return this.proc;
  }

  private requireSession(): string {
    if (!this.sessionId) throw new AgentError(`${this.name} has no session open. Use /reload to restart it.`);
    return this.sessionId;
  }

  /** A config option by its id or its category (ACP's `model`, `thought_level`, `mode`): agents name the ids their own way. */
  private configOpt(id: string): Rec | undefined {
    return this.configOptions.find((o) => o?.id === id) ?? this.configOptions.find((o) => o?.category === id);
  }

  /** Set a config option found by id or category: by the agent's own id for it (omp's thinking is `thinking`). */
  private async setConfigOption(proc: AcpProcess, sessionId: string, category: string, value: string): Promise<Rec> {
    const configId = str(this.configOpt(category)?.id) ?? category;
    return proc.request("session/set_config_option", { sessionId, configId, value }, 15_000);
  }

  private modelInfo(): ModelInfo {
    const opt = this.configOpt("model");
    if (opt && typeof opt.currentValue === "string") {
      const id = opt.currentValue;
      const found = Array.isArray(opt.options) ? opt.options.find((x: Rec) => x?.value === id) : null;
      const thought = this.configOpt("thought_level");
      return {
        provider: this.profile.modelProvider,
        id,
        name: str(found?.name) ?? id,
        reasoning: Boolean(thought && Array.isArray(thought.options) && thought.options.length > 0),
        contextWindow: this.contextWindow,
        input: ["text", "image"],
      };
    }
    const id = this.currentModelId ?? "default";
    const found = this.availableModels.find((m) => m.modelId === id);
    return {
      provider: this.profile.modelProvider,
      id,
      name: found?.name ?? id,
      reasoning: true,
      contextWindow: this.contextWindow,
      input: ["text", "image"],
    };
  }

  private modelRef(): string {
    const m = this.modelInfo();
    return `${m.provider}/${m.id}`;
  }

  private applySessionMeta(res: Rec): void {
    if (Array.isArray(res.configOptions)) {
      this.configOptions = res.configOptions;
    }
    if (res.models && typeof res.models === "object") {
      if (Array.isArray(res.models.availableModels)) {
        this.availableModels = res.models.availableModels
          .filter((m: Rec) => typeof m?.modelId === "string")
          .map((m: Rec) => ({ modelId: m.modelId, name: str(m.name) ?? m.modelId }));
      }
      if (typeof res.models.currentModelId === "string") {
        this.currentModelId = res.models.currentModelId;
      }
    }
    if (res.modes && typeof res.modes === "object") {
      if (Array.isArray(res.modes.availableModes) && res.modes.availableModes.length) {
        this.availableModes = res.modes.availableModes
          .filter((m: Rec) => typeof m?.id === "string")
          .map((m: Rec) => ({
            id: m.id,
            label: str(m.name) ?? m.id,
            ...(str(m.description) ? { description: m.description } : {}),
          }));
      }
      if (typeof res.modes.currentModeId === "string") {
        this.currentModeId = res.modes.currentModeId;
      }
    }
    this.emitConfigState();
  }

  private emitConfigState(): void {
    const thought = this.configOpt("thought_level");
    const levels = Array.isArray(thought?.options)
      ? thought.options.map((o: Rec) => str(o?.value)).filter((v: string | undefined): v is string => Boolean(v))
      : [];
    const modeOpt = this.configOpt("mode");
    const mode = str(modeOpt?.currentValue) ?? this.currentModeId;
    this.emit({ type: "model", model: this.modelInfo() });
    this.emit({
      type: "capabilities",
      capabilities: {
        thinkingLevels: levels,
        permissionModes: this.availableModes,
      },
    });
    if (typeof thought?.currentValue === "string") {
      this.emit({ type: "thinking", level: thought.currentValue });
    }
    if (mode) {
      this.currentModeId = mode;
      this.emit({ type: "permission_mode", mode });
    }
  }

  /**
   * /new or /resume while a run is on: the run ends here, aborted, as the core waits for it to settle. Its prompt's
   * late reply then settles nothing (resetRunState moves promptGen on).
   */
  private dropRun(): void {
    if (!this.activePrompt) return;
    this.emitAll(this.mapper.finishTurn({ stopReason: "aborted", model: this.modelRef() }));
    this.emit({ type: "turn_end" });
    this.emit({ type: "run_settled", aborted: true });
    this.resetRunState();
  }

  private resetRunState(): void {
    this.activePrompt = false;
    this.promptGen++;
    this.aborting = false;
    this.asks.clear();
  }

  private promptBlocks(p: { text: string; images: ImageBlock[] }): Rec[] {
    const blocks: Rec[] = [];
    if (p.text) blocks.push({ type: "text", text: p.text });
    for (const img of p.images) {
      blocks.push({ type: "image", data: img.data, mimeType: img.mimeType });
    }
    return blocks;
  }

  // ---------------------------------------------------------------- lifecycle

  async start(session: string | null, host: AdapterHost): Promise<StartInfo> {
    this.host = host;
    this.mapper.reset();
    this.resetRunState();
    this.loadedHistory = [];
    this.replayBuffer = null;

    const args = ["acp", ...this.opts.args];
    host.log(`spawn ${this.opts.command} ${args.join(" ")}`);
    const env = agentEnv({});
    const p = new AcpProcess({ command: this.opts.command, args, cwd: this.opts.cwd, env, label: this.name });
    this.proc = p;

    p.onNotification = (method, params) => {
      if (this.proc !== p) return;
      this.onNotification(method, params);
    };
    p.onServerRequest = (id, method, params) => {
      if (this.proc !== p) return;
      this.onServerRequest(id, method, params);
    };
    p.onStderrLine = (line) => {
      if (this.proc !== p) return;
      host.log(`${this.id} stderr: ${line.slice(0, 300)}`);
    };
    p.onBadLine = (line) => {
      if (this.proc !== p) return;
      host.log(`${this.id} stdout (not JSON): ${line.slice(0, 200)}`);
    };
    p.onOversized = (o) => {
      if (this.proc !== p) return;
      host.log(`dropped oversized ${this.id} record (${o.size} bytes)`);
      this.emit({ type: "heartbeat" });
      this.emit({
        type: "notice",
        level: "warning",
        source: "host",
        text: `${this.name} sent an update too large to show (${(o.size / 1048576).toFixed(1)} MiB).`,
        once: "run",
      });
    };
    p.onExit = (info) => {
      if (this.proc !== p) return;
      this.proc = null;
      this.resetRunState();
      host.emit({
        type: "exited",
        code: info.code,
        signal: info.signal,
        stderrTail: info.stderr,
        ...(info.spawnError ? { spawnError: info.spawnError } : {}),
        command: this.opts.command,
      });
    };

    const init = await p.request("initialize", {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: CLIENT_NAME, version: CLIENT_VERSION },
    }, 30_000);

    const version = str(init?.agentInfo?.version) ?? null;
    this.emit({ type: "version", version });
    // ACP's promptCapabilities: images only where the agent takes them.
    if (init?.agentCapabilities?.promptCapabilities?.image === false) this.emit({ type: "capabilities", capabilities: { images: false } });

    if (session) {
      const hasHistory = await this.openExistingSession(p, session);
      return { streaming: false, hasHistory };
    }
    await this.openNewSession(p);
    return { streaming: false, hasHistory: false };
  }

  private async openNewSession(p: AcpProcess): Promise<void> {
    this.dropRun();
    this.mapper.reset();
    this.resetRunState();
    this.loadedHistory = [];
    this.contextUsed = 0;
    this.cost = null;
    const res = await p.request("session/new", { cwd: this.opts.cwd, mcpServers: [] }, 30_000);
    const sid = str(res?.sessionId);
    if (!sid) throw new AgentError(`${this.name} did not return a sessionId`);
    this.sessionId = sid;
    this.fileShown = false;
    // No file yet: it is announced at the first turn (showFile), so a restart before then starts a new one.
    this.emit({ type: "session", id: sid, file: null, name: null });
    this.applySessionMeta(res);
    await this.applyUserDefaults();
  }

  private sessionFile(id: string): string | null {
    return this.profile.sessionFiles([id]).get(id) ?? null;
  }

  /** The session's file, at its first turn. */
  private showFile(): void {
    if (this.fileShown || !this.sessionId) return;
    const file = this.sessionFile(this.sessionId);
    if (!file) return;
    this.fileShown = true;
    this.emit({ type: "session", file });
  }

  private async applyUserDefaults(): Promise<void> {
    const s = this.profile.defaults?.() ?? {};
    if (s.model) {
      const want = s.model;
      const opt = this.configOpt("model");
      const options = Array.isArray(opt?.options) ? (opt.options as Rec[]) : [];
      const avail = this.availableModels.find((m) => m.modelId === want || m.name === want);
      const optMatch = options.find((o) => o?.value === want || o?.name === want);
      const targetId = avail?.modelId ?? str(optMatch?.value);
      const currentOptVal = str(opt?.currentValue);
      if (targetId && targetId !== this.currentModelId && targetId !== currentOptVal) {
        try {
          await this.setModel(this.profile.modelProvider, targetId);
        } catch (e) {
          this.host?.log(`failed to apply ${this.id} default model (${want}): ${errText(e)}`);
        }
      }
    }
    if (s.agentMode && this.availableModes.some((m) => m.id === s.agentMode) && s.agentMode !== this.currentModeId) {
      try {
        await this.setPermissionMode(s.agentMode);
      } catch (e) {
        this.host?.log(`failed to apply ${this.id} default agentMode (${s.agentMode}): ${errText(e)}`);
      }
    }
  }

  private async openExistingSession(p: AcpProcess, sessionRef: string): Promise<boolean> {
    const sessionId = this.profile.sessionIdOf(sessionRef);
    const name = this.titles.get(sessionId) ?? null;
    const prevSessionId = this.sessionId;
    this.dropRun();
    this.sessionId = sessionId;
    this.mapper.reset();
    this.resetRunState();
    this.replayBuffer = [];
    this.loadedHistory = [];
    try {
      const res = await p.request("session/load", { sessionId, cwd: this.opts.cwd, mcpServers: [] }, 30_000);
      const sid = str(res?.sessionId) ?? sessionId;
      this.sessionId = sid;
      const tail = this.mapper.finishTurn({ stopReason: "stop", model: this.modelRef() });
      const buffered = [...(this.replayBuffer ?? []), ...tail];
      this.replayBuffer = null;
      this.loadedHistory = buffered;
      this.cost = null;
      const file = this.sessionFile(sid);
      this.fileShown = file !== null;
      this.emit({ type: "session", id: sid, file, name });
      this.applySessionMeta(res);
      return this.loadedHistory.length > 0;
    } catch (e) {
      this.sessionId = prevSessionId;
      this.replayBuffer = null;
      if (this.profile.sessionBusy?.test(errText(e))) {
        throw new AgentError(`This ${this.name} session is open in another ${this.name} process. Close it there, then use /reload.`, false, true);
      }
      throw e;
    }
  }

  async dispose(): Promise<void> {
    const p = this.proc;
    this.proc = null;
    this.resetRunState();
    if (!p) return;
    await p.stop();
  }

  kill(): void {
    const p = this.proc;
    this.proc = null;
    this.resetRunState();
    p?.killNow();
  }

  // ---------------------------------------------------------------- notifications & asks

  private onNotification(method: string, params: Rec): void {
    if (method !== "session/update") return;
    const sid = str(params.sessionId);
    if (this.sessionId && sid && sid !== this.sessionId) return;
    const u = params.update as Rec | undefined;
    if (!u || typeof u !== "object") return;
    const kind = str(u.sessionUpdate);
    if (!kind) return;

    this.emit({ type: "heartbeat" });

    if (kind === "available_commands_update") {
      if (Array.isArray(u.availableCommands)) {
        this.availableCommands = (u.availableCommands as Rec[])
          .filter((c) => typeof c?.name === "string" && c.name.trim())
          .map((c) => ({
            name: String(c.name).replace(/^\//, ""),
            description: str(c.description) ?? "",
            source: "extension" as const,
          }));
        // Agents send their commands after session/new answers (omp a moment later): the core reads them again.
        this.emit({ type: "commands_changed" });
      }
      return;
    }
    if (kind === "usage_update") {
      const used = num(u.used);
      const size = num(u.size);
      if (used !== undefined) this.contextUsed = used;
      if (size !== undefined && size > 0) this.contextWindow = size;
      // ACP's cost is {amount, currency}; the chat shows dollars, as every agent's.
      const cost = u.cost && typeof u.cost === "object" ? num(u.cost.amount) : undefined;
      if (cost !== undefined && (str(u.cost.currency) ?? "USD") === "USD") this.cost = cost;
      return;
    }
    if (kind === "config_option_update") {
      if (Array.isArray(u.configOptions)) {
        this.configOptions = u.configOptions;
        this.emitConfigState();
      }
      return;
    }

    if (kind === "current_mode_update") this.setModeCache(str(u.currentModeId));
    const replay = this.replayBuffer !== null;
    const evs = this.mapper.onUpdate(u, { replay, model: this.modelRef() });
    if (replay) {
      for (const ev of evs) {
        if (ev.type === "session" || ev.type === "permission_mode") this.emit(ev);
        else this.replayBuffer!.push(ev);
      }
    } else {
      this.emitAll(evs);
    }
  }

  private onServerRequest(rpcId: RequestId, method: string, params: Rec): void {
    if (method === "session/request_permission") {
      const askId = `${this.id}-perm-${String(rpcId)}`;
      const tc = (params.toolCall ?? {}) as Rec;
      const options = Array.isArray(params.options) ? (params.options as Rec[]) : [];
      const choices: PermissionChoice[] = options
        .filter((o) => typeof o?.optionId === "string")
        .map((o) => ({
          id: o.optionId,
          label: str(o.name) ?? o.optionId,
          kind: mapPermissionKind(o.kind),
        }));
      if (!choices.length) {
        choices.push(
          { id: "allow_once", label: "Allow once", kind: "allow" },
          { id: "reject_once", label: "Deny", kind: "deny" },
        );
      }
      this.asks.set(askId, { rpcId, optionIds: new Set(choices.map((c) => c.id)) });
      // An ask may name its call only by id (Devin): the call's card says what it is.
      const seen = str(tc.toolCallId) ? this.mapper.tool(tc.toolCallId) : undefined;
      const toolName = this.profile.toolMeta?.(tc).name ?? str(tc.name) ?? seen?.name ?? str(tc.title);
      const toolArgs = tc.args ?? tc.rawInput ?? seen?.args;
      const ask: Ask = {
        id: askId,
        kind: "permission",
        title: str(tc.title) ?? (toolName ? `Allow ${toolName}?` : "Allow action?"),
        ...(toolName ? { tool: { name: toolName, args: toolArgs, ...(str(tc.toolCallId) ? { callId: tc.toolCallId } : {}) } } : {}),
        choices,
      };
      this.emit({ type: "ask", ask });
      return;
    }
    this.proc?.respondError(rpcId, -32601, `Unsupported client method: ${method}`);
  }

  answer(askId: string, answer: AskAnswer): void {
    const open = this.asks.get(askId);
    if (!open) return;
    this.asks.delete(askId);
    if ("cancelled" in answer && answer.cancelled) {
      this.proc?.respond(open.rpcId, { outcome: { outcome: "cancelled" } });
    } else if ("choice" in answer && open.optionIds.has(answer.choice)) {
      this.proc?.respond(open.rpcId, { outcome: { outcome: "selected", optionId: answer.choice } });
    } else {
      this.proc?.respond(open.rpcId, { outcome: { outcome: "cancelled" } });
    }
  }

  // ---------------------------------------------------------------- turns

  async prompt(p: Prompt): Promise<{ disposition: Disposition }> {
    const proc = this.require();
    const sessionId = this.requireSession();
    const blocks = this.promptBlocks(p);
    if (!blocks.length) throw new AgentError("Nothing to send");
    // One prompt at a time: capabilities.steer is false, so the host holds what is sent mid-run.
    if (this.activePrompt) throw new AgentError(`${this.name} is still working: send it after this run, or press Esc to stop.`);

    this.activePrompt = true;
    this.aborting = false;
    this.mapper.reset();
    const gen = this.promptGen;
    this.emit({
      type: "user_message",
      text: p.lead ? p.lead.rest : p.text,
      images: p.images.length,
      ...(p.images.length ? { imageBlocks: p.images } : {}),
      ...(p.lead?.skills.length ? { skills: p.lead.skills } : {}),
      clientId: p.id,
    });
    this.emit({ type: "run_started" });
    // The conversation exists from its first turn on: now it can be resumed and locked.
    this.showFile();
    proc.request("session/prompt", { sessionId, prompt: blocks }, 0).then(
      (res) => this.settle(proc, gen, { stopReason: mapStopReason(res?.stopReason), usage: mapUsage(res?.usage) }),
      (err) => {
        if (err instanceof AcpRpcError && err.agentExited) return; // reported as `exited`: no run to settle
        this.settle(proc, gen, { stopReason: "error", error: errText(err) });
      },
    );
    return { disposition: "started" };
  }

  /** The run's prompt answered (or failed): its turn ends and it settles. An abort wins over what the agent said. */
  private settle(proc: AcpProcess, gen: number, end: { stopReason: StopReason; usage?: Usage; error?: string }): void {
    if (this.proc !== proc || gen !== this.promptGen) return;
    const aborted = this.aborting;
    this.activePrompt = false;
    this.aborting = false;
    const stopReason: StopReason = aborted ? "aborted" : end.stopReason;
    this.emitAll(this.mapper.finishTurn({
      stopReason,
      model: this.modelRef(),
      ...(end.usage ? { usage: end.usage } : {}),
      ...(!aborted && end.error ? { error: end.error } : {}),
    }));
    this.emit({ type: "turn_end" });
    this.emit({ type: "run_settled", aborted });
  }

  /** Nothing to drop: the host holds every message sent mid-run (capabilities.steer is false). */
  async clearQueue(): Promise<string[]> {
    return [];
  }

  abort(): void {
    if (!this.proc || this.proc.exited || !this.sessionId) return;
    this.aborting = true;
    for (const [id, open] of this.asks) {
      this.asks.delete(id);
      this.proc.respond(open.rpcId, { outcome: { outcome: "cancelled" } });
      this.emit({ type: "ask_closed", id });
    }
    this.proc.notify("session/cancel", { sessionId: this.sessionId });
  }

  // ---------------------------------------------------------------- queries

  async history(): Promise<NormalizedEvent[]> {
    return this.loadedHistory;
  }

  readonly sessions: SessionSource = {
    kind: "agent",
    list: async (scope: SessionScope): Promise<SessionInfo[]> => {
      const proc = this.require();
      const params: Rec = scope === "cwd" ? { cwd: this.opts.cwd } : {};
      const res = await proc.request("session/list", params, 15_000);
      const raw = (Array.isArray(res?.sessions) ? (res.sessions as Rec[]) : []).filter((s) => typeof s?.sessionId === "string");
      const files = this.profile.sessionFiles(raw.map((s) => s.sessionId));
      return raw
        .map((s) => {
          const updatedAt = str(s.updatedAt);
          const modified = updatedAt ? Date.parse(updatedAt) || 0 : 0;
          const title = str(s.title) ?? null;
          this.titles.set(s.sessionId, title);
          return {
            path: files.get(s.sessionId) ?? s.sessionId,
            name: title,
            firstMessage: title ?? s.sessionId,
            modified,
            messageCount: null,
            cwd: str(s.cwd) ?? null,
          };
        });
    },
  };

  async listModels(): Promise<AgentModel[]> {
    const opt = this.configOpt("model");
    if (opt && Array.isArray(opt.options) && opt.options.length) {
      return (opt.options as Rec[])
        .filter((o) => typeof o?.value === "string")
        .map((o) => ({
          provider: this.profile.modelProvider,
          id: o.value,
          name: str(o.name) ?? o.value,
          reasoning: true,
          enabled: true,
        }));
    }
    return this.availableModels.map((m) => ({
      provider: this.profile.modelProvider,
      id: m.modelId,
      name: m.name,
      reasoning: true,
      enabled: true,
    }));
  }

  async commands(): Promise<AgentCommand[]> {
    return this.availableCommands;
  }

  async usage(): Promise<UsageInfo> {
    const used = this.contextUsed;
    const win = this.contextWindow;
    const percent = used !== null && win !== null && win > 0 ? Math.min(100, (used / win) * 100) : null;
    return { contextTokens: used, contextWindow: win, percent, cost: this.profile.cost ? this.cost : null };
  }

  tuiCommand(session: string): string[] {
    return [this.opts.command, ...this.profile.tuiArgs(this.profile.sessionIdOf(session))];
  }

  // ---------------------------------------------------------------- settings & sessions

  async setModel(_provider: string, id: string): Promise<void> {
    const proc = this.require();
    const sessionId = this.requireSession();
    const opt = this.configOpt("model");
    if (opt && Array.isArray(opt.options) && opt.options.some((o: Rec) => o?.value === id)) {
      try {
        const res = await this.setConfigOption(proc, sessionId, "model", id);
        if (Array.isArray(res?.configOptions)) this.configOptions = res.configOptions;
        else opt.currentValue = id;
        this.emitConfigState();
        return;
      } catch (e) {
        // An agent without session/set_config_option (-32601): the older session/set_model below.
        if (!(e instanceof AcpRpcError) || e.code !== -32601) throw e;
        opt.currentValue = id;
      }
    }
    await proc.request("session/set_model", { sessionId, modelId: id }, 15_000);
    this.currentModelId = id;
    this.emitConfigState();
  }

  async setThinking(level: string): Promise<void> {
    const proc = this.require();
    const sessionId = this.requireSession();
    const res = await this.setConfigOption(proc, sessionId, "thought_level", level);
    if (Array.isArray(res?.configOptions)) {
      this.configOptions = res.configOptions;
      this.emitConfigState();
    } else {
      this.emit({ type: "thinking", level });
    }
  }

  async setPermissionMode(mode: string): Promise<void> {
    const proc = this.require();
    const sessionId = this.requireSession();
    await proc.request("session/set_mode", { sessionId, modeId: mode }, 15_000);
    this.setModeCache(mode);
    this.emit({ type: "permission_mode", mode });
  }

  /** The mode the agent runs in now, in the cached `mode` config option too (emitConfigState reads that first). */
  private setModeCache(mode: string | undefined): void {
    if (!mode) return;
    this.currentModeId = mode;
    const opt = this.configOpt("mode");
    if (opt) opt.currentValue = mode;
  }

  async compact(): Promise<void> {
    throw new AgentError(`${this.name} can't compact from the chat.`);
  }

  async newSession(): Promise<void> {
    const proc = this.require();
    await this.openNewSession(proc);
  }

  async switchSession(path: string): Promise<void> {
    const proc = this.require();
    await this.openExistingSession(proc, path);
  }

  async setName(): Promise<void> {
    throw new AgentError(`${this.name} names sessions automatically.`);
  }
}
