#!/usr/bin/env node
// A stand-in for ssh in the app tests (flows-remote.sh, flows-two-macs.sh): the "server" is a second private herdr-core session on this
// computer. It does what herdr-core and the chat's forward (herdr-app/mods/chat/forward.js) ask of ssh, and nothing else:
//
// - The call `ssh box <command>`: herdr-core (HC_SSH) runs `herdr-core connect` on the server. The command runs here, with the
//   server's environment from the JSON file that FAKE_SSH_SERVER names (HC_SESSION, XDG_*, HOME).
// - The call `ssh -S <socket> … -N box`: the shared connection. A file beside the socket stands for it.
// - The call `ssh -S <socket> -O check|forward|cancel|exit [-L 127.0.0.1:<port>:127.0.0.1:<host port>] box`: asks that connection.
//   A forward is a process of this script that listens on 127.0.0.1:<port> and connects each client to the host port.
// - The call `ssh -S <socket> -n … -W 127.0.0.1:<port> box`: one connection to the host's port, over stdin and stdout.
//
// Both ends are on this computer, so each port of the "server" is a port here.
//
// While a file named like FAKE_SSH_SERVER with `.down` added exists, the server can't be reached, as when the network is
// off: each new ssh fails as a refused connection does, and the ssh that already run end, with the connections they carry.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const DOWN = `${process.env.FAKE_SSH_SERVER}.down`;
const REFUSED = "ssh: connect to host box port 22: Connection refused";
const isDown = () => existsSync(DOWN);
/** Calls `lost` once the server goes away. */
const watchDown = (lost) => {
  const timer = setInterval(() => isDown() && (clearInterval(timer), lost()), 100);
  timer.unref();
};

// --proxy <file> <port> <host port>: a forward, started by `-O forward` below. Prints "ok" once it listens.
if (args[0] === "--proxy") {
  const [, , port, hostPort] = args;
  const open = new Set();
  const server = createServer((client) => {
    if (isDown()) return client.destroy();
    const host = connect(Number(hostPort), "127.0.0.1");
    open.add(client).add(host);
    client.pipe(host).pipe(client);
    const end = () => { client.destroy(); host.destroy(); };
    client.on("error", end);
    host.on("error", end);
  });
  server.on("error", (e) => { console.log(`error: ${e.message}`); process.exit(1); });
  server.listen(Number(port), "127.0.0.1", () => console.log("ok"));
  // A server that goes away takes the forward with it, as ssh's ServerAlive check would.
  watchDown(() => { for (const socket of open) socket.destroy(); server.close(() => process.exit(0)); });
  // As with ssh, `-O cancel` ends the forward, but not the connections that it carries: the process ends after the last one.
  process.on("SIGTERM", () => server.close(() => process.exit(0)));
} else {
  await ssh(args);
}

async function ssh(argv) {
  const WITH_VALUE = new Set(["-S", "-o", "-F", "-O", "-L", "-W", "-i", "-p", "-l", "-J", "-E", "-R", "-D"]);
  const opts = {};
  const flags = new Set();
  let i = 0;
  for (; i < argv.length && argv[i].startsWith("-"); i++) {
    if (WITH_VALUE.has(argv[i])) opts[argv[i]] = argv[++i];
    else flags.add(argv[i]);
  }
  const [target, ...command] = argv.slice(i);
  const die = (text, code = 255) => { process.stderr.write(`${text}\n`); process.exit(code); };
  if (target !== "box") die(`ssh: Could not resolve hostname ${target}: the stand-in knows only box`);
  // Only asking the shared connection works without the server: a local `-O cancel` or `-O exit`.
  if (isDown() && !["cancel", "exit"].includes(opts["-O"])) die(REFUSED);
  // The shared connection: a JSON file beside its socket, with the pid of each forward.
  const file = opts["-S"] && opts["-S"] !== "none" ? resolve(`${opts["-S"]}.fake.json`) : null;
  const read = () => (file && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null);
  // Several stand-ins can write the file at once. A write in place could then leave the end of a longer state
  // after a shorter one, so each writes a file of its own and renames it over the shared one.
  const write = (state) => {
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(state));
    renameSync(tmp, file);
  };

  if (opts["-O"]) {
    const state = read();
    if (!state) die(`Control socket connect(${opts["-S"]}): No such file or directory`);
    switch (opts["-O"]) {
      case "check":
        process.stderr.write(`Master running (pid=${process.pid})\n`);
        return process.exit(0);
      case "forward": {
        const [, port, , hostPort] = opts["-L"].split(":");
        const proxy = spawn(process.execPath, [fileURLToPath(import.meta.url), "--proxy", file, port, hostPort], { detached: true, stdio: ["ignore", "pipe", "ignore"] });
        const said = await new Promise((done) => {
          let out = "";
          proxy.stdout.on("data", (d) => { out += d; if (out.includes("\n")) done(out.trim()); });
          proxy.on("exit", () => done(out.trim() || "the forward ended"));
        });
        proxy.stdout.destroy();
        proxy.unref();
        if (said !== "ok") die(`mux_client_forward: forwarding request failed: ${said}`);
        write({ ...state, forwards: { ...state.forwards, [opts["-L"]]: proxy.pid } });
        return process.exit(0);
      }
      case "cancel": {
        const pid = state.forwards?.[opts["-L"]];
        if (pid) try { process.kill(pid); } catch {}
        const forwards = { ...state.forwards };
        delete forwards[opts["-L"]];
        write({ ...state, forwards });
        return process.exit(0);
      }
      case "exit":
        for (const pid of Object.values(state.forwards ?? {})) try { process.kill(pid); } catch {}
        rmSync(file, { force: true });
        return process.exit(0);
      default:
        die(`the stand-in doesn't do -O ${opts["-O"]}`);
    }
  }

  if (opts["-W"]) {
    const [host, port] = opts["-W"].split(":");
    const socket = connect(Number(port), host);
    socket.on("error", (e) => die(`channel 0: open failed: connect failed: ${e.message}\nstdio forwarding failed`));
    socket.on("connect", () => {
      if (flags.has("-n")) socket.end();
      else process.stdin.pipe(socket);
      socket.pipe(process.stdout);
    });
    socket.on("close", (failed) => failed || process.exit(0));
    watchDown(() => { socket.destroy(); die("Connection to box closed by remote host."); });
    return;
  }

  if (flags.has("-N")) {
    if (!file) die("the stand-in needs -S for a connection without a command");
    if (!read()) write({ forwards: {} });
    return process.exit(0);
  }

  // A command on the server: as ssh does, its words joined, run by the server's shell, with the server's environment.
  const server = JSON.parse(readFileSync(process.env.FAKE_SSH_SERVER, "utf8"));
  const child = spawn("/bin/sh", ["-c", command.join(" ")], { stdio: "inherit", env: { ...process.env, ...server }, cwd: server.HOME, detached: true });
  child.on("exit", (code, signal) => process.exit(code ?? (signal ? 255 : 0)));
  // The command's whole process group ends with the connection, as the server's sshd would end it.
  watchDown(() => { try { process.kill(-child.pid, "SIGKILL"); } catch {} die("Connection to box closed by remote host."); });
}
