// The mod `pi-chat` in the app: it finds the release that a chat's host runs, and shows the chat view of that release.
//
// The views are in the hidden folder .views/<release>/ of this mod, each a copy of herdr-app/mods/chat of its release
// (bin/copy-view). Herdr lets a mod import only files of its own folder, and doesn't load the mod again when a hidden folder
// gets a new file. So a view can come while other chats are open.
//
// The view is a view inside this one (`cx.new`). Herdr ends its timers, tasks and calls when the launcher releases it.
//
// The launcher meets hosts and views of every later and earlier release since it exists. What it uses has to stay as it is
// (docs/dev/protocol.md "What the launcher uses"):
//
// - on the chat's machine: the registry entry (`pid`, `terminal`, `release`, `working`) and config.json (`host`, `release`);
// - of a view: main.js with a View as its default export, close(cx), and init({launcher}, cx), where `launcher` has
//     release              the release of the view, which is also the name of its folder;
//     load                 the number of this load of the mod: it grows when the app loads the mod again;
//     state                what the view before it passed to changeTo(), or null;
//     attach(view)         the view calls it first;
//     changeTo(release, state)  the chat's host runs another release (null: from before the launcher);
// - the prop `release` of an overlay that a view opens, with the release of that view.

import { View, div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { appHome, exec, hc, machines, panes, props, readTextFile, terminals, theme, writeTextFile } from "herdr";

const MOD = "pi-chat";
const LOADS = Symbol.for("pi-chat.loads");
const LOAD = (globalThis[LOADS] = (globalThis[LOADS] ?? 0) + 1);

const LOOK = 100; // ms between two looks for the chat's pane, which reaches the layout document a moment after the tab opens
const LOOK_LATER = 1000; // ms between two looks once the chat has said that it waits (SLOW)
const POLL = 250; // ms between two looks at whether there is something to do
const AGAIN = 3000; // ms until the launcher looks again after a failure that can pass by itself
const SLOW = 2000; // ms after which the chat says what it waits for
const GUESS_AFTER = 3; // failed reads of this computer's layout document, until the launcher goes on without it
const END_MAX = 8000; // ms that an old host gets to end
const DOWNLOAD_MAX = 10 * 60_000;
const KEEP_DAYS = 30; // a view that no chat has shown for so long goes
const DAY = 24 * 3600_000;
const TIDY_AFTER = 3600_000; // by then, the other open chats have marked their views

const message = (e) => String(e?.message ?? e ?? "error");
const quote = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;
const machineOf = (id) => (String(id ?? "").includes("/") ? String(id).split("/")[0] : null);
const views = () => `${appHome()}/mods/${MOD}/.views`;

// The release comes from a file on the server, and names a folder here and a download. So nothing else passes.
const isDownload = (release) => /^\d+(\.\d+)*$/.test(release);
const isRelease = (release) => typeof release === "string" && (isDownload(release) || /^main-[0-9a-f]+$/.test(release) || release === "checkout");

/** Something that the person has to do. The launcher looks again by itself unless `buttons` are there: [label, what a click does]. */
class Stop extends Error {
  constructor(text, buttons = []) {
    super(text);
    this.buttons = buttons;
  }
}

/** The layout document of `machine` (null: this computer). */
async function readDoc(machine) {
  const lines = [
    { jsonrpc: "2.0", id: 1, method: "hello", params: { generation: 1 } },
    { jsonrpc: "2.0", id: 2, method: "doc.get", params: { name: "herdr-app", ...(machine ? { on: machine } : {}) } },
  ].map((x) => quote(JSON.stringify(x)));
  const r = await exec("/bin/sh", ["-c", `printf '%s\\n' ${lines.join(" ")} | hc connect`]);
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || `hc connect: exit ${r.code}`);
  const answer = r.stdout.split("\n").filter((l) => l.startsWith("{")).map((l) => JSON.parse(l)).find((x) => x.id === 2);
  if (!answer || answer.error) throw new Error(answer?.error?.message ?? "hc connect gave no answer");
  return answer.result?.value ?? null;
}

