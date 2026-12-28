import { appHome, home, readTextFile, terminals } from "herdr";
import { openLink } from "./transport.js";
import { withForward } from "./forward.js";
import { qualify } from "./machine.js";
import { parseSizes, setSizes } from "./sizes.js";
import { MOD, hcOutput, message, ownRelease, stateDir } from "./util.js";

export { stateDir };

// On a server, the host's files are in its default state folder (host/main.ts), and so are config.json and
// settings.json. The path is relative: readTextFile() doesn't expand `~`, and a relative path starts in the
// server's home folder.
export const SERVER_STATE = ".local/state/pi-chat";

/** The state folder on `machine` (null: this computer). */
export const stateDirOn = (machine = null) => (machine ? SERVER_STATE : stateDir());
export const registryPath = (chat, machine = null) => `${stateDirOn(machine)}/chats/${chat}.json`;

/** A text file on `machine` (null: this computer), or null if it's absent. */
const readOn = (path, machine) => (machine ? readTextFile(path, { on: machine }) : readTextFile(path));

async function readJson(path, machine = null) {
  try {
    return JSON.parse((await readOn(path, machine)) ?? "{}") ?? {};
  } catch {
    return {};
  }
}

/** Where the person's settings live (README "Configuration"); install never writes it. */
export const settingsPath = (machine = null) => `${stateDirOn(machine)}/settings.json`;

/** Where install writes the host's, node's and pi's paths. */
export const configPath = (machine = null) => (machine ? `${SERVER_STATE}/config.json` : `${appHome()}/mods/${MOD}/config.json`);

/**
 * What install wrote (config.json: the host, node and pi) with the person's
 * settings over it, both on `machine` (null: this computer). Pi's (`pi`):
 * {command, args, env, tui}, `tui` an argv or null.
 */
export async function readConfig(machine = null) {
  const cfg = await readJson(configPath(machine), machine);
  const mine = await readJson(settingsPath(machine), machine);
  // The setting `updates` is about this computer too, so it always comes from its own settings.json.
  const { updates } = machine ? await readJson(settingsPath()) : mine;
  const list = (v) => (Array.isArray(v) ? v.map(String) : typeof v === "string" && v ? [v] : null);
  const a = mine.pi && typeof mine.pi === "object" ? mine.pi : {};
  const pi = {
    command: typeof a.command === "string" && a.command ? a.command : typeof cfg.pi === "string" ? cfg.pi : null,
    args: list(a.args) ?? [],
    env: { ...(mine.env ?? {}), ...(a.env ?? {}) },
    tui: list(a.tui),
  };
  // With `"cost": false` the chat hides the cost, in the footer and for each run (README "Configuration").
  // With `"suggestions": "<provider>/<model>"` the chat suggests the next prompt, which that model writes (extension/pi-chat-suggestions.ts).
  // With `"autocorrect": false` the composer leaves typos alone.
  const suggestions = typeof mine.suggestions === "string" && mine.suggestions.trim() ? mine.suggestions.trim() : null;
  return { host: cfg.host ?? null, node: cfg.node ?? null, version: cfg.version ?? null, build: cfg.build ?? null, release: cfg.release ?? null, installedAt: cfg.installedAt ?? null, showCost: mine.cost !== false, suggestions, autocorrect: mine.autocorrect !== false,
    updates: ["auto", "off"].includes(updates) ? updates : "notify", installOptions: list(cfg.installOptions) ?? [], pi };
}

/**
 * Reads the chats' sizes (sizes.js) from this computer's settings.json, also for a chat on a server: they
 * are about the person's screen. Returns what can't be used: keys, or the file, which leaves the sizes as they are
 * (an editor may be halfway through saving it).
 */
export async function loadSizes() {
  let settings;
  try {
    settings = JSON.parse((await readOn(settingsPath(), null)) ?? "{}");
  } catch (err) {
    return [`the file (${message(err)})`];
  }
  const { sizes, ignored } = parseSizes(settings);
  setSizes(sizes);
  return ignored;
}

/** The chat's registry entry on `machine` (null: this computer), or null if the file doesn't exist. Throws if the file can't be read, as when the server can't be reached. */
export async function readRegistry(chat, machine = null) {
  const text = await readOn(registryPath(chat, machine), machine);
  return text ? JSON.parse(text) : null;
}

