// new-chat: the "New chat with…" launcher, and the commands that open chats.
//
// As an overlay (`mod.open:new-chat`, the "open" key: cmd-i): the agents that are
// installed (Pi, Claude Code, Codex, Antigravity, omp, Devin: knownAgents; until it answers, its last
// answer, else every one), then Terminal. A new tab with the chat (mod chat, props {chat,
// cwd, provider}), or a shell, for the focused terminal's folder (else the space's). Keys:
// p / c / x / a / o / d / t pick (the launcher has no text field, so letters are always picks),
// 1–7 the rows as numbered on screen, ↑↓ move, Enter opens the selected one (the last
// choice, kept in <appHome>/data/herdr-chat/launcher.json), Esc closes. The dialog
// fits its rows. Its commands: `new-chat.pick:<id>` (a row on screen), `new-chat.enter`.
//
// As the layout's empty floating block (props {role: "commands"}): always on
// screen at no size, so it takes the commands a key or another mod runs while no
// launcher is open:
// - `new-chat.open`: the launcher (as mod.open:new-chat; again: closes it);
// - `new-chat.pi`, `new-chat.claude`, `new-chat.codex`, `new-chat.agy`, `new-chat.omp`, `new-chat.devin`: that agent's chat, in a new tab
//   (not in another machine's space or terminal: it says so); `new-chat.terminal`: a shell tab.

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { appHome, closeOverlay, focused, knownAgents, nextCommand, notify, props, readTextFile, run, setShared, shared, spaces, theme } from "herdr";
import * as fs from "fs/promises";
import { randomBytes, randomUUID } from "crypto";

// `n` random hex digits (chat's util.js has the same: mods can't import each other). Buffer.toString("hex") comes back empty in the app's runtime on Windows (Herdr 0.1.18):
// randomUUID there, else Math.random (ids, not secrets).
function hexId(n) {
  let s = "";
  try {
    s = randomBytes(Math.ceil(n / 2)).toString("hex");
  } catch {}
  if (s.length < n) try {
    s = randomUUID().replace(/-/g, "");
  } catch {}
  while (s.length < n) s += Math.random().toString(16).slice(2);
  return s.slice(0, n);
}

// Terminal last: 1/2/3 stay Pi/Claude Code/Codex while all three are installed.
const CHOICES = [
  { id: "pi", label: "Pi", icon: "pi", tint: true, letter: "p" },
  { id: "claude", label: "Claude Code", icon: "claude", letter: "c" },
  { id: "codex", label: "Codex", icon: "codex", letter: "x" },
  { id: "agy", label: "Antigravity", icon: "agy", letter: "a" },
  { id: "omp", label: "omp", icon: "omp", tint: true, letter: "o" },
  { id: "devin", label: "Devin", icon: "devin", tint: true, letter: "d" },
  { id: "terminal", label: "Terminal", icon: "terminal", tint: true, letter: "t", isTerminal: true },
];
const PREFS = () => `${appHome()}/data/herdr-chat/launcher.json`;
// knownAgents' last answer (agent id → installed), so a launcher opens with the right rows.
const INSTALLED_CACHE = "new-chat.installed";

const openChoice = (c) => (c.isTerminal ? openTerminal() : openChat(c.id));
const failTitle = (c) => (c?.isTerminal ? "New terminal" : "New chat");

async function rememberLast(id) {
  await fs.mkdir(`${appHome()}/data/herdr-chat`, { recursive: true });
  await fs.writeFile(PREFS(), JSON.stringify({ last: id }));
}

/** A shell in a new tab (the default shell, as Herdr's own new tab), in the focused terminal's folder (else the space's). */
async function openTerminal() {
  const f = focused();
  const space = spaces().find((s) => s.id === f?.space);
  const folder = f?.cwd || space?.folder || null;
  run("tab.new", { ...(space ? { space: space.id } : {}), ...(folder ? { folder } : {}) });
  await rememberLast("terminal");
}

