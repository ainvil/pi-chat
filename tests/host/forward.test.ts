// The SSH forward to a chat's host on a server (herdr-app/mods/chat/forward.js), with the real ssh. The server is this
// computer: for each connection, ssh starts an sshd of its own and talks to it over a pipe (ProxyCommand).
import { after, before, test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import WebSocket, { WebSocketServer } from "ws";
import { sleep, tempDir } from "./harness.ts";

const SSHD = "/usr/sbin/sshd";
const dir = tempDir("pich-forward-");
const at = (name: string) => join(dir, name);
// Longer than the path of a socket may be (104 bytes on macOS, 108 on Linux).
const stateDir = at(`${"a long path ".repeat(9)}/data/pi-chat`);

const machines = [
  { name: "box", target: "box", id: "b".repeat(32) },
  { name: "locked", target: "locked", id: "c".repeat(32) },
  { name: "proxied", target: "proxied", id: "a".repeat(32) },
  { name: "busy", target: "busy", id: "d".repeat(32) },
  { name: "closed", target: "closed", id: "9".repeat(32) },
  { name: "wrapped", target: "ssh -i key user@host", via: true, id: "e".repeat(32) },
  { name: "member", target: "net:abc", network: true, id: "f".repeat(32) },
];

type Ran = { code: number; stdout: string; stderr: string };

let persist = 600; // seconds that an unused ssh stays open
let answerTimeout: number | undefined; // ms that a host has to answer, if not the time that forward.js gives it
const hooks = {
  beforeCheck() {}, // for a test that does something just before a chat checks that its host answers
  closeChat: () => false, // whether the person closes the chat that now logs in: Herdr then never goes on with its work
};
let listed: Ran = { code: 0, stdout: JSON.stringify({ machines }), stderr: "" };

/**
 * Runs a program as the Herdr app's `exec()` does. At its time limit, it stops the program and fails. Once the
 * program has ended, it waits for the end of the output without a limit, so a program that kept the output open in
 * the background would block it. An `ssh` gets this test's config in place of ~/.ssh/config.
 */
function exec(command: string, args: string[], { cwd = dir, timeout = 30_000 } = {}): Promise<Ran> {
  // forward.js runs ssh through `sh -c 'exec "${PI_CHAT_SSH:-ssh}" "$@"' ssh <args>`.
  if (command === "/bin/sh" && args[2] === "ssh") [command, args] = ["ssh", args.slice(3)];
  if (args.includes("-N") && hooks.closeChat()) return new Promise(() => {});
  if (args.includes("-W")) {
    hooks.beforeCheck();
    timeout = answerTimeout ?? timeout;
  }
  if (command === "ssh") args = ["-F", at("ssh_config"), ...args.map((a) => a.replace(/^ControlPersist=600$/, `ControlPersist=${persist}`))];
  return new Promise((resolve, reject) => {
    const ran: Ran = { code: -1, stdout: "", stderr: "" };
    const child = spawn(command, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", (text) => (ran.stdout += text));
    child.stderr.on("data", (text) => (ran.stderr += text));
    const limit = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`${command} took longer than ${timeout / 1000} s and was stopped`));
    }, timeout);
    child.once("error", reject); // it didn't start
    child.once("exit", () => clearTimeout(limit));
    child.once("close", (code) => resolve({ ...ran, code: code ?? -1 }));
  });
}

const hc = async (args: string[]): Promise<Ran> => {
  assert.deepEqual(args, ["machine", "ls", "--json"]);
  return listed;
};

/** As Herdr's readTextFile(): the text, or null if there is no such file. */
const readTextFile = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : null);

// What the mod takes from the app, and from util.js, which itself needs much more of the app.
Object.assign(globalThis, { standIns: { exec, hc, readTextFile: async (path: string) => readTextFile(path), stateDir: () => stateDir } });
registerHooks({
  resolve: (specifier, context, next) =>
    specifier === "herdr" || specifier === "./util.js"
      ? { url: "data:text/javascript,export const { exec, hc, readTextFile, stateDir } = globalThis.standIns;", shortCircuit: true }
      : next(specifier, context),
});
const forward = await import("../../herdr-app/mods/chat/forward.js");

/** What a chat does to reach its host. Its waits take as long as in the app, unless `wait` says otherwise. */
const withForward = (name: string, port: number | null, connect: (port: number) => unknown, wait = sleep) =>
  forward.withForward(name, port, connect, { sleep: wait });

/** The socket of the background ssh that holds the connection to a server. */
const socket = (name: string) => `ssh-${machines.find((m) => m.name === name)!.id}`;

