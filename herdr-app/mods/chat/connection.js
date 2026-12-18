import { appHome, readTextFile, terminals } from "herdr";
import { openLink } from "./transport.js";
import { MOD, hcOutput, message } from "./util.js";

export const stateDir = () => `${appHome()}/data/pi-chat`;
export const registryPath = (chat) => `${stateDir()}/chats/${chat}.json`;

async function readJson(path) {
  try {
    return JSON.parse((await readTextFile(path)) ?? "{}") ?? {};
  } catch {
    return {};
  }
}

/** Where the person's settings live (README "Configuration"); install never writes it. */
export const settingsPath = () => `${stateDir()}/settings.json`;

/**
 * What install wrote (mods/pi-chat/config.json: the host, node and pi) with the
 * person's settings over it. Pi's (`pi`): {command, args, env, tui}, `tui` an
 * argv or null.
 */
export async function readConfig() {
  const cfg = await readJson(`${appHome()}/mods/${MOD}/config.json`);
  const mine = await readJson(settingsPath());
  const list = (v) => (Array.isArray(v) ? v.map(String) : typeof v === "string" && v ? [v] : null);
  const a = mine.pi && typeof mine.pi === "object" ? mine.pi : {};
  const pi = {
    command: typeof a.command === "string" && a.command ? a.command : typeof cfg.pi === "string" ? cfg.pi : null,
    args: list(a.args) ?? [],
    env: { ...(mine.env ?? {}), ...(a.env ?? {}) },
    tui: list(a.tui),
  };
  // With `"cost": false` the chat hides the cost, in the footer and for each run (README "Configuration").
  return { host: cfg.host ?? null, node: cfg.node ?? null, version: cfg.version ?? null, build: cfg.build ?? null, installedAt: cfg.installedAt ?? null, showCost: mine.cost !== false, pi };
}

