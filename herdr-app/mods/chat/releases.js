// A new release of pi-chat (README "Updates"): the chat looks for it, offers it in its bar and installs it for the
// chat's server. After the install, update.js restarts the chat.
//
// The install copies new mods into the running app, and the app then reloads this code. So the installer runs in the
// background, and what the chats have to remember is in two shared values, which outlive the reload:
//
// - RELEASE, what the last look found: {at, ok, version, commitAt}.
// - INSTALL: {running, ended}. The install under way is `running`, {at, server, version, by} or null. The last install
//   of each server is in `ended`, {at, version, error, by}. In both, `by` is the chat that restarts after
//   the install because its button started it. It is null if the setting started the install, or once the click is used up.
//
// The installer writes its output into a file, whose last line says how it ended.

import { appHome, exec, notify, readTextFile, setShared, shared } from "herdr";
import * as fs from "fs/promises";
import { readConfig } from "./connection.js";
import { findServer } from "./forward.js";
import { MOD, message, stateDir } from "./util.js";

const RELEASE = "pi-chat.release";
const INSTALL = "pi-chat.install";

const LOOK_EVERY = 24 * 3600_000; // for all chats together
const LOOK_AGAIN = 3600_000; // after a look that failed, as when the Mac is offline
const POLL = 1000; // between two looks at the installer's output
const INSTALL_MAX = 30 * 60_000; // an install without an end by then has failed, as when the Mac was shut down

const logPath = () => `${stateDir()}/install.log`;

// The tests name servers of their own (PI_CHAT_RELEASES is for install.sh).
const LOOK = 'exec curl -fsSL --max-time 20 "${PI_CHAT_API:-https://api.github.com/repos/ainvil/pi-chat}/releases/latest"';
// Runs the install.sh of release $3 in the background, with the options that follow, and writes "exit <$2> <code>" at
// the end of the file $1. The script is read as a whole first, so a download that breaks off runs nothing.
const RUN = `log=$1 id=$2 version=$3
shift 3
: >"$log" || exit
{
  script=$(curl -fsSL "\${PI_CHAT_RAW:-https://raw.githubusercontent.com/ainvil/pi-chat}/v$version/install.sh") &&
    sh -c "$script" install.sh --version "$version" "$@"
  echo "exit $id $?"
} >>"$log" 2>&1 </dev/null &`;

/** Whether version `a`, such as "0.1.10", is later than `b`. */
export function newer(a, b) {
  const x = a.split(".").map(Number), y = b.split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  }
  return false;
}

/**
 * Whether to offer the release {version, commitAt}. The argument `cfg` is the server's install (config.json), and `mods` the
 * version of the mods on this computer, or null if they don't come from a release. The two can differ: several
 * Macs can use one server, and each install changes only one Mac.
 */
export function offers(release, cfg, mods) {
  if (!release?.version || !cfg) return false;
  // A build of main has no version. It has every commit up to its install, so only a later commit is new to it.
  if (!cfg.version) return Boolean(cfg.installedAt) && release.commitAt > cfg.installedAt;
  if (newer(release.version, cfg.version)) return true;
  return release.version === cfg.version && Boolean(mods) && newer(release.version, mods);
}

/** What the installer said, without the lines about its progress. An error of ssh or pi comes before the installer's own. */
function said(log) {
  return log.split("\n").map((l) => l.trim()).filter((l) => l && !/^(exit \d+ \d+$|(Downloading|Installing|Installed) )/.test(l))
    .slice(-6).map((l) => l.replace(/^install: /, "")).join(" ");
}

/** @returns {{at: number, ok: boolean, version?: string, commitAt?: number} | null} */
const lastLook = () => /** @type {any} */ (shared(RELEASE)) ?? null;
/** @returns {{running: {at: number, server: string, version: string, by: string | null} | null, ended: Record<string, {at: number, version: string, error: string | null, by: string | null}>}} */
const installs = () => ({ running: null, ended: {}, .../** @type {any} */ (shared(INSTALL)) });

export class Releases {
  /** The view's log, its chat, and a function that gives the chat's machine (null: this computer). */
  constructor({ log, chat, machine }) {
    this.log = log;
    this.chat = chat;
    this.machine = machine;
    this.mods = null; // the version of the mods here, or null
    this.polledAt = 0;
    this.polling = false;
    this.known = null; // the end of the last install that this chat has seen
  }

  async load() {
    const text = (await readTextFile(`${appHome()}/mods/${MOD}/VERSION`).catch(() => null))?.trim();
    this.mods = text && /^\d+(\.\d+)*$/.test(text) ? text : null;
  }

  /** The install under way for this chat's server, or null. */
  running() {
    const { running } = installs();
    return running?.server === this.machine() ? running : null;
  }

  /** How the last install for this chat's server ended, or null. */
  ended() {
    return installs().ended[this.machine()] ?? null;
  }

  /** The version to offer in this chat, or null. */
  offer(cfg) {
    const release = lastLook();
    return this.machine() && cfg && cfg.updates !== "off" && offers(release, cfg, this.mods) ? release.version : null;
  }

