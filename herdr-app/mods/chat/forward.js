// An SSH forward to a chat's host on a server. The host listens on 127.0.0.1 of the server, so the chat view
// can only reach it through a port of this computer that leads there. No other file knows how to reach a server.
// So if Herdr gets a forward of its own, that can replace this file without a change to the chat view.
//
// All chats on a server share one connection: an `ssh` in the background that listens on a socket in the data
// folder (a ControlMaster). An `ssh -O …` doesn't connect to the server. It asks that `ssh` for something and ends.

import { exec, hc, readTextFile } from "herdr";
import * as fs from "fs/promises";
import { hcError } from "./hcerror.js";
import { stateDir } from "./util.js";

// For each ssh that logs in. The ssh that logs in to a jump host doesn't get these options, only ~/.ssh/config.
const LOGIN = [
  "-o", "BatchMode=yes", // ssh fails instead of asking for a password, which nobody could type in
  // As in Herdr's own connection, ssh tries each address of the server for ten seconds, and gives up after 75 seconds
  // without an answer.
  "-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=4",
  // Don't open the forwards of ~/.ssh/config. The person's own ssh needs those ports, and ours can fail if one is taken.
  "-o", "ClearAllForwardings=yes",
  "-o", "LogLevel=INFO", // ssh says why it fails, also with QUIET in ~/.ssh/config
];

// For the ssh that all chats on a server share.
const SHARED = [
  "-N", // no shell on the server
  "-o", "ControlMaster=auto", // with `yes`, ssh would give up on a socket that a killed ssh left behind
  "-o", "ControlPersist=600", // it ends by itself ten minutes after its last connection to a host has closed
];

// What ssh calls a server that it reaches through a ProxyCommand or a jump host.
const PROXIED = "UNKNOWN port 65535";

// The path of the socket is relative to the data folder, because macOS allows only 104 bytes, and ssh adds 17.
// The variable PI_CHAT_SSH names another program in place of ssh: the app tests run a stand-in (tests/e2e/fake-ssh.mjs).
const ssh = (server, args, ...command) =>
  exec("/bin/sh", ["-c", 'exec "${PI_CHAT_SSH:-ssh}" "$@"', "ssh", "-S", `ssh-${server.id}`, ...args, server.target, ...command], { cwd: stateDir(), timeout: 30_000 });

// Without `-F none`, a `forward` would also add the forwards that the person has in ~/.ssh/config.
const askSsh = (server, command, ...args) => ssh(server, ["-F", "none", "-O", command, ...args]);

/** What ssh said when it failed. */
function errorText(r, command) {
  return (r.stderr || r.stdout).replace(/\r/g, "").trim() || `${command} failed with exit code ${r.code}`;
}

// The shared ssh writes what it says into a file in the data folder (-E), since in the background it has nobody to
// say it to. Only that ssh learns why the server refused a connection to a host: an `ssh -W` through it only learns
// that the server refused.
const logName = (server) => `ssh-${server.id}.log`;
const logPath = (server) => `${stateDir()}/${logName(server)}`;

// Herdr's fs/promises reads only in folders that a mod's manifest grants, and the data folder isn't one of them.
/** What the shared ssh has written into its file, or null if it has no file. */
const logText = (server) => readTextFile(logPath(server));

/** What the shared ssh has written into its file from character `from` on: "" if it has no file. */
async function readLog(server, from = 0) {
  const text = (await logText(server)) ?? "";
  // A file shorter than `from` was emptied meanwhile (readingLog), so all it holds is new.
  return text.slice(text.length < from ? 0 : from).replace(/\r/g, "");
}

// Server id → the number of calls that read the shared ssh's file now. The last one to end empties the file: a chat
// whose host is gone checks it again every two seconds, and each check adds a line.
// The chat views of several releases share the ssh, so they share this map and `openings` too.
const readers = (globalThis[Symbol.for("pi-chat.sshReaders")] ??= new Map());