export async function readRegistry(chat) {
  try {
    const text = await readTextFile(registryPath(chat));
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

// Whether a terminal runs a host. After herdr-core restarts, it brings a kept
// terminal back as a login shell with the same labels: that shell is no host.
// It also starts such a shell about 2 s after a crash or a signal from outside
// ended a host. Until then, the terminal has the signal and the host's output.
const HOST_BIN = /herdr-chat-host\b/;

export function runsHost(t) {
  return !t.signal && (!Array.isArray(t.argv) || t.argv.some((a) => HOST_BIN.test(a)));
}

// The chat's host: the live terminal its registry names (`terminal`), still
// labelled with the chat (a core restart reuses addresses). A chat has one host
// (host/claim.ts), and only that host writes the registry, so a terminal that
// only carries the chat's label (one that is starting or refusing) is not it.
export function registeredHost(entry) {
  const a = entry?.terminal;
  return (a && terminals().find((t) => t.address === a && t.state === "live" && runsHost(t) && t.labels?.["pi-chat.chat"] === entry.chat)) || null;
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

const BACKOFF = [250, 500, 1000, 2000, 2000];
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
  // opts: {chat, cwd, place: () => ({space, tab}) | null (a host starts only once the chat's tab is known), session, hostEnv, onRecord(rec, cx), onChange(cx), log}
  constructor(opts) {
    this.o = opts;
    this.status = "connecting"; // connecting | starting | connected | reconnecting | stopped | failed
    this.error = null;
    this.link = null;
    this.pending = new Map();
    this.nextId = 1;
    this.closed = false;
    this.attempt = 0;
    this.entry = null; // the chat's registry entry as of the last connection attempt (hostTerminal)
    this.started = null; // {address, at}: the host this connection started, until the chat connects or the start fails
    this.failure = null; // why that start failed, for the person, until Retry (restart) or until the chat connects
    this.welcome = null;
    this.connects = 0;
    // Start a host when none runs: on open, and after Restart. Once a host
    // answered, its going away shows "host stopped" instead (main.js).
    this.autoStart = true;
  }

  // Start a host when none runs (after Restart, or the old host of a replacement ended).
  // A start already under way is not reset: no second host starts beside it.
  restart() {
    this.failure = null;
    this.autoStart = true;
    this.attempt = 0;
  }

  /** The chat's host terminal (the registry's, as of the last connection attempt), while it runs; null otherwise. */
  hostTerminal() {
    return registeredHost(this.entry);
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
        // Without --lines, hc gives only what the terminal's screen shows, and that can be a few rows.
        if (t.state !== "live" || t.signal) out = (await hcOutput("read", address, "--lines", String(LAST_LINES))).trim();
      } catch (e) {
        if (age <= START_MAX) return null; // the next attempt asks hc again
        return `The chat can't find out what happened to its host: ${message(e)}`;
      }
    }
    if (runs(t)) return age > START_MAX ? `The chat's host didn't start in ${START_MAX / 1000} s` : null;
    if (t.exit_code === EXIT_CHAT_TAKEN && age < TAKEN_GRACE) return null;
    let how = `code ${t.exit_code}`;
    if (t.signal) how = `signal ${t.signal}`;
    else if (t.state === "live") how = "crashed or killed"; // a shell is there already (runsHost)
    if (t.reason === "killed") how = "killed"; // by `hc kill`, after which the exit code can be 0
    this.o.log?.(`host ${address} ended before the chat connected (${how}): ${out}`);
    const printed = out.split("\n").slice(-LAST_LINES).join("\n");
    if (t.exit_code === EXIT_CHAT_TAKEN) return `Another host has this chat but doesn't answer. End that host, then click Retry.\n${printed}`;
    return `The chat's host failed to start (${how})${printed && `:\n${printed}`}`;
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
        await cx.sleep(this.startingUp() ? 100 : BACKOFF[Math.min(this.attempt++, BACKOFF.length - 1)]);
      }
    });
    // Requests nobody answered within their time: fail them, keep the loop.
    // The error doesn't name the request: whoever shows it adds the name.
    cx.timer.every(1000, () => {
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
  async once(cx) {
    const entry = await readRegistry(this.o.chat);
    this.entry = entry;
    if (!entry?.port || !entry?.pid) {
      await this.ensureHost(cx, entry);
      return;
    }
    let link;
    try {
      link = await openLink(entry);
    } catch (e) {
      await this.ensureHost(cx, entry);
      return;
    }
    this.link = link;
    try {
      await link.send({ t: "hello", v: 2, token: entry.token, client: "mod", deltas: true });
      let welcomed = false;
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
          if (rec.t === "welcome") {
            welcomed = true;
            this.welcome = rec;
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
        if (recs.length) this.o.onFlush?.(cx);
      }
      if (!welcomed) {
        // A wrong token (a newer host wrote the registry) closes without a reply.
        this.o.log?.("closed before welcome");
      }
    } finally {
      this.link = null;
      link.close();
      if (!this.closed) this.set("reconnecting", null, cx);
    }
  }

  // No host answered: start one, unless the registry's host still runs (it may
  // be starting, or between clients) or the one we started may not be in yet.
  // Two starts at once can still happen (two windows on one core): the host
  // refuses to be a chat's second (host/claim.ts), so this only saves a process.
  async ensureHost(cx, entry) {
    // A start that failed stays failed (its error shown) until Retry (restart) or until the chat connects.
    const error = this.failure ?? (this.started && !this.hostTerminal() ? await this.checkStart() : null);
    if (error) {
      this.failStart(error, cx);
      return;
    }
    if (this.hostTerminal() || this.started) {
      this.set(this.connects ? "reconnecting" : "starting", null, cx);
      return;
    }
    if (!this.autoStart) {
      this.set("stopped", "The chat's host stopped", cx);
      return;
    }
    const place = this.o.place?.();
    if (!place) {
      this.set("connecting", "waiting for the chat's tab", cx);
      return;
    }
    this.set("starting", null, cx);
    const cfg = await readConfig();
    const { host, pi } = cfg;
    if (!host) {
      this.failStart(`mods/${MOD}/config.json has no "host"`, cx);
      return;
    }
    const env = { ...pi.env, ...(this.o.hostEnv ?? {}) };
    if (cfg.node) env.HERDR_CHAT_NODE = cfg.node;
    const session = this.o.session ?? entry?.sessionFile ?? null;
    const args = [
      // No --name: the registry and the pi-chat.chat label identify it, and
      // Herdr's toasts then show the title the host sets (OSC 0). No herdr.*
      // labels yet: the app would adopt it as a visible pane. The chat adds
      // its pane, hidden, to the layout document, then labels it (main.js
      // keepHostHidden). --keep: the core keeps it, as adoption would.
      "run", "--bg", "--json", "--keep", "--no-parent", "--cwd", this.o.cwd,
      "--label", `pi-chat.chat=${this.o.chat}`,
      "--", "/usr/bin/env", ...Object.entries(env).map(([k, v]) => `${k}=${v}`), host, "serve", "--chat", this.o.chat, "--cwd", this.o.cwd, "--state-dir", stateDir(), "--app-home", appHome(),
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
      this.failStart(startError(e, this.o.cwd), cx);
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
    this.resync();
  }
}