const holds = (node, chat) => (node?.content?.mod === MOD && node.content.props?.chat === chat) || (node?.children ?? []).some((n) => holds(n, chat));

async function readJson(path, machine) {
  const text = await (machine ? readTextFile(path, { on: machine }) : readTextFile(path));
  return text ? JSON.parse(text) : null;
}

export default class Launcher extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.chat = p.chat ?? null;
    this.release = null; // the release of the view that shows
    this.entity = null; // that view, as a child of this one
    this.view = null; // and the view itself
    this.text = null; // what the chat says while no view shows
    this.buttons = [];
    this.next = null; // what the view or a button asked for: {release?, state?, restart?}: `restart` is the {entry, machine} of a host to end first
    this.failedReads = 0;
    cx.spawn((cx) => this.run(p.release ?? null, cx));
  }

  async close(cx) {
    await this.view?.close(cx);
  }

  async run(release, cx) {
    let job = { release, state: null };
    for (;;) {
      try {
        if (job.restart) await this.endHost(job.restart, cx);
        await this.show(job.release ?? (await this.find(cx)), job.state, cx);
        job = await this.asked(cx);
      } catch (e) {
        const buttons = e instanceof Stop ? e.buttons : [];
        if (!(e instanceof Stop)) console.log(`pi-chat launcher, chat ${this.chat}, release ${job.release}: ${e?.stack ?? e}`);
        this.say(message(e), buttons, cx);
        const failed = job;
        job = await this.asked(cx, buttons.length ? Infinity : AGAIN) ?? { ...failed, restart: null };
      }
    }
  }

  /**
   * What the view or a button asks for next, or null after `max` ms. It is polled: a promise that the view resolves would make
   * Herdr count what the launcher does from then on as the view's, and end it with the view.
   */
  async asked(cx, max = Infinity) {
    for (const until = Date.now() + max; !this.next && Date.now() < until; ) await cx.sleep(POLL);
    const next = this.next;
    this.next = null;
    return next;
  }

  say(text, buttons, cx) {
    this.text = text;
    this.buttons = buttons;
    cx.notify();
    this.dump();
  }

  // For the app tests, next to the view's own dump (herdr-app/mods/chat/debug.js).
  async dump() {
    if (!this.chat) return;
    try {
      const dir = `${appHome()}/data/${MOD}/debug`;
      if ((await readTextFile(`${dir}/enabled`)) === null) return;
      const path = `${dir}/launcher-${this.chat}.json`;
      const { release, text } = this;
      await writeTextFile(path, JSON.stringify({ release, text, buttons: this.buttons.map(([label]) => label) }), await readTextFile(path));
    } catch {} // (two at once: the next one writes it)
  }

  // ---- which release ------------------------------------------------------------------------------------------------

  /** The machine of the chat's space: null for this computer. Its pane is in the layout document of that machine. */
  async findMachine(cx) {
    for (const start = Date.now(); ; await cx.sleep(Date.now() - start > SLOW ? LOOK_LATER : LOOK)) {
      const servers = (machines() ?? []).filter((m) => m.name && m.layout === "ready").map((m) => m.name);
      for (const machine of [null, ...servers]) {
        try {
          const doc = await readDoc(machine);
          if ((doc?.spaces ?? []).some((s) => (s.tabs ?? []).some((t) => holds(t.root, this.chat)))) return machine;
        } catch (e) {
          // Without this computer's document, the chat goes on if all chats are on one machine.
          if (machine !== null || ++this.failedReads < GUESS_AFTER) continue;
          const found = new Set(panes().filter((x) => x.mod === MOD).map((x) => machineOf(x.pane)));
          if (found.size === 1) return [...found][0];
          throw new Error(`The chat can't read Herdr's layout: ${message(e)}`);
        }
      }
      if (!this.text && Date.now() - start > SLOW) this.say("Looking for this chat… If it is on a server, Herdr may still be connecting to it.", [], cx);
    }
  }

  /** The release whose view the chat needs: its host's, or for a chat without a host the one that is installed on its machine. */
  async find(cx) {
    const machine = await this.findMachine(cx);
    const state = machine ? ".local/state/pi-chat" : `${appHome()}/data/${MOD}`;
    let entry, config;
    try {
      entry = await readJson(`${state}/chats/${this.chat}.json`, machine);
      config = await readJson(machine ? `${state}/config.json` : `${appHome()}/mods/${MOD}/config.json`, machine);
    } catch (e) {
      throw new Error(`The chat can't read its files${machine ? ` on ${machine}` : ""}: ${message(e)}`);
    }
    const installed = config?.release ?? null;
    // (A host that crashed leaves its entry as it was. If the app lists its terminal only later, the view of the installed
    // release finds the host, and changeTo() comes back to this one.)
    const host = entry?.pid ? this.hostOf(entry, machine) : null;
    const loses = host && [
      entry.working && " Pi is working, and a restart stops that.",
      terminals().some((t) => t.state === "live" && t.parent === host) && " Programs that Pi started, such as subagents, still run, and a restart loses their reports.",
    ].filter(Boolean).join("");
    const restart = { release: installed, restart: { entry, machine } };
    if (host && isRelease(entry.release)) {
      if (await this.has(entry.release) || isDownload(entry.release)) return entry.release;
      throw this.lacks(entry.release, machine, installed !== entry.release && isRelease(installed) ? { restart, loses } : null);
    }
    if (!config?.host) throw new Stop(`${machine ?? "This computer"} has no pi-chat. ${await this.installText(machine)}`);
    if (!isRelease(installed)) throw new Stop(`The pi-chat on ${machine ?? "this computer"} is too old for this computer's. ${await this.installText(machine)}`);
    if (host) {
      throw new Stop(`This chat's host runs an older pi-chat, from before this computer's. Restart it to go on; the conversation stays.${loses}`, [["Restart", restart]]);
    }
    if (await this.has(installed) || isDownload(installed)) return installed;
    throw this.lacks(installed, machine, null);
  }

  /**
   * This computer lacks the view of a build that GitHub doesn't have. The command brings the view of the newest build of main.
   * A chat on an earlier build needs a restart, which `other` offers: {restart (what the button asks for), loses}.
   */
  lacks(release, machine, other) {
    const text = `This computer lacks the chat view of pi-chat ${release}, and there is no download for it. `
      + `Run bin/install --main ${machine ? `with the SSH address of ${machine} ` : ""}in a checkout of pi-chat on this computer.`;
    // (Without a restart, the launcher looks again by itself.)
    return other ? new Stop(`${text} Or restart the chat on the installed pi-chat; the conversation stays.${other.loses}`, [["Restart", other.restart], ["Try again", {}]]) : new Stop(text);
  }

  async installText(machine) {
    if (!machine) return "Open a space on a server and start the chat there.";
    let address = `<SSH address of ${machine}>`;
    try {
      const list = JSON.parse((await hc(["machine", "ls", "--json"])).stdout).machines;
      address = list.find((m) => m.name === machine)?.target ?? address;
    } catch {}
    return `To install it, run this on your computer: curl -fsSL https://raw.githubusercontent.com/ainvil/pi-chat/main/install.sh | sh -s -- ${address}`;
  }

  /** The terminal in which the chat's host runs, by its registry entry, or null. */
  hostOf({ terminal }, machine) {
    const address = terminal && (machine ? `${machine}/${terminal}` : terminal);
    // The terminal's address can belong to another program after herdr-core restarted.
    return terminals().some((t) => t.address === address && t.state === "live" && t.labels?.["pi-chat.chat"] === this.chat) ? address : null;
  }

  /** Ends the chat's host. The view then starts a new one on the same session, which the registry names. */
  async endHost({ entry, machine }, cx) {
    const address = this.hostOf(entry, machine);
    if (!address) return;
    this.say("Restarting the chat…", [], cx);
    const r = await hc(["kill", address]);
    if (r.code !== 0 && this.hostOf(entry, machine)) throw new Stop(`The chat can't end its old host: ${(r.stderr || r.stdout).trim()}`, [["Try again", {}]]);
    for (const until = Date.now() + END_MAX; this.hostOf(entry, machine); await cx.sleep(LOOK)) {
      if (Date.now() > until) throw new Stop("The chat's old host doesn't end.", [["Try again", {}]]);
    }
  }

  // ---- the views ----------------------------------------------------------------------------------------------------

  async has(release) {
    return (await readTextFile(`${views()}/${release}/main.js`)) !== null;
  }

  /** Shows the view of `release` in place of the one that shows now. */
  async show(release, state, cx) {
    this.entity?.release();
    this.entity = this.view = this.release = null;
    if (!isRelease(release)) return this.show(await this.find(cx), state, cx);
    if (!(await this.has(release))) await this.download(release, state, cx);
    const { default: ChatView } = await import(`./.views/${release}/main.js`);
    this.entity = cx.new(ChatView, { launcher: {
      release, load: LOAD, state,
      attach: (view) => void (this.view = view),
      changeTo: (release, state) => void (this.next = { release, state }),
    } });
    this.release = release;
    this.say(null, [], cx);
    if (this.chat) this.keep(release, cx);
  }

  /** Downloads the view of a release from GitHub, never from the server: a mod can run programs on this computer. */
  async download(release, state, cx) {
    if (!isDownload(release)) throw this.lacks(release, null, null);
    this.say(`Downloading the chat view of pi-chat ${release}…`, [], cx);
    // The script checks the download against the release's checksums.
    const r = await exec("/bin/sh", [`${appHome()}/mods/${MOD}/install.sh`, "--version", release, "--view", appHome()], { timeout: DOWNLOAD_MAX })
      .catch((e) => ({ code: 1, stdout: "", stderr: message(e) }));
    if (r.code === 0 && (await this.has(release))) return;
    const why = (r.stderr || r.stdout).trim().split("\n").slice(-4).join(" ").replace(/\binstall: /g, "").replace(/ Nothing was changed\.$/, "");
    throw new Stop(`Couldn't get the chat view of pi-chat ${release}. ${why}`, [["Try again", { release, state }]]);
  }

  /** Marks the view as in use now and then, and removes those that no chat has shown for a while. */
  keep(release, cx) {
    this.timers?.forEach((t) => t.cancel());
    const sh = (script) => exec("/bin/sh", ["-c", script, views(), release]).catch(() => {});
    const mark = () => sh('touch "$0/$1"');
    mark();
    this.timers = [
      cx.timer.every(DAY, mark),
      cx.timer.after(TIDY_AFTER, () => void sh(`find "$0" -mindepth 1 -maxdepth 1 -type d -mtime +${KEEP_DAYS} ! -name "$1" -exec rm -rf {} +`)),
    ];
  }

  render() {
    if (this.entity) return div().size_full().child(this.entity);
    const t = /** @type {Record<string, import("gpui-kit").Color>} */ (theme());
    if (!this.text) return div().size_full();
    const button = ([label, next], i) => h_flex().id(`launcher-${i}`).flex_none().h(28).px(12).items_center().rounded(6).cursor_pointer()
      .bg(i === 0 ? t.solid : t.raised).text_color(i === 0 ? t.solid_foreground : t.foreground).hover((x) => x.opacity(0.85))
      .on_click((_e, cx) => { this.say("One moment…", [], cx); this.next = next; }).child(label);
    return div().size_full().flex().flex_col().items_center().justify_center().gap(14).p(24).text_size(13).text_color(t.foreground)
      .child(div().max_w(560).child(this.text))
      .child(h_flex().gap(8).children(this.buttons.map(button)));
  }
}