/** Calls `use`, and empties the shared ssh's file once no other call reads it. */
async function readingLog(server, use) {
  readers.set(server.id, (readers.get(server.id) ?? 0) + 1);
  try {
    return await use();
  } finally {
    const left = readers.get(server.id) - 1;
    if (left) readers.set(server.id, left);
    else {
      readers.delete(server.id);
      // The ssh appends, so it goes on at the start.
      if ((await logText(server)) !== null) await fs.writeFile(logPath(server), "");
    }
  }
}

// The same answer comes from a server that allows no forwards and from one that allows forwards to other ports only.
const PROHIBITED = "the server doesn't allow an SSH forward to it (AllowTcpForwarding or PermitOpen in the server's sshd_config)";

/** Why the server refused connections to a host, from the lines that the shared ssh wrote: "" if none says. */
function refusals(text) {
  const reasons = [...text.matchAll(/^channel \d+: open failed: (.*)$/gm)]
    .map(([, reason]) => (reason.startsWith("administratively prohibited") ? PROHIBITED : reason.trim()));
  return [...new Set(reasons)].join("; ");
}

/** The server as `hc machine ls` lists it ({id, target, …}). Throws if Herdr doesn't reach it over SSH. */
export async function findServer(name) {
  const r = await hc(["machine", "ls", "--json"]);
  if (r.code !== 0) throw new Error(`Herdr can't list its servers: ${hcError(r, "hc machine ls").message}`);
  const server = JSON.parse(r.stdout).machines.find((m) => m.name === name);
  if (!server) throw new Error(`Herdr has no server named ${name}.`);
  if (server.via) {
    throw new Error(`A chat needs an SSH connection, but Herdr reaches ${name} with a command (--via). `
      + "Add the server by its SSH address instead. Options for ssh can go into ~/.ssh/config.");
  }
  if (server.network) {
    throw new Error(`A chat needs an SSH connection, but Herdr reaches ${name} over its own network. Add the server by its SSH address.`);
  }
  return server;
}

async function checkOrOpen(server) {
  // Without this check, ssh would start a shell on the server if the connection is open already, even with -N.
  if ((await askSsh(server, "check")).code === 0) return;
  let r = await readingLog(server, async () => {
    // A new ssh starts on an empty file, so the file only holds what the ssh that runs now has said.
    await fs.writeFile(logPath(server), "");
    const login = await ssh(server, [...LOGIN, ...SHARED, "-E", logName(server)]);
    // Why the login failed is in the file. What a ProxyCommand says goes to stderr, as before.
    return login.code === 0 ? login : { ...login, stderr: (await readLog(server)) + login.stderr };
  });
  if (r.code === 0) return;
  // With ControlPersist, ssh doesn't pass on what a ProxyCommand or a jump host says. So log in again without it, to
  // learn why that one failed.
  if (r.stderr.includes(PROXIED)) {
    const again = await ssh(server, [...LOGIN, "-S", "none", "-o", "RemoteCommand=none"], "true");
    if (again.code !== 0) r = again;
  }
  throw new Error(errorText(r, "ssh"));
}

// Server id → a connection that a chat is opening: {at, done, error}. Chats that connect at the same moment wait for that
// one: a second ssh would find the socket taken, and hang until its time limit.
// A chat never awaits a promise of another chat. Herdr would count what the waiting chat does from then on as work of
// the other one, and would stop it once the person closes the other chat's tab.
const openings = (globalThis[Symbol.for("pi-chat.sshOpenings")] ??= new Map());
const OPENING_POLL = 50; // ms between two looks at an opening of another chat
const OPENING_MAX = 95_000; // ms that an opening can take: three ssh calls (checkOrOpen) of at most 30 s each