function askSsh(name: string, command: "check" | "exit"): Promise<Ran> {
  return exec("ssh", ["-S", socket(name), "-O", command, name], { cwd: stateDir });
}

/** The process id of that background ssh, or null if there is no connection. */
async function sshPid(name: string): Promise<number | null> {
  return Number(/pid=(\d+)/.exec((await askSsh(name, "check")).stderr)?.[1] ?? 0) || null;
}

const logins = () => readFileSync(at("sshd.log"), "utf8").split("Accepted publickey").length - 1;

/** In place of a chat's host: a WebSocket server that puts its name before each message and sends it back. */
async function startFakeHost(t: TestContext, name: string): Promise<number> {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  server.on("connection", (ws) => ws.on("message", (text) => ws.send(`${name}: ${text}`)));
  await new Promise((r) => server.once("listening", r));
  t.after(() => {
    for (const ws of server.clients) ws.terminate();
    server.close();
  });
  return (server.address() as AddressInfo).port;
}

function connect(port: number, address = "127.0.0.1"): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://${address.includes(":") ? `[${address}]` : address}:${port}/`);
    ws.once("open", () => resolve(ws));
    ws.once("error", reject);
  });
}

/** A chat tries to connect to a host that hangs, and gets an error after half a second. */
async function tryHungHost(t: TestContext): Promise<void> {
  const port = await hold(t, 0);
  answerTimeout = 500;
  try {
    await assert.rejects(withForward("box", port, () => assert.fail("connected")),
      /^Error: The chat can't reach its host on box: ssh took longer than 0\.5 s/);
  } finally {
    answerTimeout = undefined;
  }
}

function say(ws: WebSocket, text: string): Promise<string> {
  return new Promise((resolve, reject) => {
    ws.once("message", (reply) => resolve(String(reply)));
    ws.once("close", () => reject(new Error("closed before the reply")));
    ws.send(text);
  });
}

/**
 * Listens on a port of 127.0.0.1 until the test ends. Accepts connections, but never answers or closes one, like a host
 * that hangs. Null if the port is taken.
 */
async function hold(t: TestContext, port: number): Promise<number | null> {
  const server = createServer({ allowHalfOpen: true }, (socket) => t.after(() => socket.destroy()));
  const held = await new Promise<boolean>((r) => server.once("error", () => r(false)).listen(port, "127.0.0.1", () => r(true)));
  if (!held) return null;
  t.after(() => server.close());
  return (server.address() as AddressInfo).port;
}

// The options in `sshd` change the server's sshd_config for this server only.
const sshConfig = (name: string, key: string, more: string[] = [], sshd: string[] = []) => [
  `Host ${name}`,
  `ProxyCommand ${[SSHD, "-i", "-f", `"${at("sshd_config")}"`, "-E", `"${at("sshd.log")}"`, ...sshd.flatMap((o) => ["-o", o])].join(" ")}`,
  `IdentityFile "${at(key)}"`, "IdentitiesOnly yes",
  `UserKnownHostsFile "${at("known_hosts")}"`,
  ...more, "",
].join("\n");

// Without an sshd, the tests are skipped, but in CI they fail.
const options = { timeout: 60_000, skip: existsSync(SSHD) || process.env.CI ? false : `${SSHD} isn't installed here` };

if (!options.skip) before(() => {
  for (const key of ["server_key", "user_key", "other_key"]) execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", at(key)]);
  writeFileSync(at("sshd.log"), "");
  writeFileSync(at("sshd_config"), [
    `HostKey "${at("server_key")}"`, `AuthorizedKeysFile "${at("user_key.pub")}"`, "StrictModes no", // the folder is in /tmp
    "UsePAM no", "ForceCommand exit 1", // so an ssh that starts a shell on the server fails
  ].join("\n"));
  writeFileSync(at("known_hosts"), `* ${readFileSync(at("server_key.pub"), "utf8")}`);
  writeFileSync(at("ssh_config"), sshConfig("box", "user_key"));
});

after(async () => {
  if (existsSync(stateDir)) await Promise.all(machines.map((m) => askSsh(m.name, "exit")));
});

test("two chats on a server reach their hosts over one SSH connection", options, async (t) => {
  const before = logins();
  const ports = [await startFakeHost(t, "one"), await startFakeHost(t, "two")];
  const [one, two] = await Promise.all(ports.map((port) => withForward("box", port, connect)));
  assert.equal(await say(one, "hi"), "one: hi");
  assert.equal(await say(two, "hi"), "two: hi");
  const later = await withForward("box", ports[0]!, connect);
  assert.equal(await say(later, "hi"), "one: hi");
  assert.equal(logins() - before, 1);
});

test("a chat that is closed while it opens the connection doesn't keep the other chats from the server", options, async (t) => {
  await askSsh("box", "exit");
  const port = await startFakeHost(t, "host");
  let closed = 0;
  hooks.closeChat = () => closed++ === 0;
  t.after(() => (hooks.closeChat = () => false));
  void withForward("box", port, () => assert.fail("the closed chat connected"));
  while (!closed) await sleep(10);
  let waited = 0;
  const now = Date.now;
  t.mock.method(Date, "now", () => now() + waited);
  const chat = await withForward("box", port, connect, (ms) => ((waited += ms), sleep(0))); // its 95 s pass quickly
  assert.ok(waited > 90_000 && waited < 96_000, `it waited for the other chat: ${waited} ms`);
  assert.equal(await say(chat, "hi"), "host: hi");

  await askSsh("box", "exit");
  closed = 0;
  void withForward("box", port, () => assert.fail("the closed chat connected"));
  while (!closed) await sleep(10);
  waited += 3_600_000; // the next chat comes an hour later
  await withForward("box", port, connect, () => assert.fail("it waits for a chat that is long gone"));
});

test("the forward ends once the chat is connected, and the chat stays connected", options, async (t) => {
  let port = 0;
  const chat = await withForward("box", await startFakeHost(t, "host"), (p: number) => connect((port = p)));
  await assert.rejects(connect(port), /ECONNREFUSED/);
  assert.equal(await say(chat, "hi"), "host: hi");
});

test("a chat that can't connect gets the error of its own connection, and the forward ends", options, async (t) => {
  let port = 0;
  const refuse = async (p: number) => {
    port = p;
    throw new Error("wrong token");
  };
  await assert.rejects(withForward("box", await startFakeHost(t, "host"), refuse), /^Error: wrong token$/);
  await assert.rejects(connect(port), /ECONNREFUSED/);
});

test("a host that hangs or has ended: the chat doesn't connect, and the error says why", options, async (t) => {
  await askSsh("box", "exit"); // the first chat on a server checks its host too
  await tryHungHost(t);
  await assert.rejects(withForward("box", 1, () => assert.fail("connected")),
    /^Error: The chat can't reach its host on box: connect failed: Connection refused$/);
});

test("a server that forbids SSH forwards: the error says so, and the shared ssh's file stays small", options, async () => {
  appendFileSync(at("ssh_config"), sshConfig("closed", "user_key", [], ["AllowTcpForwarding=no"]));
  const forbidden = /^Error: The chat can't reach its host on closed: the server doesn't allow an SSH forward to it \(AllowTcpForwarding or PermitOpen/;
  for (let i = 0; i < 2; i++) {
    // Chats that check their hosts at the same moment.
    const tries = await Promise.allSettled([1, 2, 3].map(() => withForward("closed", 1, () => assert.fail("connected"))));
    for (const t of tries) assert.match(String((t as PromiseRejectedResult).reason), forbidden);
    assert.equal(readFileSync(join(stateDir, `${socket("closed")}.log`), "utf8"), "");
  }
});

for (const signal of ["SIGTERM", "SIGKILL"] as const) {
  test(`chats that connect again after ${signal} ended their ssh share a new one`, options, async (t) => {
    const port = await startFakeHost(t, "host");
    const chat: WebSocket = await withForward("box", port, connect);
    const [pid, before] = [await sshPid("box"), logins()];
    const gone = new Promise((r) => chat.once("close", r));
    process.kill(pid!, signal);
    await gone;
    const chats = await Promise.all([1, 2, 3].map(() => withForward("box", port, connect)));
    for (const c of chats) assert.equal(await say(c, "hi"), "host: hi");
    assert.notEqual(await sshPid("box"), pid);
    assert.equal(logins() - before, 1);
  });
}

test("an ssh that ends just before the forward: the chat gets a new one", options, async (t) => {
  const port = await startFakeHost(t, "host");
  await withForward("box", port, connect);
  const pid = await sshPid("box");
  // The function has checked the ssh when it picks the forward's port.
  t.mock.method(Math, "random", () => (process.kill(pid!, "SIGKILL"), 0.5), { times: 1 });
  const chat = await withForward("box", port, connect);
  assert.equal(await say(chat, "hi"), "host: hi");
});

test("an ssh that ends just before the check or during it: the chat gets a new one", options, async (t) => {
  const port = await startFakeHost(t, "host");
  await withForward("box", port, connect);
  const first = await sshPid("box");
  t.mock.method(hooks, "beforeCheck", () => process.kill(first!, "SIGKILL"), { times: 1 });
  const chat = await withForward("box", port, connect);
  assert.equal(await say(chat, "hi"), "host: hi");

  const second = await sshPid("box");
  t.mock.method(hooks, "beforeCheck", () => setTimeout(() => process.kill(second!, "SIGKILL"), 500), { times: 1 });
  // This host hangs, so the check is still waiting for it when the ssh ends.
  const { code } = await withForward("box", await hold(t, 0), () => askSsh("box", "check"));
  assert.equal(code, 0);
});

test("a login that fails: the caller gets what ssh says, also if the ssh config silences it", options, async () => {
  appendFileSync(at("ssh_config"), sshConfig("locked", "other_key", ["LogLevel QUIET"]));
  await assert.rejects(withForward("locked", 1, () => assert.fail("connected")), /@locked: Permission denied/);
});

test("a ProxyCommand that fails: the caller gets what it says", options, async () => {
  appendFileSync(at("ssh_config"), ["Host proxied", "ProxyCommand sh -c 'echo You are signed out. >&2'",
    "ControlMaster auto", "ControlPersist yes", "RemoteCommand echo hi", ""].join("\n"));
  await assert.rejects(withForward("proxied", 1, () => assert.fail("connected")), /You are signed out\./);
});

test("a server that Herdr doesn't reach over SSH: the error says how Herdr reaches it", options, async () => {
  const refusals = {
    wrapped: /needs an SSH connection, but Herdr reaches wrapped with a command \(--via\)/,
    member: /needs an SSH connection, but Herdr reaches member over its own network/,
    removed: /Herdr has no server named removed/,
  };
  for (const [name, message] of Object.entries(refusals)) await assert.rejects(withForward(name, 1, () => assert.fail("connected")), message);
});

test("hc fails: the caller gets its message and hint, not the JSON around it", options, async (t) => {
  const before = listed;
  t.after(() => (listed = before));
  listed = { code: 5, stdout: "", stderr: JSON.stringify({ error: { kind: "unavailable", message: "cannot start core", hint: "check the log" } }) };
  await assert.rejects(withForward("box", 1, () => assert.fail("connected")), /^Error: Herdr can't list its servers: cannot start core \(check the log\)$/);
});

test("a port that another program uses: the forward gets another one, and five such ports are an error", options, async (t) => {
  let used: number | null = null;
  while (!used) used = await hold(t, 49152 + Math.floor(Math.random() * 16384));
  const useTaken = (times?: number) => t.mock.method(Math, "random", () => (used - 49152) / 16384, { times });
  const port = await startFakeHost(t, "host");
  useTaken(1);
  const ports: number[] = [];
  const chat = await withForward("box", port, (p: number) => (ports.push(p), connect(p)));
  assert.equal(await say(chat, "hi"), "host: hi");
  assert.notEqual(ports[0], used);
  useTaken();
  await assert.rejects(withForward("box", port, connect), /^Error: The SSH connection to box can't open a forward: .*forwarding/);
});

test("the person's ssh config: their own forwards don't stop the chat's, and it listens on 127.0.0.1 only", options, async (t) => {
  const theirs = await hold(t, 0);
  appendFileSync(at("ssh_config"), sshConfig("busy", "user_key", [`LocalForward 127.0.0.1:${theirs} 127.0.0.1:9`,
    "ExitOnForwardFailure yes", "GatewayPorts yes", "RemoteCommand echo hi"]));
  const others = Object.values(networkInterfaces()).flat().filter((a) => a && a.address !== "127.0.0.1" && !a.scopeid);
  const chat = await withForward("busy", await startFakeHost(t, "host"), async (port: number) => {
    for (const a of others) await assert.rejects(connect(port, a!.address), /ECONNREFUSED/, a!.address);
    return connect(port);
  });
  assert.equal(await say(chat, "hi"), "host: hi");
});

test("the ssh stays while a chat is open, and ends by itself after the last one, also if a host hangs", options, async (t) => {
  await askSsh("box", "exit");
  persist = 2;
  t.after(() => (persist = 600));
  const chat = await withForward("box", await startFakeHost(t, "host"), connect);
  await tryHungHost(t);
  for (let i = 0; i < 10; i++) {
    assert.equal(await say(chat, "hi"), "host: hi");
    await sleep(300);
  }
  chat.close();
  const t0 = Date.now();
  while (existsSync(join(stateDir, socket("box")))) { // (an `ssh -O check` would keep the ssh running)
    assert.ok(Date.now() - t0 < 15_000, "the ssh still runs");
    await sleep(100);
  }
});