/** A chat with `provider` in a new tab, in the focused terminal's folder (else the space's). */
async function openChat(provider) {
  const f = focused();
  const space = spaces().find((s) => s.id === f?.space);
  // Another machine's (`hc machine`) focused terminal or space: its folder is there, a chat's host would run here.
  // A focused layout block or window terminal (pane null) isn't the space's; Herdr's own mods tell it the same way.
  const [what, machine] = f?.pane === null ? ["This terminal", machineOf(f.terminal)] : ["This space", space?.machine ?? null];
  if (machine) throw new Error(`${what} is on ${machine}: chats run on this computer only.`);
  const cwd = f?.cwd || space?.folder || null;
  const chat = `c-${hexId(8)}`;
  run("tab.new", { name: provider, mod: "chat", props: { chat, provider, ...(cwd ? { cwd } : {}) } });
  await rememberLast(provider);
}

// Each toast this mod posts, also as a JSON line in <appHome>/data/herdr-chat/debug/new-chat-toasts.jsonl while
// debug/enabled exists (the E2E: the app keeps no list of its toasts). fs/promises has no append: one writer, in order.
let toastLog = Promise.resolve();
function toast(n) {
  notify(n);
  const dir = `${appHome()}/data/herdr-chat/debug`;
  const line = JSON.stringify({ title: n.title, body: n.body, level: n.level }) + "\n";
  toastLog = toastLog.then(async () => {
    if ((await readTextFile(`${dir}/enabled`)) === null) return;
    await fs.writeFile(`${dir}/new-chat-toasts.jsonl`, ((await readTextFile(`${dir}/new-chat-toasts.jsonl`)) ?? "") + line);
  }).catch(() => {});
}

// Herdr's names for the agents (knownAgents() keys: Claude Code is claude-code, Antigravity antigravity, omp omp or
// oh-my-pi, Devin devin) → ours: every agent of CHOICES, for the launcher's installed check.
const HERDR_AGENTS = { pi: "pi", claude: "claude", "claude-code": "claude", codex: "codex", agy: "agy", antigravity: "agy", omp: "omp", "oh-my-pi": "omp", devin: "devin" };

/** The machine of another computer's terminal address ("box" for "box/t7"), null for one of this computer's
 *  (hc addresses this computer's terminals by bare ID). */
export function machineOf(address) {
  const s = String(address ?? ""), at = s.indexOf("/");
  return at > 0 ? s.slice(0, at) : null;
}

// The floating block: commands only, nothing drawn.
class Commands {
  constructor(cx) {
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        const choice = CHOICES.find((x) => x.id === c);
        try {
          if (c === "open") run("mod.open", { name: "new-chat" });
          else if (choice) await openChoice(choice);
        } catch (e) {
          toast({ title: failTitle(choice), body: String(e?.message ?? e), level: "error" });
        }
      }
    });
  }
}