/** How Herdr's connection to the server `name` is, as `hc machine ls` says: {state, why}, or null if Herdr has no such server. */
export async function serverState(name) {
  const server = JSON.parse(await hcOutput("machine", "ls", "--json")).machines.find((m) => m.name === name);
  return server ? { state: server.state, why: server.why ?? null } : null;
}

/** What the chat says while Herdr can't reach the server `name`, given what serverState() returns. */
export function unreachableText(name, server) {
  if (!server) return `Herdr has no server named ${name}.`;
  if (server.state === "needs_login") return `Herdr can't reach ${name}: it needs a login. Run hc machine login ${name}.`;
  if (server.state === "needs_update") return `Herdr can't reach ${name}: hc there needs an update.`;
  if (server.state === "connecting") return `Herdr is connecting to ${name}.`;
  return `Herdr can't reach ${name} (${server.why ?? server.state}).`;
}

// Whether a terminal runs a host. After herdr-core restarts, it starts the host
// of a kept terminal again (host/resume.ts), or a login shell if it can't. The
// terminal has the same labels either way, and its argv is the shell's: only
// the process says that it is the host, which the chat's registry `entry` names.
// herdr-core also starts a shell about 2 s after a crash or a signal from outside
// ended a host. Until then, the terminal has the signal and the host's output.
const HOST_BIN = /herdr-chat-host\b/;

/** @param {any} t @param {{pid?: number | null} | null} [entry] */
export function runsHost(t, entry = null) {
  if (t.signal) return false;
  return !Array.isArray(t.argv) || t.argv.some((a) => HOST_BIN.test(a)) || (Boolean(entry?.pid) && t.pid === entry?.pid);
}

// The chat's host: the live terminal its registry names (`terminal`), still
// labelled with the chat (a core restart reuses addresses). A chat has one host
// (host/claim.ts), and only that host writes the registry, so a terminal that
// only carries the chat's label (one that is starting or refusing) is not it.
// The registry of a host on a server (`machine`) names its terminal without the server's prefix.
export function registeredHost(entry, machine = null) {
  const a = qualify(machine, entry?.terminal);
  return (a && terminals().find((t) => t.address === a && t.state === "live" && runsHost(t, entry) && t.labels?.["pi-chat.chat"] === entry.chat)) || null;
}

// hc run's error, for the person. The host starts as /usr/bin/env, which is
// always there: "No such file" from the spawn is the folder (a space whose
// worktree was deleted).
export function startError(e, cwd) {
  if (e.kind === "spawn_failed" && /No such file or directory/.test(e.message)) {
    return `The chat's folder ${cwd} doesn't exist (a deleted worktree?). Open the chat in a space whose folder exists.`;
  }
  return `couldn't start the host: ${message(e)}`;
}

/** The version of the wire protocol that this chat speaks (protocol.md "Versions"); the host's is PROTOCOL_VERSION in host/server.ts. */
export const PROTOCOL = 2;

/**
 * What the chat says when its host speaks protocol `v`: null if both speak the same version. Otherwise
 * {works, hostOlder, text}: the newer side serves a peer one version older, so a chat whose host is within one
 * version of it works. `machine`: the server the host runs on, null for this computer.
 * @param {number | null | undefined} v
 * @param {string | null} [machine]
 */
export function protocolGap(v, machine = null) {
  if (v === PROTOCOL) return null;
  const works = typeof v === "number" && Number.isInteger(v) && Math.abs(v - PROTOCOL) <= 1;
  const hostOlder = !(typeof v === "number" && v > PROTOCOL); // a host that doesn't say its version is older than any that does
  const host = machine ? `the host on ${machine}` : "this chat's host";
  const install = `install pi-chat again${machine ? ` for ${machine}` : ""}`; // (from a checkout or a release: README "Install")
  const text = hostOlder
    ? works
      ? `${upper(host)} runs an older pi-chat than this computer. The chat works. To update the host, ${install}, then restart the chat.`
      : `${upper(host)} runs a pi-chat too old for this computer's, so the chat can't connect. To update the host, ${install}, then click Restart.`
    : works
      ? `This computer runs an older pi-chat than ${host}. The chat works. To update this computer, ${install}.`
      : `This computer runs a pi-chat too old for ${host}, so the chat can't connect. To update this computer, ${install}.`;
  return { works, hostOlder, text };
}

const upper = (s) => s[0].toUpperCase() + s.slice(1);

