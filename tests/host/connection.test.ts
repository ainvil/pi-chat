// How a chat starts its host, and what it shows if that fails (herdr-app/mods/chat/connection.js). The host is the real
// one, with the fake pi, unless a test gives a shell script to run in its place. The Herdr app and herdr-core are
// stand-ins, and so is the clock that the chat reads.
import { test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { on, once } from "node:events";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import type { AddressInfo } from "node:net";
import { constants } from "node:os";
import { join } from "node:path";
import WebSocket, { WebSocketServer } from "ws";
import { claimChat } from "../../host/claim.ts";
import { FAKE_PI, Host, ROOT, sleep, tempDir } from "./harness.ts";

const HOST = join(ROOT, "bin", "herdr-chat-host");
const ROWS = 10; // of a terminal's screen: fewer than the lines that Node prints if it can't load the host

let current: App; // the running test's

/** The app's WebSocket, as far as transport.js uses it. */
async function connect(url: string) {
  const ws = new WebSocket(url);
  current.sockets.push(ws);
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

// What the chat's modules take from the app. The ones that draw are not called here. The server "box" is a folder
// of this computer: its home folder, where a relative path starts. The SSH forward to it is a stand-in too
// (forward.test.ts tests the real one): it passes the host's own port on.
Object.assign(globalThis, {
  standIns: {
    appHome: () => current.home,
    home: () => current.home,
    hc: (args: string[]) => current.hc(args),
    readTextFile: async (path: string, { on = null }: { on?: string | null } = {}) => {
      if (on !== null) assert.equal(on, "box");
      if (on && current.line.state !== "connected") throw new Error("box is unavailable");
      try {
        return readFileSync(on ? join(current.serverHome, path) : path, "utf8");
      } catch {
        return null;
      }
    },
    terminals: () => current.terminals.filter((x) => x.listed && x.state === "live" && !(current.serverHidden && x.address.startsWith("box/"))),
    withForward: async (server: string, port: number, connect: (port: number) => Promise<unknown>) => {
      if (current.line.state !== "connected" || current.forwardFails) throw new Error("ssh: connect to host box port 22: Connection refused");
      current.forwards.push({ server, port });
      return connect(port);
    },
    WebSocket: { connect },
  },
});
registerHooks({
  resolve: (specifier, context, next) =>
    ["herdr", "websocket", "gpui-kit", "gpui-base", "./forward.js"].includes(specifier)
      ? { url: "data:text/javascript,export const { appHome, home, hc, readTextFile, settings, terminals, withForward, WebSocket, div, image, svg, h_flex } = globalThis.standIns;", shortCircuit: true }
      : next(specifier, context),
});
const { Connection } = await import("../../herdr-app/mods/chat/connection.js");
// The hosts of these tests run from this checkout, and the view is the one of their release.
(await import("../../herdr-app/mods/chat/util.js")).setOwn({ release: "checkout", load: 1 });
type Connection = InstanceType<typeof Connection>;

type Terminal = {
  address: string;
  state: "live" | "finished";
  argv: string[];
  labels: Record<string, string>;
  exit_code: number | null;
  signal: number | null;
  reason: string | null;
  listed: boolean;
  printed: string;
  killing: boolean;
  proc: ChildProcess;
};

/** The Herdr app and herdr-core. A test can give a shell script to run in place of the host. */
class App {
  home = realpathSync(tempDir("pich-start-"));
  stateDir = join(this.home, "data", "pi-chat");
  /** The home folder of the server "box", and the host's default state folder there. */
  serverHome = join(this.home, "box");
  serverState = join(this.serverHome, ".local", "state", "pi-chat");
  /** Each forward that a chat opened to a host on the server. */
  forwards: { server: string; port: number }[] = [];
  /** The arguments of each `hc run`. */
  runs: string[][] = [];
  terminals: Terminal[] = [];
  /** Herdr's connection to the server "box", as `hc machine ls` shows it. */
  line: { state: string; why?: string } = { state: "connected" };
  /** Whether the app leaves the server's terminals out of its list, as while it can't reach the server. */
  serverHidden = false;
  /** Whether the SSH forward to the server fails, although Herdr reaches the server. */
  forwardFails = false;
  /** The chats' connections to their hosts. */
  sockets: WebSocket[] = [];
  /** The commands of hc that fail: each with what hc prints, or with the app's error if hc itself doesn't run. */
  failing: Record<string, string | Error> = {};
  /** After a signal from outside ended a program, the core waits this long before it starts a shell in its terminal. */
  shellAfter = 2000;
  private t: TestContext;
  private chats: Connection[] = [];
  private rounds = 0;

  constructor(t: TestContext, host?: string) {
    current = this;
    this.t = t;
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    for (const dir of ["mods/pi-chat", "data/pi-chat", "box/.local/state/pi-chat"]) mkdirSync(join(this.home, dir), { recursive: true });
    if (host !== undefined) writeFileSync(join(this.home, "herdr-chat-host"), `#!/bin/sh\n${host}\n`, { mode: 0o755 });
    const config = JSON.stringify({ host: host === undefined ? HOST : join(this.home, "herdr-chat-host"), node: process.execPath, pi: FAKE_PI });
    // The server has its own install: config.json is in the host's state folder there.
    for (const path of ["mods/pi-chat/config.json", "box/.local/state/pi-chat/config.json"]) writeFileSync(join(this.home, path), config);
    t.after(() => {
      for (const conn of this.chats) conn.close();
      for (const { proc } of this.terminals) proc.kill("SIGKILL");
    });
  }

  /** The person's settings: variables for the host. */
  env(env: Record<string, string>): void {
    writeFileSync(join(this.stateDir, "settings.json"), JSON.stringify({ env }));
  }

  /** The registry's entry for a host that listens on this port. */
  register(chat: string, terminal: string, port: number): void {
    mkdirSync(join(this.stateDir, "chats"), { recursive: true });
    writeFileSync(join(this.stateDir, "chats", `${chat}.json`), JSON.stringify({ chat, port, wsPort: port, pid: process.pid, terminal, token: "", release: "checkout" }));
  }

  /** Opens the chat in a window, in a space of `machine` (null: this computer), and records the statuses that it goes through. */
  open(chat = "c-test", machine: string | null = null): { conn: Connection; seen: string[] } {
    const seen: string[] = [];
    const place = () => ({ space: "s", tab: "t", machine });
    const cwd = machine ? this.serverHome : this.home;
    const conn: Connection = new Connection({ chat, cwd, place, onRecord: () => {}, onChange: () => seen.push(conn.status) });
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
    if (command === "machine") return { code: 0, stdout: JSON.stringify({ machines: [{ name: "box", ...this.line }] }), stderr: "" };
    if (command === "run") {
      this.runs.push(args);
      return { code: 0, stdout: JSON.stringify({ address: this.run(args).address }), stderr: "" };
    }
    const found = this.terminals.find((x) => x.address === args[0]);
    if (!found) return { code: 3, stdout: JSON.stringify({ error: { kind: "not_found", message: `no terminal "${args[0]}"` } }), stderr: "" };
    const { proc, printed, listed, killing, ...fields } = found;
    if (command === "get") return { code: 0, stdout: JSON.stringify(fields), stderr: "" };
    const above = args[1] === "--lines" ? Number(args[2]) : 0; // the lines above the screen
    return { code: 0, stdout: printed.trimEnd().split("\n").slice(-ROWS - above).join("\n"), stderr: "" };
  }

  /** Herdr loses the server: it can't read files there, doesn't list its terminals, and the chats' connections break. */
  lose(state = "unreachable", why = "connection refused"): void {
    this.line = { state, why };
    this.serverHidden = true;
    for (const ws of this.sockets) ws.terminate();
  }

  /** Herdr reaches the server again. With `listed`, the app lists the server's terminals again too. */
  regain({ listed = true } = {}): void {
    this.line = { state: "connected" };
    this.serverHidden = !listed;
  }

  /** Does what `hc kill` does: it hangs up, and the program may then end as it likes. */
  kill(terminal: Terminal): void {
    terminal.killing = true;
    terminal.proc.kill("SIGHUP");
  }

  // With --on box, the program runs on the server: in its home folder, and with its HOME. The server's core names
  // the terminal without the prefix (HC_TERMINAL_ID), and hc and the app name it with the prefix.
  private run(args: string[]): Terminal {
    const argv = args.slice(args.indexOf("--") + 1);
    const on = args.includes("--on") ? args[args.indexOf("--on") + 1]! : null;
    const id = `t${this.terminals.length + 1}`;
    const address = on ? `${on}/${id}` : id;
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(HC|HERDR)_/.test(name)));
    const proc = spawn(argv[0]!, argv.slice(1), {
      cwd: on ? this.serverHome : this.home,
      env: { ...env, ...(on ? { HOME: this.serverHome } : {}), HC_TERMINAL_ID: id, HERDR_CHAT_HC: join(ROOT, "tests", "fake-hc", "hc.mjs"), FAKE_HC_DIR: this.home, PI_CODING_AGENT_DIR: join(this.home, "pi") },
    });
    const label = args[args.indexOf("--label") + 1]!.split("=");
    const terminal: Terminal = { address, state: "live", argv, labels: { [label[0]!]: label[1]! }, exit_code: null, signal: null, reason: null, listed: false, printed: "", killing: false, proc };
    this.terminals.push(terminal);
    setTimeout(() => (terminal.listed = true), 100).unref(); // the app learns of a new terminal a moment late
    for (const out of [proc.stdout, proc.stderr]) out.on("data", (d) => (terminal.printed += d));
    proc.on("close", (code, name) => {
      const signal = name && constants.signals[name];
      if (!signal || terminal.killing) {
        Object.assign(terminal, { state: "finished", exit_code: code, signal, reason: terminal.killing ? "killed" : "exited" });
        return;
      }
      Object.assign(terminal, { signal, reason: "signaled" });
      const shell = () => Object.assign(terminal, { argv: ["/bin/bash"], printed: "$ ", signal: null, reason: null });
      if (this.shellAfter) setTimeout(shell, this.shellAfter).unref();
      else shell();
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
  assert.match(conn.error, /^The chat's host failed to start \(code 1\):\n[^]*Unknown file extension "\.ts" for .*host\/main\.ts\n/);
  await app.pass(600_000);
  assert.equal(conn.status, "failed");
  assert.equal(app.terminals.length, 1);
  app.env({});
  conn.restart();
  await becomes(conn, "connected");
  assert.equal(app.terminals.length, 2);
});

test("a host that crashes or is killed while it starts: the chat says so, with the lines that herdr-core still has", async (t) => {
  // The host of the chat c-clean ends with exit code 0 if hc kills it, as the real host does.
  const app = new App(t, '[ "$3" != c-clean ] || trap "exit 0" HUP; echo ready; while :; do sleep 0.1; done');
  const ends: [chat: string, end: (host: Terminal) => void, shown: string][] = [
    ["c-signal", (host) => host.proc.kill("SIGKILL"), "signal 9):\nready"],
    ["c-registered", (host) => { app.register("c-registered", host.address, 1); host.proc.kill("SIGKILL"); }, "signal 9):\nready"],
    ["c-hc", (host) => app.kill(host), "killed):\nready"],
    ["c-clean", (host) => app.kill(host), "killed):\nready"],
    ["c-late", (host) => { app.shellAfter = 0; host.proc.kill("SIGKILL"); }, "crashed or killed)"], // the chat looks too late
  ];
  for (const [i, [chat, end, shown]] of ends.entries()) {
    const { conn } = app.open(chat);
    await app.until(() => assert.equal(app.terminals[i]?.printed, "ready\n"));
    end(app.terminals[i]!);
    await becomes(conn, "failed");
    assert.equal(conn.error, `The chat's host failed to start (${shown}`, chat);
  }
  assert.equal(app.terminals[3]!.exit_code, 0);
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
  app.register("c-test", "t9", (other.address() as AddressInfo).port);
  await becomes(conn, "reconnecting");
  other.close(); // the registry still names it
  await becomes(conn, "failed");
  assert.equal(conn.error, "The chat's host failed to start (code 1):\nthe reason");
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
  assert.equal(conn.error, `Another host has this chat but doesn't answer. End that host, then click Retry.\nherdr-chat-host: chat c-test already has a host (pid ${process.pid}, terminal t9): not starting a second one`);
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
    ['{"error":{"hint":"retry; if it keeps failing, run hc server restart","kind":"unavailable","message":"no holder"}}',
      "couldn't start the host: no holder (retry; if it keeps failing, run hc server restart)"],
    ['{"error":{"hint":"check the program name and cwd","kind":"spawn_failed","message":"cannot start \\"/usr/bin/env\\": No such file or directory (os error 2)"}}',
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
  assert.equal(conn.error, "The chat's host failed to start (code 1):\nthe reason");
  app.failing = { get: failure };
  conn.restart();
  await app.until(() => assert.equal(app.terminals[1]?.state, "finished"));
  await app.pass(61_000);
  assert.deepEqual([conn.status, conn.error], ["failed", "The chat can't find out what happened to its host: no core"]);
});

test("the error has the last 25 lines that the host printed", async (t) => {
  const lines = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`);
  const printed: [text: string, shown: string][] = [
    [lines.join("\n"), `:\n${lines.slice(5).join("\n")}`],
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

test("a chat on a server: its host starts there, and the chat reads the host's files there and connects through the forward", async (t) => {
  const app = new App(t);
  writeFileSync(join(app.serverState, "settings.json"), JSON.stringify({ env: { CHAT_ON: "box" } }));
  const { conn } = app.open("c-box", "box");
  await becomes(conn, "connected");
  const [args] = app.runs;
  assert.deepEqual(args!.slice(0, 2), ["--on", "box"]);
  // The host uses its default state folder on the server, and doesn't get this computer's app home.
  assert.ok(!args!.includes("--state-dir") && !args!.includes("--app-home"), args!.join(" "));
  assert.ok(args!.includes("CHAT_ON=box"), "the server's settings.json gives the host's variables");
  const entry = JSON.parse(readFileSync(join(app.serverState, "chats", "c-box.json"), "utf8"));
  assert.equal(entry.terminal, "t1"); // as the server names it
  assert.equal(conn.hostTerminal()?.address, "box/t1");
  assert.deepEqual(app.forwards, [{ server: "box", port: entry.wsPort }]);
  assert.ok(!existsSync(join(app.stateDir, "chats", "c-box.json")), "no registry on this computer");
});

test("a chat on a server whose install has no host: the chat says so", async (t) => {
  const app = new App(t);
  writeFileSync(join(app.serverState, "config.json"), "{}");
  const { conn } = app.open("c-box", "box");
  await becomes(conn, "failed");
  assert.equal(conn.error, '.local/state/pi-chat/config.json on box has no "host". Install the host there.');
  assert.equal(app.terminals.length, 0);
});

test("a server that Herdr can't reach while pi works: the chat says so, starts no host, and connects to the same host again", async (t) => {
  const app = new App(t);
  const { conn, seen } = app.open("c-box", "box");
  await becomes(conn, "connected");
  app.lose();
  await becomes(conn, "unreachable");
  assert.equal(conn.error, "Herdr can't reach box (connection refused).");
  await app.pass(600_000);
  assert.equal(conn.status, "unreachable");
  app.lose("needs_login");
  await app.until(() => assert.equal(conn.error, "Herdr can't reach box: it needs a login. Run hc machine login box."));
  app.regain();
  await becomes(conn, "connected");
  assert.equal(app.runs.length, 1, "the server runs one host for this chat");
  // (The second "unreachable" is the new reason.)
  assert.deepEqual(seen, ["starting", "connected", "reconnecting", "unreachable", "unreachable", "connected"]);
});

test("the app starts while Herdr can't reach the chat's server: the chat starts no host, and connects once the server is back", async (t) => {
  const app = new App(t);
  const first = app.open("c-box", "box");
  await becomes(first.conn, "connected");
  first.conn.close(); // the app quits; the host keeps running
  app.lose("connecting");
  const { conn } = app.open("c-box", "box");
  await becomes(conn, "unreachable");
  assert.equal(conn.error, "Herdr is connecting to box.");
  await app.pass(600_000);
  assert.equal(app.runs.length, 1);
  app.regain();
  await becomes(conn, "connected");
  assert.equal(app.runs.length, 1);
});

test("the app lists a server's terminals a moment late: the chat doesn't take the host for gone", async (t) => {
  const app = new App(t);
  const first = app.open("c-box", "box");
  await becomes(first.conn, "connected");
  first.conn.close();
  app.lose();
  app.forwardFails = true;
  const { conn, seen } = app.open("c-box", "box");
  await becomes(conn, "unreachable");
  app.regain({ listed: false }); // hc lists the host, the app doesn't yet
  await app.pass(600_000);
  assert.equal(conn.status, "starting");
  assert.equal(app.runs.length, 1);
  app.forwardFails = false;
  app.serverHidden = false;
  await becomes(conn, "connected");
  assert.equal(app.runs.length, 1);
  assert.ok(!seen.includes("stopped"), seen.join(" "));
});

test("a chat's host on a server that ended: the chat says that it stopped, and starts another on Restart", async (t) => {
  const app = new App(t);
  app.shellAfter = 0; // as after the server restarted: herdr-core has a shell in the host's terminal
  const { conn } = app.open("c-box", "box");
  await becomes(conn, "connected");
  app.terminals[0]!.proc.kill("SIGKILL");
  await becomes(conn, "stopped");
  assert.equal(app.runs.length, 1);
  conn.restart();
  await becomes(conn, "connected");
  assert.equal(app.runs.length, 2);
});