  /**
   * Looks for a release if it's time, and starts an install if the setting says so. Returns whether an install for
   * this chat's server has ended since the last tick.
   */
  tick(cfg, cx) {
    if (!this.machine() || !cfg) return false;
    if (installs().running) this.poll(cx);
    const { at = 0, ok = true } = lastLook() ?? {};
    if (cfg.updates !== "off" && Date.now() - at >= (ok ? LOOK_EVERY : LOOK_AGAIN)) {
      setShared(RELEASE, { ...lastLook(), at: Date.now(), ok: false }); // (before the task starts, so that no other chat looks too)
      cx.spawn(() => this.look());
    }
    const version = this.offer(cfg);
    // (One try per release: after a failure, the bar has the button.)
    if (cfg.updates === "auto" && version && this.ended()?.version !== version) this.install(cfg, null, cx);
    const before = this.known;
    this.known = this.ended()?.at ?? null;
    return this.known !== before;
  }

  async look() {
    try {
      const r = await exec("/bin/sh", ["-c", LOOK]);
      if (r.code !== 0) throw new Error(r.stderr.trim() || `curl failed with exit code ${r.code}`);
      const { tag_name: tag, created_at: created } = JSON.parse(r.stdout);
      const version = /^v(\d+(?:\.\d+)*)$/.exec(tag)?.[1];
      if (!version) throw new Error(`no version in the tag ${tag}`);
      // (GitHub's `created_at` is the date of the release's commit. The release itself is published later.)
      setShared(RELEASE, { at: Date.now(), ok: true, version, commitAt: Date.parse(created) });
    } catch (e) {
      this.log(`couldn't look for a release: ${message(e)}`);
    }
  }

  /** Installs the offered release for this chat's server. The argument `by` is the chat whose button was clicked, or null. */
  install(cfg, by, cx) {
    const version = this.offer(cfg);
    const server = this.machine();
    // (One at a time, also for two servers: each install writes the same mods.)
    if (!version || installs().running) return;
    const at = Date.now();
    setShared(INSTALL, { ...installs(), running: { at, server, version, by } });
    this.log(`installing pi-chat ${version} for ${server}`);
    cx.spawn(async () => {
      try {
        // Another Mac may have installed a newer pi-chat since this chat read the server's config.json.
        if (!this.offer(await readConfig(server))) {
          setShared(INSTALL, { ...installs(), running: null });
          this.known = undefined; // the next tick says to read it again
          return;
        }
        const { target } = await findServer(server);
        await fs.mkdir(stateDir(), { recursive: true });
        const r = await exec("/bin/sh", ["-c", `export HERDR_APP_HOME="$0"\n${RUN}`, appHome(), logPath(), String(at), version, ...cfg.installOptions, target]);
        if (r.code !== 0) throw new Error(r.stderr.trim() || `sh failed with exit code ${r.code}`);
      } catch (e) {
        this.end(at, message(e));
      }
    });
  }

  /** Looks at the installer's output now and then, until its last line is there. */
  poll(cx) {
    if (this.polling || Date.now() - this.polledAt < POLL) return;
    this.polling = true;
    this.polledAt = Date.now();
    cx.spawn(async () => {
      try {
        const { running } = installs();
        if (!running) return;
        const log = (await readTextFile(logPath())) ?? "";
        const code = new RegExp(`^exit ${running.at} (\\d+)$`, "m").exec(log)?.[1];
        if (code === "0") {
          this.end(running.at, null, said(log));
        } else if (code) this.end(running.at, said(log) || "The installer didn't say why.");
        else if (Date.now() - running.at > INSTALL_MAX) this.end(running.at, "The installer didn't finish.");
      } catch (e) {
        this.log(`can't read the installer's output: ${message(e)}`);
      } finally {
        this.polling = false;
      }
    });
  }

  /** The install that started `at` has ended: `error` says why it failed, or is null. A `warning` goes to a notice of the app. */
  end(at, error, warning = "") {
    const { running, ended } = installs();
    if (running?.at !== at) return; // another chat saw it first
    const { server, version, by } = running;
    this.log(`install of pi-chat ${version} for ${server}: ${error ?? "done"}`);
    setShared(INSTALL, { running: null, ended: { ...ended, [server]: { at, version, error, by } } });
    if (warning) notify({ title: `Installed pi-chat ${version} for ${server}`, body: warning, level: "warning" });
  }

  /** Whether this chat's own button installed the version that the server now has, so the chat restarts without another click. */
  asked(cfg) {
    const e = this.ended();
    return Boolean(e && !e.error && e.by === this.chat && cfg?.version === e.version);
  }

  /** The chat restarts, or has nothing to restart for, so the click is used up. */
  used() {
    const { running, ended } = installs();
    const e = this.ended();
    if (e?.by === this.chat) setShared(INSTALL, { running, ended: { ...ended, [this.machine()]: { ...e, by: null } } });
  }

  /** The bar while an install runs: {text, button} or null. */
  progress() {
    const running = this.running();
    return running ? { text: `Installing pi-chat ${running.version}…`, button: null } : null;
  }

  /** The bar for a release: {text, button} or null. */
  bar(cfg) {
    const version = this.offer(cfg);
    if (!version) return null;
    const { running } = installs();
    if (running) return { text: `Installing pi-chat ${running.version} for ${running.server}. This chat's server can follow after that.`, button: null };
    const e = this.ended();
    if (e?.version === version && e.error) return { text: `Couldn't install pi-chat ${version}. ${e.error}`, button: "Try again", failed: true };
    return { text: `pi-chat ${version} is available.`, button: "Update" };
  }

  dump(cfg) {
    return { release: lastLook(), mods: this.mods, offer: this.offer(cfg), running: this.running(), ended: this.ended(), setting: cfg?.updates ?? null };
  }
}