const BACKOFF = [250, 500, 1000, 2000, 2000];
// A host of an incompatible version is asked again this rarely: each try costs a connection (an SSH forward to a
// server), and a host from before version checks sends its whole timeline. Restart cuts the wait short.
const INCOMPATIBLE_RETRY = 30000;
// A host that hasn't registered this long after its start counts as failed. If it registers later, the chat still connects to it.
const START_MAX = 60000;
// A host exits with this code if another host has the chat (host/main.ts), as when two windows open it
// at once. The chat then waits for that other host to register, until TAKEN_GRACE after it started its own.
const EXIT_CHAT_TAKEN = 3;
const TAKEN_GRACE = 8000;
// The chat shows this many of the last lines that a failed host printed. They have to reach back to the reason, which
// Node prints above its stack and, if a file of a package is missing, above the list of the files that needed it.
const LAST_LINES = 25;

// A request the host never took: it answered with an error, or it was never sent. (A timeout or a
// dropped link leaves it unknown: the host may have acted on it.)
export class NotTaken extends Error {}

export class Connection {
  // The options: {chat, cwd (null: the home folder of the chat's machine), place: () => ({space, tab, machine}) | null (a host
  // starts only once the chat's tab is known; `machine`: the server whose space holds it, null for this computer),
  // session, hostEnv, onRecord(rec, cx), onRelease(release) (the chat has a host of another release now), onChange(cx), log}
  constructor(opts) {
    this.o = opts;
    this.view = Math.random().toString(36).slice(2); // this chat view, for the host: the same after a reconnect (protocol.md "v3.13")
    this.status = "connecting"; // connecting | starting | connected | reconnecting | unreachable | stopped | failed | incompatible
    this.error = null;
    this.link = null;
    this.pending = new Map();
    this.nextId = 1;
    this.closed = false;
    this.attempt = 0;
    this.entry = null; // the chat's registry entry as of the last connection attempt (hostTerminal)
    this.machine = null; // the machine whose registry `entry` is: the chat's (null until its tab is known, and for this computer)
    this.started = null; // {address, at}: the host this connection started, until the chat connects or the start fails
    this.failure = null; // why that start failed, for the person, until Retry (restart) or until the chat connects
    this.ended = null; // the terminal of the chat's last host, once hc said how it ended (resumeError)
    this.welcome = null;
    this.gap = null; // protocolGap of the host that refused this chat, or that this chat refused, until a host welcomes it
    this.connects = 0;
    // Start a host when none runs: on open, and after Restart. Once a host
    // answered, its going away shows "host stopped" instead (main.js).
    this.autoStart = true;
  }

  // Start a host when none runs (after Restart, or the old host of a replacement ended).
  // A start already under way is not reset: no second host starts beside it.
  restart() {
    this.failure = null;
    this.gap = null;
    this.autoStart = true;
    this.attempt = 0;
  }

  /** The chat's host terminal (the registry's, as of the last connection attempt), while it runs; null otherwise. */
  hostTerminal() {
    return registeredHost(this.entry, this.machine);
  }

  /** Why the start counts as failed, for the person; null while the chat waits for this host, or for another one that has the chat. */
  async checkStart() {
    const { address, at } = this.started;
    const age = Date.now() - at;
    const runs = (t) => t?.state === "live" && runsHost(t);
    let t = terminals().find((x) => x.address === address);
    let out = "";
    if (!runs(t)) {
      // The app lists a new terminal a moment late, and doesn't list one that ended: hc tells the two apart.
      try {
        t = JSON.parse(await hcOutput("get", address, "--json"));
        if (t.state !== "live" || t.signal) out = await this.lastLines(address);
      } catch (e) {
        if (age <= START_MAX) return null; // the next attempt asks hc again
        return `The chat can't find out what happened to its host: ${message(e)}`;
      }
    }
    if (runs(t)) return age > START_MAX ? `The chat's host didn't start in ${START_MAX / 1000} s` : null;
    if (t.exit_code === EXIT_CHAT_TAKEN && age < TAKEN_GRACE) return null;
    return this.startFailed(address, t, out);
  }

  /** What the program of a terminal printed last. */
  async lastLines(address) {
    // Without --lines, hc gives only what the terminal's screen shows, and that can be a few rows.
    return (await hcOutput("read", address, "--lines", String(LAST_LINES))).trim();
  }

