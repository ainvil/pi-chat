// Test harness: the real host process, a real TCP client, fake-pi or real Pi.
// It also loads our Pi extensions with a stand-in for Pi.
import assert from "node:assert/strict";
import { after, type TestContext } from "node:test";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, realpathSync, rmSync, utimesSync } from "node:fs";
import { basename, join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { ChatClient } from "../../host/client.ts";
import { unwrapEnv } from "../../host/process.ts";
import { PiProcess } from "../../host/providers/pi/rpc.ts";
import { readRegistry } from "../../host/registry.ts";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const FAKE_PI = join(ROOT, "tests", "fake-pi", "fake-pi.mjs");
export const SCENARIOS = join(ROOT, "tests", "fake-pi", "scenarios");
export const FIXTURES = join(ROOT, "tests", "fixtures");
export const ARTIFACTS = join(ROOT, "tests", "artifacts", "host");
export const HOST_ENTRY = join(ROOT, "host", "main.ts");
export const LOCK_EXTENSION = join(ROOT, "extension", "herdr-chat-lock.ts");

export type HostOptions = {
  name: string;
  scenario?: string | object; // file name in scenarios/ or an inline object
  replay?: string; // fixture file name
  speed?: number;
  session?: string;
  piArgs?: string[];
  pi?: string;
  env?: Record<string, string>;
  dir?: string; // reuse a temp dir (restart on the same state)
  cwd?: string;
  chat?: string;
  entry?: string; // another copy's host/main.ts
  appHome?: string; // the Herdr app's home, for a host that watches its chat's pane
};

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** Strips OSC/CSI from the host's screen output. */
export function plain(screen: string): string {
  return screen.replace(/\u001b\][^\u0007\u001b]*(\u0007|\u001b\\)/g, "").replace(/\u001b\[[0-9;?]*[A-Za-z~]/g, "").replace(/\r/g, "");
}

/** This process's environment without the variables of the Herdr terminal that the tests may run in. */
function envOutsideHerdr(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith("HC_") && !k.startsWith("HERDR_")) env[k] = v;
  return env;
}

/**
 * The folders that `tempDir()` made for this test file. They are removed when the file's process
 * exits with code 0. A failed test sets the code to 1, and then the folders stay: they hold the
 * state of each host and the commands that it sent to pi, which a look into the failure needs.
 */
