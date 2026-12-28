// A chat whose host is older than the install (protocol.md "v3.5: updates").
// A host keeps the code it started with; the mods reload at once. So after an
// install the chat compares its host (the welcome) with the install
// (config.json) and, once the person asks (its bar, /reload), restarts its host
// on the same session as soon as the chat is quiet.
// One try per install build: a host that comes back on another build is left.
// Before that, releases.js offers a new release and installs it.
//
// The view (main.js) owns one Updater and calls it from its tick, its welcome,
// /reload, the bar's button, its banner and its debug dump; replaceHost does
// the restart.

import { terminals } from "herdr";
import { readConfig } from "./connection.js";
import { Releases } from "./releases.js";

/**
 * Older than the install: other code, and started before the install (a host
 * started after it runs what is there; in a clone, edited code isn't an update
 * until it is installed). Two releases can have the same host code and another
 * chat view, which the chat gets with a host of the new release.
 */
export function older(host, cfg) {
  const differs = host?.build !== cfg?.build || (cfg?.release && host?.release !== cfg.release);
  return Boolean(cfg?.build && host && differs) && !(host.startedAt > Number(cfg.installedAt ?? 0));
}

/**
 * Nothing a restart would lose: no run, no open question, nothing queued (the host
 * holds the follow-ups in memory), and no live sub-agent of its own (their reports go
 * to this host's terminal, which a restart replaces). An agent that exited or failed
 * is quiet: the restart starts it again.
 */
export function quiet(s, hostAddress) {
  if (!["idle", "exited", "error"].includes(s.phase)) return false;
  if (s.dialog || s.dialogsPending) return false;
  if (s.queue?.steering?.length || s.queue?.followUp?.length) return false;
  return !hostAddress || !terminals().some((t) => t.state === "live" && t.parent === hostAddress);
}

export class Updater {
  /** The view's log, its chat, and a function that gives the chat's machine (null: this computer), whose install counts. */
  constructor({ log, chat = null, machine = () => null }) {
    this.log = log;
    this.machine = machine;
    this.releases = new Releases({ log, chat, machine });
    this.cfg = null; // config.json as of the last welcome
    this.wanted = false; // the person asked for this chat (its bar, /reload)
    this.triedFor = null; // the install build a restart was tried for
    this.updatingTo = null; // the version a restart is under way to (the note once the new host answers)
  }

  async load() {
    await this.releases.load();
    this.cfg = await readConfig(this.machine());
  }

  /** Looks for a release and follows an install (releases.js). After an install, the chat reads config.json again. */
  tick(welcome, cx) {
    if (this.releases.tick(this.cfg, cx)) {
      cx.spawn(async (cx) => {
        await this.load();
        cx.notify();
      });
    }
    if (this.releases.asked(this.cfg)) {
      if (this.canRestart(welcome)) this.wanted = true;
      else this.releases.used();
    }
  }

  /** The person clicked the button for a release. */
  install(cx) {
    this.releases.install(this.cfg, this.releases.chat, cx);
  }

  /** The one rule: this chat can restart onto the install. */
  canRestart(welcome) {
    return older(welcome?.host, this.cfg) && this.triedFor !== this.cfg.build;
  }

  want() {
    this.wanted = true;
  }

  /** "pi-chat 0.3.0", or a plain name when config.json has no version. */
  label() {
    return this.cfg?.version ? `pi-chat ${this.cfg.version}` : "the new pi-chat";
  }

  /**
   * Whether to restart now (the view then calls replaceHost). `host`: its terminal; `replacing`: a
   * replacement already under way.
   */
  due({ welcome, state, host, replacing }) {
    if (!this.canRestart(welcome) || replacing || !host) return false;
    if (!this.wanted || !quiet(state, host.address)) return false;
    this.log(`host ${host.address} runs ${welcome.host.build}, the install ${this.cfg.build}: restarting it`);
    this.triedFor = this.cfg.build;
    this.releases.used();
    this.updatingTo = this.label();
    return true;
  }

  /** A welcome: config.json again (a new install may have come); the note when it's the new host. Returns a flash text or null. */
  async onWelcome(rec, oldPid) {
    await this.load();
    if (!this.updatingTo || rec.host?.pid === oldPid) return null;
    const to = this.updatingTo;
    this.updatingTo = null;
    this.wanted = false;
    if (older(rec.host, this.cfg)) {
      this.log(`restarted, but the host says ${rec.host.build}, the install ${this.cfg?.build}`);
      return null;
    }
    return `Restarted on ${to}`;
  }

  /** The bar: {text, button, failed} or null. The button is [id, label, control], or null. */
  bar(welcome) {
    const progress = this.releases.progress();
    if (progress) return progress;
    if (!this.canRestart(welcome)) {
      const release = this.releases.bar(this.cfg);
      return release && { ...release, button: release.button && ["update-install", release.button, "update:install"] };
    }
    if (this.wanted) return { text: `${this.label()}: this chat restarts when Pi is done. The conversation stays.`, button: null };
    return { text: `${this.label()} is installed. This chat still runs the version from before. Restart it to update; the conversation stays.`, button: ["update-restart", "Restart", "update:restart"] };
  }

  dump(welcome) {
    return { outdated: older(welcome?.host, this.cfg), canRestart: this.canRestart(welcome), wanted: this.wanted, triedFor: this.triedFor,
      hostBuild: welcome?.host?.build ?? null, build: this.cfg?.build ?? null, releases: this.releases.dump(this.cfg) };
  }
}