  /** What the chat says of a host that ended before the chat connected to it: `t` is its terminal, as hc says, and `out` what it printed. */
  startFailed(address, t, out) {
    let how = `code ${t.exit_code}`;
    if (t.signal) how = `signal ${t.signal}`;
    else if (t.state === "live") how = "crashed or killed"; // a shell is there already (runsHost)
    if (t.reason === "killed") how = "killed"; // by `hc kill`, after which the exit code can be 0
    this.o.log?.(`host ${address} ended before the chat connected (${how}): ${out}`);
    const printed = out.split("\n").slice(-LAST_LINES).join("\n");
    if (t.exit_code === EXIT_CHAT_TAKEN) return `Another host has this chat but doesn't answer. End that host, then click Retry.\n${printed}`;
    return `The chat's host failed to start (${how})${printed && `:\n${printed}`}`;
  }

  /**
   * Why the host that herdr-core started again (host/resume.ts) couldn't start, for the person, or null. A host that ran
   * ends with code 0, so any other code is from its start. hc is asked once, after the terminal has ended.
   */
  async resumeError() {
    const address = qualify(this.machine, this.entry?.terminal);
    if (!address || this.ended === address || terminals().some((t) => t.address === address && t.state === "live")) return null;
    try {
      const t = JSON.parse(await hcOutput("get", address, "--json"));
      if (t.state === "live") return null; // the app lists it a moment late
      const error = t.exit_code && t.reason !== "killed" && t.labels?.["pi-chat.chat"] === this.o.chat ? this.startFailed(address, t, await this.lastLines(address)) : null;
      this.ended = address;
      return error;
    } catch (e) {
      if (e.kind === "not_found") this.ended = address;
      else this.o.log?.(`hc get ${address}: ${message(e)}`);
      return null;
    }
  }

  /** Whether Herdr can't reach the server `machine` now. If so, the chat says why, and waits for the server. */
  async awayFrom(machine, cx) {
    let server;
    try {
      server = await serverState(machine);
    } catch (e) {
      this.o.log?.(`hc machine ls: ${message(e)}`);
      return false;
    }
    if (server?.state === "connected") return false;
    this.set("unreachable", unreachableText(machine, server), cx);
    return true;
  }

  /** Whether the host that the registry `entry` names still runs on the server `machine`, as hc says. */
  async hostRunsOnServer(entry, machine) {
    if (!entry?.terminal) return false;
    try {
      const t = JSON.parse(await hcOutput("get", qualify(machine, entry.terminal), "--json"));
      return t.state === "live" && runsHost(t, entry) && t.labels?.["pi-chat.chat"] === entry.chat;
    } catch (e) {
      if (e.kind === "not_found") return false;
      // If hc doesn't know, the chat doesn't start a second host on a guess. It asks again at its next attempt.
      this.o.log?.(`hc get ${entry.terminal} on ${machine}: ${message(e)}`);
      return true;
    }
  }

  failStart(error, cx) {
    this.started = null;
    this.failure = error;
    this.set("failed", error, cx);
  }

  set(status, error, cx) {
    if (this.status === status && this.error === error) return;
    this.status = status;
    this.error = error ?? null;
    this.o.onChange?.(cx);
  }

  start(cx) {
    cx.spawn(async (cx) => {
      while (!this.closed) {
        try {
          await this.once(cx);
        } catch (e) {
          this.o.log?.(`connection: ${message(e)}`);
          if (!this.closed) this.set(this.connects ? "reconnecting" : "connecting", message(e), cx);
        }
        this.failPending("disconnected");
        if (this.closed) return;
        for (const until = Date.now() + INCOMPATIBLE_RETRY; this.gap && !this.closed && Date.now() < until; ) await cx.sleep(250);
        await cx.sleep(this.startingUp() ? 100 : BACKOFF[Math.min(this.attempt++, BACKOFF.length - 1)]);
      }
    });
    // Requests nobody answered within their time: fail them, keep the loop.
    // The error doesn't name the request: whoever shows it adds the name.
    this.deadlines = cx.timer.every(1000, () => {
      const now = Date.now();
      for (const [id, p] of this.pending) {
        if (now > p.deadline) {
          this.pending.delete(id);
          p.reject(new Error("no reply from the host"));
        }
      }
    });
  }

  // First open of this chat, waiting for its tab or for the host just started to register: poll
  // fast, the wait is short and the backoff is for a host that is really down.
  startingUp() {
    if (this.connects || this.closed) return false;
    if (this.started) return Date.now() - this.started.at < 4000;
    return this.autoStart && !this.failure && !this.o.place?.();
  }