const temps: string[] = [];
process.on("exit", (code) => {
  if (code === 0) for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

/** Makes a folder in the temp directory, named `<prefix>` and six random characters. */
export function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

/**
 * Every host that this test file started. A test that fails before its `finally` leaves one
 * running, and the test run would wait for it forever.
 */
const started: Host[] = [];
after(() => Promise.all(started.map((h) => h.stop())));

export class Host {
  opts: HostOptions;
  dir: string;
  cwd: string;
  stateDir: string;
  chat: string;
  proc!: ChildProcess;
  screen = "";
  piLog: string;
  clients: ChatClient[] = [];
  client!: ChatClient;
  exitCode: number | null = null;
  exited: Promise<number | null>;
  private exitResolve!: (c: number | null) => void;

  constructor(opts: HostOptions) {
    this.opts = opts;
    this.dir = opts.dir ?? realpathSync(tempDir(`pich-${opts.name}-`));
    this.cwd = opts.cwd ?? join(this.dir, "cwd");
    this.stateDir = join(this.dir, "state");
    this.chat = opts.chat ?? "c-test";
    this.piLog = join(this.dir, "pi-commands.jsonl");
    mkdirSync(this.cwd, { recursive: true });
    this.exited = new Promise((r) => (this.exitResolve = r));
  }

  async start(): Promise<this> {
    this.spawn();
    await this.registered();
    this.client = await this.connect();
    return this;
  }

  /** Starts the host process only (no wait): for tests that start several at once. */
  spawn(): this {
    const env = envOutsideHerdr();
    env.FAKE_PI_LOG = this.piLog;
    env.HERDR_CHAT_GH = "false"; // no test asks GitHub (pullrequest.test.ts has a gh of its own)
    env.FAKE_PI_SPEED = String(this.opts.speed ?? 4);
    if (this.opts.scenario) {
      let path: string;
      if (typeof this.opts.scenario === "string") path = join(SCENARIOS, this.opts.scenario);
      else {
        path = join(this.dir, "scenario.json");
        writeFileSync(path, JSON.stringify(this.opts.scenario));
      }
      env.FAKE_PI_SCENARIO = path;
    }
    if (this.opts.replay) env.FAKE_PI_REPLAY = join(FIXTURES, this.opts.replay);
    Object.assign(env, this.opts.env ?? {});
    const args = [this.opts.entry ?? HOST_ENTRY, "serve", "--chat", this.chat, "--cwd", this.cwd, "--state-dir", this.stateDir, "--pi", this.opts.pi ?? FAKE_PI];
    if (this.opts.session) args.push("--session", this.opts.session);
    if (this.opts.appHome) args.push("--app-home", this.opts.appHome);
    const piArgs = this.opts.piArgs ?? ["--session-dir", join(this.dir, "sessions")];
    if (piArgs.length) args.push("--", ...piArgs);
    this.proc = spawn(process.execPath, args, { cwd: this.cwd, env, stdio: ["pipe", "pipe", "pipe"] });
    started.push(this);
    this.proc.stdout!.on("data", (d) => (this.screen += d.toString("utf8")));
    this.proc.stderr!.on("data", (d) => (this.screen += d.toString("utf8")));
    this.proc.on("exit", (code) => {
      this.exitCode = code;
      this.exitResolve(code);
    });
    return this;
  }

  /** Waits until the registry names this process, with a port. */
  async registered(timeoutMs = 10_000): Promise<void> {
    const t0 = Date.now();
    for (;;) {
      const reg = readRegistry(this.stateDir, this.chat);
      if (reg?.port && reg.pid === this.proc.pid) return;
      if (this.exitCode !== null) throw new Error(`host exited early: ${this.screen}`);
      if (Date.now() - t0 > timeoutMs) throw new Error(`host did not register: ${this.screen}`);
      await sleep(20);
    }
  }

  async connect(kind = "test", o: { deltas?: boolean; view?: string; openChat?: boolean } = {}): Promise<ChatClient> {
    const reg = readRegistry(this.stateDir, this.chat)!;
    const c = await ChatClient.connect(reg.port!, reg.token, kind, 10_000, o);
    this.clients.push(c);
    return c;
  }

  get registry() {
    return readRegistry(this.stateDir, this.chat);
  }

  get transcript(): string {
    return plain(this.screen);
  }

  /** OSC 7501 states the host reported, in order. */
  get statuses(): string[] {
    return [...this.screen.matchAll(/\u001b\]7501;state=(\w+):app=[\w-]+(?::msg=([A-Za-z0-9+/=]*))?\u001b\\/g)].map((m) => (m[2] ? `${m[1]}(${Buffer.from(m[2], "base64").toString("utf8")})` : m[1]!));
  }

  /** The name that the host last reported in OSC 7501, by which Herdr picks its icon. */
  get app(): string | undefined {
    return [...this.screen.matchAll(/\u001b\]7501;state=\w+:app=([\w-]+)/g)].at(-1)?.[1];
  }

  /** OSC 0 titles the host set, in order. */
  get titles(): string[] {
    return [...this.screen.matchAll(/\u001b\]0;([^\u0007]*)\u0007/g)].map((m) => m[1]!);
  }

  async waitTitle(want: string, timeoutMs = 5000): Promise<void> {
    const t0 = Date.now();
    while (this.titles.at(-1) !== want) {
      if (Date.now() - t0 > timeoutMs) throw new Error(`title ${JSON.stringify(this.titles.at(-1))} never became ${JSON.stringify(want)}`);
      await sleep(20);
    }
  }

  /** Commands the host sent to fake-pi. */
  piCommands(): any[] {
    if (!existsSync(this.piLog)) return [];
    return readFileSync(this.piLog, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  }

  /** The fake Pis' starts (`_start`) and exits (`_exit`), in order. They alternate if each Pi exited by itself before the next one started. */
  get piLives(): string[] {
    return this.piCommands().map((x) => x.type).filter((t) => t === "_start" || t === "_exit");
  }

  /** Waits until fake-pi's log has `n` records of this type. */
  async waitPi(type: string, n: number, timeoutMs = 10_000): Promise<void> {
    const t0 = Date.now();
    while (this.piCommands().filter((x) => x.type === type).length < n) {
      if (Date.now() - t0 > timeoutMs) throw new Error(`fake-pi never logged ${type} ${n}x: ${this.piCommands().map((x) => x.type).join(", ")}`);
      await sleep(20);
    }
  }

  /** Runs `send`, and sends all its requests to the host in one packet. Otherwise, the second one can come 40 ms after the first. */
  atOnce<T>(send: () => T): T {
    this.client.socket.cork();
    try {
      return send();
    } finally {
      this.client.socket.uncork();
    }
  }

  /** Waits until the transcript matches (stdout can trail the TCP stream). */
  async waitTranscript(re: RegExp, timeoutMs = 5000): Promise<void> {
    const t0 = Date.now();
    while (!re.test(this.transcript)) {
      if (Date.now() - t0 > timeoutMs) throw new Error(`transcript never matched ${re}:\n${this.transcript}`);
      await sleep(20);
    }
  }

  /** Waits until the last OSC 7501 state reported matches. */
  async waitStatus(re: RegExp, timeoutMs = 5000): Promise<void> {
    const t0 = Date.now();
    while (!re.test(this.statuses.at(-1) ?? "")) {
      if (Date.now() - t0 > timeoutMs) throw new Error(`status ${this.statuses.at(-1)} never matched ${re}`);
      await sleep(20);
    }
  }

  writeStdin(text: string): void {
    this.proc.stdin!.write(text);
  }

  items(kind?: string): any[] {
    return kind ? this.client.items.filter((i) => i.kind === kind) : this.client.items;
  }

  /** Writes the run's artifact (final snapshot, transcript, statuses, commands), then checks every client saw `seq` without gaps. */
  artifact(test: string, extra: Record<string, unknown> = {}): string {
    mkdirSync(ARTIFACTS, { recursive: true });
    const path = join(ARTIFACTS, `${test}.json`);
    writeFileSync(
      path,
      JSON.stringify(
        {
          test,
          state: this.client?.state,
          items: this.client?.items,
          hasOlder: this.client?.hasOlder,
          transcript: this.transcript.split("\n"),
          osc: this.statuses,
          piCommands: this.piCommands().map((c) => c.type),
          records: this.client?.records.length,
          seqErrors: this.client?.seqErrors,
          ...extra,
        },
        null,
        2,
      ),
    );
    for (const c of this.clients) assert.deepEqual(c.seqErrors, [], `${test}: seq continuity`);
    return path;
  }

  async stop(): Promise<void> {
    for (const c of this.clients) if (!c.closed) c.close();
    if (this.exitCode !== null) return;
    this.proc.kill("SIGTERM");
    const late = setTimeout(() => this.proc.kill("SIGKILL"), 5000);
    await this.exited;
    clearTimeout(late);
  }
}