/** Opens the connection to the server, unless it's open already. The argument `cx` is the context of the chat's own task. */
async function openConnection(server, cx) {
  const other = openings.get(server.id);
  if (other) {
    while (!other.done && Date.now() - other.at < OPENING_MAX) await cx.sleep(OPENING_POLL);
    if (other.error) throw other.error;
    if (other.done) return;
    // The other chat was closed while it opened the connection, so its opening never ends.
    if (openings.get(server.id) === other) openings.delete(server.id);
    return openConnection(server, cx);
  }
  const opening = { at: Date.now(), done: false, error: null };
  openings.set(server.id, opening);
  try {
    await checkOrOpen(server);
  } catch (e) {
    opening.error = e;
    throw e;
  } finally {
    opening.done = true;
    if (openings.get(server.id) === opening) openings.delete(server.id);
  }
}

/** Opens a forward to the host's port from a free port of this computer, on 127.0.0.1 only: {port, spec}. */
async function openForward(server, hostPort, cx) {
  for (let tries = 5; ; tries--) {
    await openConnection(server, cx); // before each try, because the ssh can end at any time
    const port = 49152 + Math.floor(Math.random() * 16384); // to 65535: the ports that aren't assigned to a service
    const spec = `127.0.0.1:${port}:127.0.0.1:${hostPort}`;
    const r = await askSsh(server, "forward", "-L", spec);
    if (r.code === 0) return { port, spec };
    // The ssh doesn't say whether the port was taken, so try another port after any failure.
    if (tries === 1) throw new Error(`The SSH connection to ${server.name} can't open a forward: ${errorText(r, "ssh -O forward")}`);
  }
}

/**
 * Throws if the host doesn't answer. Without this check, each try to connect to a host that hangs would leave a
 * connection behind in the shared ssh. In the end, that ssh would run out of open files, and no chat on the server
 * could connect.
 */
async function checkHost(server, hostPort, cx) {
  await openConnection(server, cx);
  const fail = (reason) => {
    throw new Error(`The chat can't reach its host on ${server.name}: ${reason}`);
  };
  await readingLog(server, async () => {
    const from = ((await logText(server)) ?? "").length;
    // This ssh opens a connection to the host and sends nothing (-n). A host that works closes such a connection at
    // once. If the host hangs, exec() stops this ssh at the time limit, and the shared ssh then closes the connection.
    const r = await ssh(server, ["-n", "-F", "none", "-o", "ProxyCommand=false", "-W", `127.0.0.1:${hostPort}`])
      .catch((e) => fail(e.message));
    // If the shared ssh has ended meanwhile, the result says nothing about the host. If this ssh was already waiting
    // for the host, it ends with code 0. Otherwise it fails, because `false` keeps it from logging in by itself.
    // The chat then connects without a check, over a new shared ssh that openForward() opens. That one starts without
    // connections that were left behind.
    if (r.code === 0 || r.stderr.includes(PROXIED)) return;
    // The shared ssh has written its line by the time this ssh ends. If chats on the server check their hosts at the
    // same moment, each also reads the others' lines.
    fail(refusals(await readLog(server, from)) || errorText(r, "ssh -W"));
  });
}

/**
 * Connects to a chat's host on a server. The `name` is the server's name in Herdr, and `hostPort` is the host's
 * port there. Calls `connect` with the port of this computer that leads to the host, and returns its result. Throws
 * if the host doesn't answer. The argument `cx` is the context of the chat's task, for its waits.
 *
 * The forward ends once `connect` has settled, but a connection that `connect` opened stays open. If the forwards
 * of closed chats stayed too, the shared ssh would run out of open files in the end.
 */
export async function withForward(name, hostPort, connect, cx) {
  const server = await findServer(name);
  await fs.mkdir(stateDir(), { recursive: true });
  await checkHost(server, hostPort, cx);
  const { port, spec } = await openForward(server, hostPort, cx);
  try {
    return await connect(port);
  } finally {
    // If this fails, the forward stays until the ssh ends. The chat doesn't need to know.
    await askSsh(server, "cancel", "-L", spec).catch(() => {});
  }
}