  // One connection attempt and, when it works, its whole read loop.
  // Until the chat's tab is known, the chat looks for its host on this computer only: a chat on a server waits for it.
  async once(cx) {
    const machine = this.o.place?.()?.machine ?? null;
    this.machine = machine;
    let entry;
    try {
      entry = await readRegistry(this.o.chat, machine);
    } catch (e) {
      // A server that Herdr can't reach: the chat waits for it, and starts no host.
      if (machine && (await this.awayFrom(machine, cx))) return;
      throw e;
    }
    this.entry = entry;
    if (!entry?.port || !entry?.pid) {
      await this.ensureHost(cx, entry);
      return;
    }
    let link;
    try {
      // A host on a server listens on 127.0.0.1 there: the chat reaches it through an SSH forward (forward.js).
      link = machine ? await withForward(machine, entry.wsPort, (port) => openLink({ wsPort: port }), cx) : await openLink(entry);
    } catch (e) {
      this.o.log?.(`connect: ${message(e)}`);
      await this.ensureHost(cx, entry, machine ? message(e) : null);
      return;
    }
    // A host answers on that port, so the entry is a live host's. One of another release has a view of its own.
    if (entry.release !== ownRelease()) {
      link.close();
      this.o.onRelease(entry.release ?? null);
      return;
    }
    this.link = link;
    try {
      await link.send({ t: "hello", v: PROTOCOL, token: entry.token, client: "mod", deltas: true, openChat: true, view: this.view });
      let welcomed = false;
      let gap = null; // the host's protocol is too far from this chat's: it refused the chat, or the chat refuses it
      for (let texts; (texts = await link.next()) !== null; ) {
        const recs = [];
        for (const text of texts) {
          try {
            recs.push(JSON.parse(text));
          } catch {
            this.o.log?.(`bad record: ${text.slice(0, 200)}`);
          }
        }
        for (const rec of recs) {
          const g = rec.t === "welcome" || rec.t === "refused" ? protocolGap(rec.v, machine) : null;
          if (g && !g.works) {
            gap = g;
            // Logged once per gap, not on every try: the log keeps only its last lines.
            if (this.gap?.text !== g.text) this.o.log?.(`protocol: the host speaks ${rec.v}, this chat ${PROTOCOL}${rec.reason ? `: ${rec.reason}` : ""}`);
            this.gap = g;
            this.set("incompatible", gap.text, cx);
            break;
          }
          if (rec.t === "welcome") {
            welcomed = true;
            this.welcome = rec;
            this.gap = null;
            this.connects++;
            this.attempt = 0;
            this.autoStart = false;
            this.started = null;
            this.failure = null; // (another window's host can register after this one's start failed)
            this.set("connected", null, cx);
          } else if (rec.t === "res") {
            const p = this.pending.get(rec.id);
            if (p) {
              this.pending.delete(rec.id);
              if (rec.ok) p.resolve(rec.data ?? {});
              else p.reject(new NotTaken(rec.error ?? "failed"));
            }
          }
          if (welcomed) this.o.onRecord(rec, cx);
        }
        if (gap) break;
        if (recs.length) this.o.onFlush?.(cx);
      }
      if (!welcomed && !gap) {
        // A wrong token (a newer host wrote the registry) closes without a reply.
        this.o.log?.("closed before welcome");
      }
    } finally {
      this.link = null;
      link.close();
      // A host of an incompatible version stays so until someone updates it. The chat tries again, and keeps saying why meanwhile.
      if (!this.closed && this.status !== "incompatible") this.set("reconnecting", null, cx);
    }
  }

