// An SSH forward to a chat's host on a server. The host listens on 127.0.0.1 of the server, so the chat view
// can only reach it through a port of this computer. No other file knows how a server is reached, so a forward
// of Herdr's own could replace this one without a change to the chat view.
//
// All chats on a server share one connection: an `ssh` in the background that listens on a socket in the data
// folder (a ControlMaster). An `ssh -O …` doesn't connect to the server. It asks that `ssh` for something and ends.

import { exec, hc } from "herdr";
import * as fs from "fs/promises";
import { stateDir } from "./connection.js";

const CONNECTION = [
  "-N", // no shell on the server
  "-o", "ControlMaster=auto", // with `yes`, ssh would give up on a socket that a killed ssh left behind
  "-o", "ControlPersist=600", // it ends by itself ten minutes after the last chat on the server has closed
  "-o", "BatchMode=yes", // ssh fails instead of asking for a password, which nobody could type in
  // As in Herdr's own connection: ten seconds to connect, and the end after 75 seconds without an answer.
  "-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=4",
  // Don't open the forwards of ~/.ssh/config: the person's own ssh needs their ports, and a taken one can stop ours.
  "-o", "ClearAllForwardings=yes",
  "-o", "LogLevel=INFO", // ssh says why it fails, also with QUIET in ~/.ssh/config
];

// The path of the socket is relative to the data folder, because macOS allows only 104 bytes, and ssh adds 17.
const ssh = (server, args) => exec("ssh", ["-S", `ssh-${server.id}`, ...args, server.target], { cwd: stateDir() });

// Without `-F none`, a `forward` would also add the forwards that the person has in ~/.ssh/config.
const ask = (server, command, ...args) => ssh(server, ["-F", "none", "-O", command, ...args]);

const said = (r, command) => (r.stderr || r.stdout).replace(/\r/g, "").trim() || `${command} failed with exit code ${r.code}`;

/** The server as `hc machine ls` lists it ({id, target, …}). Throws if Herdr doesn't reach it over SSH. */
async function findServer(name) {
  const r = await hc(["machine", "ls", "--json"]);
  if (r.code !== 0) throw new Error(said(r, "hc machine ls"));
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
  if ((await ask(server, "check")).code === 0) return;
  const r = await ssh(server, CONNECTION);
  if (r.code !== 0) throw new Error(said(r, "ssh"));
}

// Server id → the check or the start of its ssh that is under way. Chats that connect at the same moment wait
// for the same one: a second ssh would find the socket taken, and hang until exec() stops it after 30 s.
const connecting = new Map();

/** Opens the connection to the server, unless it's open already. */
function openConnection(server) {
  let opened = connecting.get(server.id);
  if (!opened) {
    opened = checkOrOpen(server).finally(() => connecting.delete(server.id));
    connecting.set(server.id, opened);
  }
  return opened;
}

/** Opens a forward to the host's port from a free port of this computer, on 127.0.0.1 only: {port, spec}. */
async function openForward(server, hostPort) {
  for (let tries = 5; ; tries--) {
    await openConnection(server); // before each try, because the ssh can end at any time
    const port = 49152 + Math.floor(Math.random() * 16384); // up to 65535: the ports that belong to no service
    const spec = `127.0.0.1:${port}:127.0.0.1:${hostPort}`;
    const r = await ask(server, "forward", "-L", spec);
    if (r.code === 0) return { port, spec };
    // The ssh doesn't say whether the port was taken, so any failure gets another try with another port.
    if (tries === 1) throw new Error(said(r, "ssh -O forward"));
  }
}

/**
 * Connects to a chat's host on a server. The `name` is the server's name in Herdr, and `hostPort` is the host's
 * port there. Calls `connect` with the port of this computer that leads to the host, and returns its result.
 *
 * The forward ends once `connect` has settled, and a connection that `connect` opened stays open. So a closed
 * chat leaves nothing behind in the shared ssh, which would run out of open files in the end.
 */
export async function withForward(name, hostPort, connect) {
  const server = await findServer(name);
  await fs.mkdir(stateDir(), { recursive: true });
  const { port, spec } = await openForward(server, hostPort);
  try {
    return await connect(port);
  } finally {
    // If this fails, the forward ends with the connection.
    await ask(server, "cancel", "-L", spec).catch(() => {});
  }
}
