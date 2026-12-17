// How a chat starts its host, and what it shows if that fails (herdr-app/mods/chat/connection.js). The host is the real
// one, with the fake pi, unless a test gives a shell script to run in its place. The Herdr app and herdr-core are
// stand-ins, and so is the clock that the chat reads.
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

/** The Herdr app and herdr-core. A test can give a shell script to run in place of the host. */
class App {
  home = realpathSync(mkdtempSync(join(tmpdir(), "pich-start-")));
  stateDir = join(this.home, "data", "pi-chat");
  terminals: Terminal[] = [];
  /** The commands of hc that fail: each with what hc prints, or with the app's error if hc itself doesn't run. */
  failing: Record<string, string | Error> = {};
  private t: TestContext;
  private chats: Connection[] = [];
  private rounds = 0;

  constructor(t: TestContext, host?: string) {
    current = this;
    this.t = t;
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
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

  /** Waits until the check doesn't throw any more. */
  until(check: () => void): Promise<void> {
    return this.t.waitFor(check, { interval: 10, timeout: 30_000 });
  }

  /** Lets this much time pass for the chat, and then lets the chat look for its host a few times. */
  async pass(ms: number): Promise<void> {
    this.t.mock.timers.tick(ms);
    const from = this.rounds;
    await this.until(() => assert.ok(this.rounds > from + 10));
  }

  async hc([command, ...args]: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
    const failure = this.failing[command!];
    if (failure instanceof Error) throw failure;
    if (failure !== undefined) return { code: 1, stdout: "", stderr: failure };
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
      // If a signal from outside ends the program, the core starts a shell in its terminal. After `hc kill`, for which
      // SIGHUP stands here, the terminal is finished.
      if (signal && signal !== "SIGHUP") Object.assign(terminal, { argv: ["/bin/bash"], printed: "$ " });
      else Object.assign(terminal, { state: "finished", exit_code: code, signal: signal && 1 });
    });
    return terminal;
  }
}

const becomes = (conn: Connection, status: string) => current.until(() => assert.equal(conn.status, status));

test("a host that can't start: the chat says why, and starts no other host until Retry", async (t) => {
  const app = new App(t);
  app.env({ NODE_OPTIONS: "--no-experimental-strip-types" }); // a Node that doesn't run TypeScript, like Node 20
  const { conn } = app.open();
  await becomes(conn, "failed");
  assert.match(conn.error, /^The chat's host failed to start \(code 1\): .*host\/main\.ts.* \(Node v[\d.]+\)$/);
  await app.pass(600_000);
  assert.equal(conn.status, "failed");
  assert.equal(app.terminals.length, 1);
  app.env({});
  conn.restart();
  await becomes(conn, "connected");
  assert.equal(app.terminals.length, 2);
});

test("a host that is killed while it starts: the chat says so", async (t) => {
  const app = new App(t, "exec sleep 600");
  for (const [i, signal] of (["SIGKILL", "SIGHUP"] as const).entries()) {
    const { conn } = app.open(`c-${i}`);
    await app.until(() => assert.equal(app.terminals.length, i + 1));
    app.terminals[i]!.proc.kill(signal);
    await becomes(conn, "failed");
    assert.equal(conn.error, "The chat's host was killed while it started", signal);
  }
});

test("a host that doesn't register: the chat says so after 60 s, and connects if it does later", async (t) => {
  const app = new App(t, `until [ -e go ]; do sleep 0.05; done; exec "${HOST}" "$@"`);
  const { conn } = app.open();
  await app.until(() => assert.equal(app.terminals.length, 1));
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
  await app.until(() => assert.ok(app.terminals.some((x) => x.exit_code === 3))); // the second host is refused
  assert.deepEqual(windows.map((w) => w.seen), [["starting", "connected"], ["starting", "connected"]]);
  assert.equal(app.terminals.length, 2);
});

test("another host has the chat but doesn't register: the chat waits 8 s for it, then says which host to end", async (t) => {
  const app = new App(t);
  const other = claimChat(app.stateDir, "c-test", "t9");
  assert.ok(other.ok);
  const { conn } = app.open();
  await app.until(() => assert.equal(app.terminals[0]?.exit_code, 3)); // the chat's own host is refused
  await app.pass(7000);
  assert.equal(conn.status, "starting");
  await app.pass(1000);
  assert.equal(conn.status, "failed");
  assert.equal(conn.error, `Another host has this chat but doesn't answer. End that host, then click Retry.\nchat c-test already has a host (pid ${process.pid}, terminal t9): not starting a second one`);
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

test("hc doesn't start the host: the chat says why, and starts its host on Retry", async (t) => {
  const app = new App(t);
  const { conn } = app.open();
  const causes: [failure: string | Error, shown: string][] = [
    [new Error("cannot run hc: No such file or directory (os error 2)"), "couldn't start the host: cannot run hc: No such file or directory (os error 2)"],
    ["error: unexpected argument '--keep' found", "couldn't start the host: error: unexpected argument '--keep' found"],
    ['{"error":{"kind":"spawn_failed","message":"cannot start \\"/usr/bin/env\\": No such file or directory (os error 2)"}}',
      `The chat's folder ${app.home} doesn't exist (a deleted worktree?). Open the chat in a space whose folder exists.`],
  ];
  for (const [failure, shown] of causes) {
    app.failing = { run: failure };
    conn.restart();
    await app.until(() => assert.deepEqual([conn.status, conn.error], ["failed", shown]));
  }
  app.failing = {};
  conn.restart();
  await becomes(conn, "connected");
  assert.equal(app.terminals.length, 1);
});

test("hc fails after the host ended: the chat asks it again, for 60 s at most", async (t) => {
  const app = new App(t, "echo the reason; exit 1");
  const failure = '{"error":{"kind":"unreachable","message":"no core"}}';
  app.failing = { get: failure };
  const { conn } = app.open();
  await app.until(() => assert.equal(app.terminals[0]?.state, "finished"));
  for (const command of ["get", "read"]) {
    app.failing = { [command]: failure };
    await app.pass(0);
    assert.equal(conn.status, "starting");
  }
  app.failing = {};
  await becomes(conn, "failed");
  assert.equal(conn.error, "The chat's host failed to start (code 1): the reason");
  app.failing = { get: failure };
  conn.restart();
  await app.until(() => assert.equal(app.terminals[1]?.state, "finished"));
  await app.pass(61_000);
  assert.deepEqual([conn.status, conn.error], ["failed", "The chat can't find out what happened to its host: no core"]);
});

test("the error is what the host said about it, or else the last lines that it printed", async (t) => {
  const printed: [text: string, shown: string][] = [
    ["(node:4121) ExperimentalWarning: Type Stripping is an experimental feature\nError: no\n    at main.ts:1:1\n\nherdr-chat-host: Cannot find module 'x'\nRequire stack:\n- y.js", ": Cannot find module 'x'\nRequire stack:\n- y.js"],
    ["/pi-chat/bin/herdr-chat-host: 12: exec: /nope/node: not found\n", ": /pi-chat/bin/herdr-chat-host: 12: exec: /nope/node: not found"],
    ["1\n2\n3\n4\n5\n6\n7\n8\n", ": 3\n4\n5\n6\n7\n8"],
    ["", ""],
  ];
  const app = new App(t, 'cat "$3"; exit 4'); // (its third argument is the chat)
  for (const [i, [text, shown]] of printed.entries()) {
    writeFileSync(join(app.home, `c-${i}`), text);
    const { conn } = app.open(`c-${i}`);
    await becomes(conn, "failed");
    assert.equal(conn.error, `The chat's host failed to start (code 4)${shown}`);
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