  // No host answered: start one, unless the registry's host still runs (it may
  // be starting, or between clients) or the one we started may not be in yet.
  // Two starts at once can still happen (two windows on one core): the host
  // refuses to be a chat's second (host/claim.ts), so this only saves a process.
  // The argument `why` says why the chat couldn't reach the host, for the person (the SSH forward's error), or is null.
  async ensureHost(cx, entry, why = null) {
    // A start that failed stays failed (its error shown) until Retry (restart) or until the chat connects.
    const error = this.failure ?? (this.started && !this.hostTerminal() ? await this.checkStart() : null);
    if (error) {
      this.failStart(error, cx);
      return;
    }
    if (this.hostTerminal() || this.started) {
      this.set(this.connects ? "reconnecting" : "starting", why, cx);
      return;
    }
    // While Herdr can't reach the server, it doesn't list the server's terminals: the host may still run there.
    // After the server comes back, the app can list them a moment late. So hc, which asks the server, has the last word.
    if (this.machine) {
      if (await this.awayFrom(this.machine, cx)) return;
      if (await this.hostRunsOnServer(entry, this.machine)) {
        this.set(this.connects ? "reconnecting" : "starting", why, cx);
        return;
      }
    }
    if (!this.autoStart) {
      const error = await this.resumeError();
      if (error) return this.failStart(error, cx);
      this.set("stopped", "The chat's host stopped", cx);
      return;
    }
    const place = this.o.place?.();
    if (!place) {
      this.set("connecting", "waiting for the chat's tab", cx);
      return;
    }
    // A chat on a server: its host runs there (`hc run --on`), and finds its files in its default state folder there.
    const machine = place.machine ?? null;
    this.set("starting", null, cx);
    const cfg = await readConfig(machine);
    const { host, pi } = cfg;
    if (!host) {
      this.failStart(machine ? `${configPath(machine)} on ${machine} has no "host". Install the host there.` : `mods/${MOD}/config.json has no "host"`, cx);
      return;
    }
    // The command `hc run` starts a terminal on a server in that server's home folder, and the host takes its terminal's folder.
    const cwd = this.o.cwd || (machine ? null : home());
    /** @type {Record<string, string>} */
    const env = { ...(cfg.suggestions ? { PI_CHAT_SUGGESTIONS: cfg.suggestions } : {}), ...pi.env, ...(this.o.hostEnv ?? {}) };
    if (cfg.node) env.HERDR_CHAT_NODE = cfg.node;
    env.PI_CHAT_HOST_ENV = Object.keys(env).join(","); // for the command that starts the host again after a restart (host/resume.ts)
    const session = this.o.session ?? entry?.sessionFile ?? null;
    const args = [
      // No --name: the registry and the pi-chat.chat label identify it, and
      // Herdr's toasts then show the title the host sets (OSC 0). No herdr.*
      // labels yet: the app would adopt it as a visible pane. The chat adds
      // its pane, hidden, to the layout document, then labels it (main.js
      // keepHostHidden). --keep: the core keeps it, as adoption would.
      // On a server, the host gets neither this computer's state folder nor its app home: it uses its default state
      // folder, and doesn't watch for its chat's pane (host/panewatch.ts). The sweep (main.js sweepOrphans) ends it once its chat has no pane.
      "run", ...(machine ? ["--on", machine] : []), "--bg", "--json", "--keep", "--no-parent", ...(cwd ? ["--cwd", cwd] : []),
      "--label", `pi-chat.chat=${this.o.chat}`,
      "--", "/usr/bin/env", ...Object.entries(env).map(([k, v]) => `${k}=${v}`), host, "serve", "--chat", this.o.chat, ...(cwd ? ["--cwd", cwd] : []),
      ...(machine ? [] : ["--state-dir", stateDir(), "--app-home", appHome()]),
      ...(session ? ["--session", session] : []),
      // Pi's command and arguments (readConfig).
      ...(pi.command ? ["--pi", pi.command] : []),
      ...(pi.args.length ? ["--", ...pi.args] : []),
    ];
    let address;
    try {
      address = JSON.parse(await hcOutput(...args)).address;
    } catch (e) {
      this.o.log?.(`hc run host: ${message(e)}`);
      this.failStart(startError(e, cwd), cx);
      return;
    }
    this.o.log?.(`hc run host: ${address}`);
    this.started = { address, at: Date.now() };
  }

  req(op, args = {}, { timeout = 30000 } = {}) {
    const link = this.link;
    if (!link || this.status !== "connected") return Promise.reject(new NotTaken("not connected to the host"));
    const id = `m${this.nextId++}`;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, op, deadline: Date.now() + timeout });
      link.send({ t: "req", id, op, ...args }).catch((e) => {
        this.pending.delete(id);
        reject(e);
      });
    });
  }

  failPending(why) {
    for (const [, p] of this.pending) p.reject(new Error(why));
    this.pending.clear();
  }

  resync() {
    this.link?.close();
  }

  close() {
    this.closed = true;
    this.deadlines?.cancel();
    this.resync();
  }
}