export async function startHost(opts: HostOptions): Promise<Host> {
  return new Host(opts).start();
}

/** Runs `run` on a host with two clients, each a chat view of its own, as when two Macs show one chat. */
export async function twoMacs(opts: HostOptions, run: (h: Host, a: ChatClient, b: ChatClient) => Promise<void>): Promise<void> {
  const h = await startHost(opts);
  try {
    const a = await h.connect("test", { view: "mac-a" });
    const b = await h.connect("test", { view: "mac-b" });
    await a.waitFor(idle, 10_000);
    await run(h, a, b);
    assert.deepEqual([...a.seqErrors, ...b.seqErrors], []);
  } finally {
    await h.stop();
  }
}

const terminalPis: PiProcess[] = [];
after(() => terminalPis.forEach((pi) => pi.killNow()));

/** The person's own Pi in the Herdr terminal `t-pi`: fake-pi stands in for it, driven over RPC. */
export type TerminalPi = {
  pi: PiProcess;
  /** Sends a message and waits for the end of its run. */
  prompt: (message: string) => Promise<void>;
  quit: () => Promise<unknown>;
};

/** Runs `argv` (a hand-off's, or fake-pi with its arguments), by default with the lock extension, and waits until it has opened its session. */
export async function startTerminalPi(at: { dir: string; cwd: string }, argv: string[], opts: { extension?: boolean } = {}): Promise<TerminalPi> {
  const { env: own, argv: [command, ...args] } = unwrapEnv(argv);
  if (opts.extension !== false) args.push("-e", LOCK_EXTENSION);
  const pi = new PiProcess({
    command: command!, args: ["--mode", "rpc", ...args, "--session-dir", join(at.dir, "sessions")], cwd: at.cwd,
    env: { ...envOutsideHerdr(), HC_TERMINAL_ID: "t-pi", FAKE_PI_SPEED: "4", FAKE_PI_MODE: "tui", ...own },
  });
  terminalPis.push(pi);
  let settled = () => {};
  pi.onEvent = (rec) => void (rec.type === "agent_settled" && settled());
  await pi.request("get_state");
  return {
    pi,
    prompt: async (message) => {
      const end = new Promise<void>((r) => (settled = r));
      await pi.request("prompt", { message });
      await end;
    },
    quit: () => {
      pi.child.stdin!.end();
      return pi.waitExit();
    },
  };
}

