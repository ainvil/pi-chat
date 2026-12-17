// How a chat starts its host, and what it shows if that fails (herdr-app/mods/chat/connection.js). The hosts are real,
// with the fake pi. The Herdr app and herdr-core are stand-ins, and so is the clock that the chat reads.
import { test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { on, once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket, { WebSocketServer } from "ws";
import { claimChat } from "../../host/claim.ts";
import { FAKE_PI, Host, ROOT, sleep } from "./harness.ts";

const HOST = join(ROOT, "bin", "herdr-chat-host");

let current: App; // the running test's

/** The app's WebSocket, as far as transport.js uses it. */
async function connect(url: string) {
  const ws = new WebSocket(url);
  const messages = on(ws, "message", { close: ["close"] });
  await once(ws, "open");
  return {
    write: async (text: string) => ws.send(text),
    read: async () => {
      const { value, done } = await messages.next();
      if (done) throw new Error("closed");
      return String(value[0]);
    },
    close: async () => ws.close(),
  };
}

// What the chat's modules take from the app. The ones that draw are not called here.
Object.assign(globalThis, {
  standIns: {
    appHome: () => current.home,
    hc: (args: string[]) => current.hc(args),
    readTextFile: async (path: string) => readFileSync(path, "utf8"),
    terminals: () => current.terminals.filter((x) => x.listed && x.state === "live"),
    WebSocket: { connect },
  },
});
registerHooks({
  resolve: (specifier, context, next) =>
    ["herdr", "websocket", "gpui-kit", "gpui-base"].includes(specifier)
      ? { url: "data:text/javascript,export const { appHome, hc, readTextFile, settings, terminals, WebSocket, div, image, svg, h_flex } = globalThis.standIns;", shortCircuit: true }
      : next(specifier, context),
});
const { Connection } = await import("../../herdr-app/mods/chat/connection.js");
type Connection = InstanceType<typeof Connection>;

type Terminal = {
  address: string;
  state: "live" | "finished";
  argv: string[];
  labels: Record<string, string>;
  exit_code: number | null;
  signal: number | null;
  listed: boolean;
  printed: string;
  proc: ChildProcess;
};

async function until(what: string, done: () => boolean): Promise<void> {
  for (const t0 = performance.now(); !done(); await sleep(10)) if (performance.now() - t0 > 30_000) throw new Error(`not within 30 s: ${what}`);
}

/** The Herdr app and herdr-core. A test can give a shell script to run in place of the host. */
class App {
  home = realpathSync(mkdtempSync(join(tmpdir(), "pich-start-")));
  stateDir = join(this.home, "data", "pi-chat");
  terminals: Terminal[] = [];
  /** Why hc itself doesn't run, if it doesn't. */
  noHc: string | null = null;
  /** A command of hc that fails because it doesn't reach the core. */
  failing: string | null = null;
  private chats: Connection[] = [];
  private clock: TestContext["mock"]["timers"];
  private rounds = 0;

  constructor(t: TestContext, host?: string) {
    current = this;
    this.clock = t.mock.timers;
    this.clock.enable({ apis: ["Date"], now: Date.now() });
    for (const dir of ["mods/pi-chat", "data/pi-chat"]) mkdirSync(join(this.home, dir), { recursive: true });
    if (host !== undefined) writeFileSync(join(this.home, "herdr-chat-host"), `#!/bin/sh\n${host}\n`, { mode: 0o755 });
    writeFileSync(join(this.home, "mods/pi-chat/config.json"), JSON.stringify({ host: host === undefined ? HOST : join(this.home, "herdr-chat-host"), node: process.execPath, pi: FAKE_PI }));
    t.after(() => {
      for (const conn of this.chats) conn.close();
      for (const { proc } of this.terminals) proc.kill("SIGKILL");
    });
  }

  /** The person's settings: variables for the host. */
  env(env: Record<string, string>): void {
    writeFileSync(join(this.stateDir, "settings.json"), JSON.stringify({ env }));
  }

  /** Opens the chat in a window, and records the statuses that it goes through. */
  open(chat = "c-test"): { conn: Connection; seen: string[] } {
    const seen: string[] = [];
    const conn: Connection = new Connection({ chat, cwd: this.home, place: () => ({ space: "s", tab: "t" }), onRecord: () => {}, onChange: () => seen.push(conn.status) });
    const cx = {
      spawn: (f: (cx: unknown) => Promise<void>) => void f(cx),
      sleep: (ms: number) => (this.rounds++, sleep(Math.min(ms, 20))), // the waits between two tries are not what is tested
      timer: { every: () => {} },
    };
    conn.start(cx);
    this.chats.push(conn);
    return { conn, seen };
  }

  /** Lets this much time pass for the chat, and then lets it look for its host some times. */
  async pass(ms: number): Promise<void> {
    this.clock.tick(ms);
    const from = this.rounds;
    await until("the chat looked for its host again", () => this.rounds > from + 10);
  }

  async hc([command, ...args]: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
    if (this.noHc) throw new Error(this.noHc);
    if (command === this.failing) return { code: 1, stdout: "", stderr: "no core" };
    if (command === "run") return { code: 0, stdout: JSON.stringify({ address: this.run(args).address }), stderr: "" };
    const { proc, printed, listed, ...fields } = this.terminals.find((x) => x.address === args[0])!;
    return { code: 0, stdout: command === "get" ? JSON.stringify(fields) : printed, stderr: "" };
  }

  private run(args: string[]): Terminal {
    const argv = args.slice(args.indexOf("--") + 1);
    const address = `t${this.terminals.length + 1}`;
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(HC|HERDR)_/.test(name)));
    const proc = spawn(argv[0]!, argv.slice(1), {
      cwd: this.home,
      env: { ...env, HC_TERMINAL_ID: address, HERDR_CHAT_HC: join(ROOT, "tests", "fake-hc", "hc.mjs"), FAKE_HC_DIR: this.home, PI_CODING_AGENT_DIR: join(this.home, "pi") },
    });
    const label = args[args.indexOf("--label") + 1]!.split("=");
    const terminal: Terminal = { address, state: "live", argv, labels: { [label[0]!]: label[1]! }, exit_code: null, signal: null, listed: false, printed: "", proc };
    this.terminals.push(terminal);
    setTimeout(() => (terminal.listed = true), 100).unref(); // the app learns of a new terminal a moment late
    for (const out of [proc.stdout, proc.stderr]) out.on("data", (d) => (terminal.printed += d));
    proc.on("close", (code, signal) => {
      // The core starts a shell in the terminal of a program that was killed.
      if (signal) Object.assign(terminal, { argv: ["/bin/bash"], printed: "$ " });
      else Object.assign(terminal, { state: "finished", exit_code: code });
    });
    return terminal;
  }
}