export default class NewChat extends View {
  init(_props, cx) {
    if (props()?.role === "commands") { this.commands = new Commands(cx); return; }
    this.picked = null; // the row the person moved to with ↑↓ (an id), else null
    this.last = null; // the last choice (launcher.json)
    this.done = false;
    const cached = shared(INSTALLED_CACHE);
    this.installed = cached && typeof cached === "object" && !Array.isArray(cached) ? cached : null; // agent id → installed (knownAgents), null until known
    this.handle = cx.focus_handle();
    cx.spawn(async (cx) => {
      try {
        this.last = JSON.parse((await readTextFile(PREFS())) ?? "{}").last ?? null;
      } catch {}
      this.handle.focus();
      cx.notify();
    });
    cx.spawn(async (cx) => {
      try {
        const known = await knownAgents();
        this.installed = Object.fromEntries(CHOICES.filter((c) => !c.isTerminal)
          .map((c) => [c.id, known.find((a) => HERDR_AGENTS[a.key] === c.id)?.installed !== false]));
        setShared(INSTALLED_CACHE, this.installed);
      } catch {}
      cx.notify();
    });
    cx.timer.after(120, () => this.handle.focus());
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "focus") this.handle.focus();
        else if (c.startsWith("pick:")) this.open(this.visible().findIndex((x) => x.id === c.slice(5)), cx);
        else if (c === "enter") this.open(this.selected(this.visible()), cx);
        cx.notify();
      }
    });
  }

  // The rows: every agent knownAgents doesn't report missing (unknown yet: every one), and Terminal.
  visible() {
    return CHOICES.filter((c) => c.isTerminal || this.installed?.[c.id] !== false);
  }

  // The highlighted row of `list`: the one moved to, else the last choice, else the first. By id, so it
  // stays on its choice when rows appear or go (knownAgents answering).
  selected(list) {
    for (const id of [this.picked, this.last]) {
      const i = list.findIndex((c) => c.id === id);
      if (i >= 0) return i;
    }
    return 0;
  }

  open(i, cx) {
    const list = this.visible();
    if (this.done || i < 0 || i >= list.length) return;
    this.done = true;
    const choice = list[i];
    const overlay = props()?.overlay;
    cx.spawn(async () => {
      try {
        await openChoice(choice);
      } catch (e) {
        toast({ title: failTitle(choice), body: String(e?.message ?? e), level: "error" });
      } finally {
        if (overlay) closeOverlay(overlay);
      }
    });
  }

  key(e, cx) {
    const k = e.keystroke;
    const list = this.visible();
    const letter = list.findIndex((c) => c.letter === k);
    if (letter >= 0) this.open(letter, cx);
    else if (/^[1-9]$/.test(k)) {
      const idx = Number(k) - 1;
      if (list[idx]) this.open(idx, cx);
    }
    else if (k === "up") this.picked = list[(this.selected(list) + list.length - 1) % list.length].id;
    else if (k === "down" || k === "tab") this.picked = list[(this.selected(list) + 1) % list.length].id;
    else if (k === "enter") this.open(this.selected(list), cx);
    else if (k === "escape") { const o = props()?.overlay; if (o) closeOverlay(o); }
    cx.notify();
  }

  render() {
    if (this.commands) return div();
    const t = theme();
    const mark = (c) => {
      const path = c.isTerminal ? `mods/chat/icons/${c.icon}.svg` : `mods/chat/icons/providers/${c.icon}.svg`;
      return (c.tint ? svg(path).text_color(t.foreground) : image(path)).size(18).flex_none();
    };
    const badge = (text) => div().px(5).rounded(4).border_1().border_color(t.border).bg(t.raised).text_size(11).text_color(t.dim).child(text);
    const list = this.visible();
    const sel = this.selected(list);
    const nums = list.map((_c, i) => String(i + 1)).join("/");
    const letters = list.map((c) => c.letter.toUpperCase()).join(" ");
    return v_flex().id("launcher").w_full().min_h(0).p(8).gap(2).bg(t.popover).text_color(t.foreground)
      .track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .child(div().px(8).pt(4).pb(6).text_size(11.5).text_color(t.dim).child("New chat"))
      .children(list.map((c, i) => h_flex().id(`choice-${c.id}`).h(36).px(10).gap(10).items_center().rounded(8).cursor_pointer()
        .when(i === sel, (e) => e.bg(t.selected))
        .hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.open(i, cx))
        .child(mark(c))
        .child(div().flex_1().text_size(13).text_color(t.foreground).child(c.label))
        .child(h_flex().gap(4).items_center().child(badge(String(i + 1))).child(badge(c.letter.toUpperCase())))))
      .child(div().px(8).pt(6).text_size(10.5).text_color(t.dim).child(`${nums}, ${letters} or ↑↓ Enter · Esc`));
  }
}