export const idle = (c: ChatClient) => c.state.phase === "idle";

/** A Pi session file as Pi writes it (header, then entries), last written at `t`. */
export function piSession(path: string, cwd: string, t: string, messages: object[]): void {
  const entries = messages.map((message, i) => ({ type: "message", id: `m${i}`, parentId: i ? `m${i - 1}` : null, timestamp: t, message }));
  writeFileSync(path, [{ type: "session", version: 3, id: basename(path), timestamp: t, cwd }, ...entries].map((e) => JSON.stringify(e)).join("\n") + "\n");
  utimesSync(path, new Date(t), new Date(t));
}
/** A message for `piSession`. */
export const text = (role: string, t: string) => ({ role, content: [{ type: "text", text: t }], timestamp: 1 });

/** The variables that our Pi extensions read. */
export type ExtensionEnv = { HERDR_CHAT_HOST?: string; HERDR_CHAT_HANDOFF?: string; HC_TERMINAL_ID?: string; PI_CHAT_SUGGESTIONS?: string; PI_CHAT_SUBAGENTS?: string; PI_CHAT_ID?: string; PI_CHAT_STATE_DIR?: string };
type Handler = (event: unknown, ctx: unknown) => unknown;

/**
 * Loads one of our Pi extensions with a stand-in for Pi's ExtensionAPI.
 * Returns the extension's handlers, the stand-in's event bus, and the usage that the extension added to the session.
 * The environment stays set until the test ends.
 */
export async function loadExtension(t: TestContext, file: string, env: ExtensionEnv = {}): Promise<{ handlers: Record<string, Handler>; events: EventEmitter; usage: unknown[] }> {
  for (const k of ["HERDR_CHAT_HOST", "HERDR_CHAT_HANDOFF", "HC_TERMINAL_ID", "PI_CHAT_SUGGESTIONS", "PI_CHAT_SUBAGENTS", "PI_CHAT_ID", "PI_CHAT_STATE_DIR"] as const) {
    const was = process.env[k];
    const set = (v: string | undefined) => void (v === undefined ? delete process.env[k] : (process.env[k] = v));
    set(env[k]);
    t.after(() => set(was));
  }
  const handlers: Record<string, Handler> = {};
  const events = new EventEmitter();
  // A variable path: tsc doesn't resolve the extension's Pi type imports (Pi isn't a dependency here).
  const mod = await import(join(ROOT, "extension", file));
  const usage: unknown[] = [];
  mod.default({ on: (name: string, fn: Handler) => (handlers[name] = fn), events, appendUsage: (record: unknown) => usage.push(record) });
  return { handlers, events, usage };
}
