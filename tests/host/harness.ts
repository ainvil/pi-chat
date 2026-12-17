// Test harness: the real host process, a real TCP client, fake-pi or real Pi.
import assert from "node:assert/strict";
import { after } from "node:test";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, realpathSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { ChatClient } from "../../host/client.ts";
import { unwrapEnv } from "../../host/process.ts";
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
    this.dir = opts.dir ?? realpathSync(mkdtempSync(join(tmpdir(), `pich-${opts.name}-`)));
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
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith("HC_") && !k.startsWith("HERDR_")) env[k] = v;
    env.FAKE_PI_LOG = this.piLog;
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

  async connect(kind = "test", o: { deltas?: boolean } = {}): Promise<ChatClient> {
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
    return [...this.screen.matchAll(/\u001b\]7501;state=(\w+):app=pi(?::msg=([A-Za-z0-9+/=]*))?\u001b\\/g)].map((m) => (m[2] ? `${m[1]}(${Buffer.from(m[2], "base64").toString("utf8")})` : m[1]!));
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

const terminalPis: ChildProcess[] = [];
after(() => terminalPis.forEach((p) => p.kill("SIGKILL")));

/** The person's own Pi in a terminal: fake-pi stands in for it, driven over RPC. */
export type TerminalPi = {
  proc: ChildProcess;
  exited: Promise<void>;
  send: (cmd: object) => void;
  /** Sends a message and waits for the end of its run. */
  prompt: (message: string) => Promise<void>;
  quit: () => Promise<void>;
};

/** Runs `argv` (a hand-off's, or fake-pi with its arguments) with the lock extension, and waits until it has opened its session. */
export async function startTerminalPi(at: { dir: string; cwd: string }, argv: string[], opts: { extension?: boolean } = {}): Promise<TerminalPi> {
  const { env: own, argv: [program, ...args] } = unwrapEnv(argv);
  const env: NodeJS.ProcessEnv = { ...process.env, FAKE_PI_SPEED: "4", ...own };
  delete env.HERDR_CHAT_HOST;
  if (opts.extension !== false) args.push("-e", LOCK_EXTENSION);
  const proc = spawn(program!, ["--mode", "rpc", ...args, "--session-dir", join(at.dir, "sessions")], { stdio: ["pipe", "pipe", "inherit"], env, cwd: at.cwd });
  terminalPis.push(proc);
  let out = "";
  proc.stdout!.on("data", (d) => (out += d));
  const exited = new Promise<void>((r) => proc.on("exit", () => r()));
  const send = (cmd: object) => void proc.stdin!.write(JSON.stringify(cmd) + "\n");
  const until = async (what: RegExp, count: number) => {
    const t0 = Date.now();
    while ((out.match(what) ?? []).length < count) {
      if (Date.now() - t0 > 5000) throw new Error(`Pi in the terminal never wrote ${what} ${count}x:\n${out}`);
      await sleep(20);
    }
  };
  let prompts = 0;
  send({ type: "get_state" });
  await until(/"command":"get_state"/g, 1);
  return {
    proc, exited, send,
    prompt: (message) => {
      send({ type: "prompt", message });
      return until(/"type":"agent_settled"/g, ++prompts);
    },
    quit: () => {
      proc.stdin!.end();
      return exited;
    },
  };
}

export const idle = (c: ChatClient) => c.state.phase === "idle";