const becomes = (conn: Connection, status: string) => until(`the chat is ${status}`, () => conn.status === status);

test("a host that can't start: the chat says why, and starts no other host until Retry", async (t) => {
  const app = new App(t);
  app.env({ NODE_OPTIONS: "--no-experimental-strip-types" }); // a Node that doesn't run TypeScript, like Node 20
  const { conn } = app.open();
  await becomes(conn, "failed");
  assert.match(conn.error, /^The chat's host failed to start \(code 1\): TypeError \[ERR_UNKNOWN_FILE_EXTENSION\]: Unknown file extension "\.ts" for \S+main\.ts\nNode\.js v\S+$/);
  await app.pass(600_000);
  assert.equal(conn.status, "failed");
  assert.equal(app.terminals.length, 1);
  app.env({});
  conn.restart();
  await becomes(conn, "connected");
  assert.equal(app.terminals.length, 2);
});

test("a host that ends without a word, or is killed, while it starts: the chat says that it failed", async (t) => {
  const app = new App(t, '[ "$3" != c-hangs ] || exec sleep 600; exit 4');
  const { conn } = app.open("c-ends");
  await becomes(conn, "failed");
  assert.equal(conn.error, "The chat's host failed to start (code 4)");
  const { conn: killed } = app.open("c-hangs");
  await until("its host runs", () => app.terminals.length === 2);
  app.terminals[1]!.proc.kill("SIGKILL");
  await becomes(killed, "failed");
  assert.equal(killed.error, "The chat's host failed to start");
});

test("a host that doesn't register: the chat says so after 60 s, and connects if it does later", async (t) => {
  const app = new App(t, `until [ -e go ]; do sleep 0.05; done; exec "${HOST}" "$@"`);
  const { conn } = app.open();
  await until("its host runs", () => app.terminals.length === 1);
  await app.pass(59_000);
  assert.equal(conn.status, "starting");
  await app.pass(2000);
  assert.equal(conn.status, "failed");
  assert.equal(conn.error, "The chat's host didn't start in 60 s");
  assert.equal(app.terminals.length, 1);
  writeFileSync(join(app.home, "go"), "");
  await becomes(conn, "connected");
  app.terminals[0]!.proc.kill("SIGTERM");
  await becomes(conn, "stopped");
});

test("another window's host ends before it answers: the chat shows again why its own host failed", async (t) => {
  const app = new App(t, "echo the reason; exit 1");
  const { conn, seen } = app.open();
  await becomes(conn, "failed");
  const other = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  other.on("connection", (ws) => ws.close());
  await once(other, "listening");
  const { port } = other.address() as AddressInfo;
  mkdirSync(join(app.stateDir, "chats"), { recursive: true });
  writeFileSync(join(app.stateDir, "chats", "c-test.json"), JSON.stringify({ chat: "c-test", port, wsPort: port, pid: process.pid, terminal: "t9", token: "" }));
  await becomes(conn, "reconnecting");
  other.close(); // the registry still names it
  await becomes(conn, "failed");
  assert.equal(conn.error, "The chat's host failed to start (code 1): the reason");
  assert.deepEqual(seen, ["starting", "failed", "reconnecting", "failed"]);
  assert.equal(app.terminals.length, 1);
});

test("two windows open a chat at once: both connect to its one host, and neither shows an error", async (t) => {
  const app = new App(t);
  const windows = [app.open(), app.open()];
  for (const { conn } of windows) await becomes(conn, "connected");
  await until("the second host is refused", () => app.terminals.some((x) => x.exit_code === 3));
  assert.deepEqual(windows.map((w) => w.seen), [["starting", "connected"], ["starting", "connected"]]);
  assert.equal(app.terminals.length, 2);
});

test("another host has the chat but doesn't register: the chat waits 8 s for it, then says who has the chat", async (t) => {
  const app = new App(t);
  const other = claimChat(app.stateDir, "c-test", "t9");
  assert.ok(other.ok);
  const { conn } = app.open();
  await until("the chat's own host is refused", () => app.terminals[0]?.exit_code === 3);
  await app.pass(7000);
  assert.equal(conn.status, "starting");
  await app.pass(1000);
  assert.equal(conn.status, "failed");
  assert.equal(conn.error, `The chat's host failed to start (code 3): herdr-chat-host: chat c-test already has a host (pid ${process.pid}, terminal t9): not starting a second one`);
  assert.equal(app.terminals.length, 1);
  other.release();
  conn.restart();
  await becomes(conn, "connected");
});

test("a host that ends just after the chat connected: the chat says that it stopped, and starts no other until Restart", async (t) => {
  const app = new App(t);
  const { conn, seen } = app.open();
  await becomes(conn, "connected");
  app.terminals[0]!.proc.kill("SIGKILL"); // the registry still names it
  await becomes(conn, "stopped");
  assert.deepEqual(seen, ["starting", "connected", "reconnecting", "stopped"]);
  assert.equal(app.terminals.length, 1);
  conn.restart();
  await becomes(conn, "connected");
});

test("hc doesn't run: the chat says so, and starts its host on Retry", async (t) => {
  const app = new App(t);
  app.noHc = "hc run: timed out after 30 s";
  const { conn } = app.open();
  await becomes(conn, "failed");
  assert.equal(conn.error, "couldn't start the host: hc run: timed out after 30 s");
  app.noHc = null;
  conn.restart();
  await becomes(conn, "connected");
  assert.equal(app.terminals.length, 1);
});

test("hc fails just after the host ended: the chat shows hc's error, asks again, and still says why the host ended", async (t) => {
  const app = new App(t, "echo the reason; exit 1");
  app.failing = "get";
  const { conn } = app.open();
  await until("its host ended", () => app.terminals[0]?.state === "finished");
  for (const command of ["get", "read"]) {
    app.failing = command;
    await app.pass(0);
    assert.deepEqual([conn.status, conn.error], ["connecting", "no core"]);
  }
  app.failing = null;
  await becomes(conn, "failed");
  assert.equal(conn.error, "The chat's host failed to start (code 1): the reason");
});

test("the error has what the host said, without the stack and the fields that Node prints around it", async (t) => {
  const node = (line: string, error: string, fields = "") => `node:internal/modules/esm/get_format:189
  ${line}
        ^

${error}
    at Object.getFileProtocolModuleFormat [as file:] (node:internal/modules/esm/get_format:189:9)
    at async ModuleJob._link (node:internal/modules/esm/module_job:110:19)${fields}

Node.js v20.19.0
`;
  const said: Record<string, [printed: string, shown: string]> = {
    "Node 20": [
      node("throw new ERR_UNKNOWN_FILE_EXTENSION(ext, filepath);", 'TypeError [ERR_UNKNOWN_FILE_EXTENSION]: Unknown file extension ".ts" for /pi-chat/host/main.ts', " {\n  code: 'ERR_UNKNOWN_FILE_EXTENSION'\n}"),
      'TypeError [ERR_UNKNOWN_FILE_EXTENSION]: Unknown file extension ".ts" for /pi-chat/host/main.ts\nNode.js v20.19.0',
    ],
    "an error of several lines": [
      node("throw err;", "Error: Cannot find module './buffer-util'\nRequire stack:\n- /pi-chat/node_modules/ws/lib/receiver.js\n- /pi-chat/node_modules/ws/lib/websocket.js", " {\n  code: 'MODULE_NOT_FOUND',\n  requireStack: [\n    '/pi-chat/node_modules/ws/lib/receiver.js'\n  ]\n}"),
      "Error: Cannot find module './buffer-util'\nRequire stack:\n- /pi-chat/node_modules/ws/lib/receiver.js\n- /pi-chat/node_modules/ws/lib/websocket.js\nNode.js v20.19.0",
    ],
    "the host's own error, after a warning of Node's": [
      "(node:4121) ExperimentalWarning: Type Stripping is an experimental feature and might change at any time\n(Use `node --trace-warnings ...` to show where the warning was created)\nherdr-chat-host: EACCES: permission denied, mkdir '/pi-chat/logs'\n",
      "herdr-chat-host: EACCES: permission denied, mkdir '/pi-chat/logs'",
    ],
    "no Node": ["/pi-chat/bin/herdr-chat-host: 12: exec: /nope/node: not found\n", "/pi-chat/bin/herdr-chat-host: 12: exec: /nope/node: not found"],
    "many lines": ["1\n2\n3\n4\n5\n6\n7\n8\n", "3\n4\n5\n6\n7\n8"],
  };
  const app = new App(t, 'cat "$3"; exit 1'); // (its third argument is the chat)
  for (const [i, [what, [printed, shown]]] of Object.entries(said).entries()) {
    writeFileSync(join(app.home, `c-${i}`), printed);
    const { conn } = app.open(`c-${i}`);
    await becomes(conn, "failed");
    assert.equal(conn.error, `The chat's host failed to start (code 1): ${shown}`, what);
  }
});

test("an error that ends a host's start is in the chat's log, with its stack", async () => {
  const h = new Host({ name: "start-error" });
  mkdirSync(h.stateDir);
  writeFileSync(join(h.stateDir, "chats"), ""); // the host needs a folder here
  h.spawn();
  assert.equal(await h.exited, 2);
  await h.waitTranscript(/^herdr-chat-host: ENOTDIR: .*chats/m);
  assert.match(readFileSync(join(h.stateDir, "logs", "c-test.log"), "utf8"), /^\S+ failed to start: Error: ENOTDIR: .*\n +at .*\n[^]* claimChat /);
});
