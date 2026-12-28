// Small shared pieces: icons, colors, spans, text helpers.

import { div, image, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { appHome, hc, settings } from "herdr";
import { hcError } from "./hcerror.js";
import { boxPx, textPx } from "./sizes.js";

export const MOD = "pi-chat"; // the folder: mods/pi-chat (also the pane title)
/** This computer's state folder of the chat: the registries of its local hosts, debug dumps, the SSH sockets. */
export const stateDir = () => `${appHome()}/data/pi-chat`;
// What the launcher told the view of this release (herdr-app/mods/launcher/main.js). Each release has its own copy of this module.
let own = { release: "", load: 0 };
/** @param {{release: string, load: number}} launcher */
export const setOwn = ({ release, load }) => void (own = { release, load });
/** The release of this view, as its host names it (host/build.ts). */
export const ownRelease = () => own.release;
/** The number of the launcher's load: the app loads the mod again when its files change. */
export const ownLoad = () => own.load;
/** The folder of this view, from the app's home. */
export const viewDir = () => `mods/${MOD}/.views/${own.release}`;
export const icon = (name, size = 14) => svg(`${viewDir()}/icons/${name}.svg`).size(textPx(size)).flex_none();
// Herdr's own spinner (workspace-chrome/spinner.svg, spin(900)). On its own the
// native spin repaints at ~8 fps (a 50° jump every ~120 ms: the "laggy" look); a
// near-invisible native opacity loop on it (~30 fps) makes the window repaint
// often enough for ~25 fps (23° steps). Measured: ~2.5 % app CPU while one shows.
export const spinner = (size = 12, color) => {
  const s = svg(`${viewDir()}/icons/spinner.svg`).size(textPx(size)).flex_none().spin(900).loop("opacity", { from: 0.97, to: 1, period: 1000 });
  return color ? s.text_color(color) : s;
};

// The app's UI zoom: window pt per layout px. Elements take layout px (w(), h(),
// top()…), but what the window reports back is in window pt: on_size_change
// sizes, and a pointer or wheel event's position, bounds and delta. Every such
// value that goes back into layout is divided by this where it's read (#28).
// settings().zoom is the zoom the app applies (an invalid value in
// settings.json reads 1, as the app falls back to), and it changes before the
// render that lays out at the new zoom, so a size reported later is always in
// the zoom read then. Measured against a 100 px probe at 0.9, 1.1, 1.2, 1.5 and
// on changes at runtime: equal every time.
export function uiScale() {
  const z = Number(settings()?.zoom);
  return z > 0 && Number.isFinite(z) ? z : 1;
}

export function monoFont() {
  const s = settings() ?? {};
  return s.font_family ?? s.font ?? "JetBrains Mono";
}

// "#rrggbb" + alpha (0..1) → "#rrggbbaa".
// A color that already has an alpha keeps it, scaled.
export function alpha(color, a) {
  if (typeof color !== "string" || !/^#[0-9a-fA-F]{6}/.test(color)) return color;
  const base = color.length >= 9 ? parseInt(color.slice(7, 9), 16) / 255 : 1;
  return color.slice(0, 7) + Math.round(Math.max(0, Math.min(1, a * base)) * 255).toString(16).padStart(2, "0");
}

// Syntax tokens (`syn:<token>` span colors from the host) → theme colors
// (visual-v2.md §3). Comments are also italic.
const SYN = {
  keyword: "ansi5", string: "ansi2", regexp: "ansi2", number: "ansi3", literal: "ansi3", symbol: "ansi3", bullet: "ansi3",
  function: "ansi4", title: "ansi4", section: "ansi4", link: "ansi4", type: "ansi6", class: "ansi6", built_in: "ansi6",
  comment: "dim", variable: "foreground", attr: "foreground", property: "foreground", params: "foreground",
  meta: "ansi1", tag: "ansi1", punctuation: "muted", operator: "muted", addition: "ansi2", deletion: "ansi1",
  emphasis: "foreground", strong: "foreground",
};

// A protocol color ("ansi0".."ansi15", "syn:<token>" or "#rrggbb") as a theme color.
export function spanColor(c, t) {
  if (!c) return null;
  if (/^ansi\d+$/.test(c)) return t[c] ?? null;
  if (c.startsWith("syn:")) return t[SYN[c.slice(4)] ?? "foreground"] ?? null;
  return c;
}

function span(s, t, base) {
  let el = div().flex_none().child(s.text ?? "");
  const fg = spanColor(s.fg, t);
  const bg = spanColor(s.bg, t);
  if (fg) el = el.text_color(fg);
  else if (base) el = el.text_color(base);
  if (bg) el = el.bg(bg);
  if (s.bold || s.fg === "syn:strong" || s.fg === "syn:section") el = el.font_semibold();
  if (s.dim) el = el.opacity(0.6);
  if (s.italic || s.fg === "syn:comment" || s.fg === "syn:emphasis") el = el.italic();
  if (s.underline || s.fg === "syn:link") el = el.text_decoration_1();
  return el;
}

// Span[] → one row of styled text (wraps between spans).
export function spans(list, t, base) {
  return h_flex().flex_wrap().min_w(0).children((list ?? []).map((s) => span(s, t, base)));
}

// Adjacent spans that draw the same (same color and style, or blank) as one
// text run: fewer elements to lay out every frame.
function look(s, t, base) {
  return `${spanColor(s.fg, t) ?? base}|${s.bg ?? ""}|${s.bold || s.fg === "syn:strong" || s.fg === "syn:section" ? 1 : 0}|${s.dim ? 1 : 0}|${s.italic || s.fg === "syn:comment" || s.fg === "syn:emphasis" ? 1 : 0}|${s.underline || s.fg === "syn:link" ? 1 : 0}`;
}

export function mergeSpans(list, t, base) {
  const out = [];
  let lastLook = null;
  for (const s of list) {
    const text = s.text ?? "";
    if (!text) continue;
    const blank = !s.bg && !s.underline && /^\s+$/.test(text);
    const l = blank ? lastLook : look(s, t, base);
    if (out.length && (blank || l === lastLook)) out[out.length - 1] = { ...out[out.length - 1], text: out[out.length - 1].text + text };
    else { out.push(blank ? { text } : s); lastLook = l; }
  }
  return out;
}

// Span[] → one line of code: no wrapping, whitespace kept, never empty.
export function codeLine(list, t, base) {
  const m = list?.length ? mergeSpans(list, t, base) : [];
  if (!m.length) return div().h_full().child(" ");
  if (m.length === 1 && !m[0].fg && !m[0].bg) return div().flex_none().whitespace_nowrap().text_color(base).child(m[0].text);
  return h_flex().flex_none().whitespace_nowrap().children(m.map((s) => span(s, t, base)));
}

export const spansText = (list) => (list ?? []).map((s) => s.text ?? "").join("");

export function duration(ms) {
  if (ms == null) return "";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 10000) return `${(ms / 1000).toFixed(1)}s`;
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${s % 60}s`;
}

// Whole seconds from `ts` to `now`: never below 0, since a server's clock can be ahead of this computer's.
export const secsSince = (ts, now) => Math.max(0, Math.floor((now - ts) / 1000));

// 1234 → "1.2k", 1234567 → "1.2M".
export function count(n) {
  if (n == null) return "";
  if (n < 1000) return String(Math.round(n));
  if (n < 999500) return `${(n / 1000).toFixed(n < 10000 ? 1 : 0)}k`; // (from there it rounds to a million)
  return `${(n / 1e6).toFixed(1)}M`;
}

export function money(c) {
  if (c == null) return "";
  return c < 0.995 ? `$${c.toFixed(2)}` : `$${c.toFixed(c < 100 ? 2 : 0)}`;
}

// "2m" under an hour, "14:32" today, else "3 Nov 14:32".
export function relTime(ts, now = Date.now()) {
  if (!ts) return "";
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 45) return "now";
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))}m`;
  const d = new Date(ts);
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const n = new Date(now);
  if (d.toDateString() === n.toDateString()) return hm;
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${hm}`;
}
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function absTime(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export const plural = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;

/** The rest of `p` after the folder `dir` ("" for `dir` itself), or null when `p` isn't under it. */
function under(p, dir) {
  const a = String(p ?? ""), d = String(dir ?? "").replace(/\/+$/, "");
  if (!d) return null;
  if (a === d) return "";
  return a.startsWith(d + "/") ? a.slice(d.length + 1) : null;
}
export const baseName = (p) => String(p ?? "").split("/").pop();

// A path under the app home, relative to it (what image() takes), else null.
export function homeRel(p, appHomeDir) {
  const rel = p ? under(p, appHomeDir) : null;
  return rel ? rel : null;
}

// An image file as a w×h thumbnail that enlarges on click (`c`: the render context), or null when
// image() can't show it: it takes only app-home-relative paths. A server's file is a spinner in a box
// of the same size until its copy is here (copies.js). `size`: its pixel size from the
// host (protocol.md v3.7), for the viewer; null when unknown.
export function thumbnail(id, { path, size }, w, h, c) {
  if (c.copies.pending(path)) {
    return h_flex().id(id).flex_none().w(w).h(h).items_center().justify_center().rounded(10).border_1().border_color(c.t.border)
      .child(spinner(16, c.t.muted));
  }
  const rel = homeRel(c.copies.here(path), appHome());
  if (!rel) return null;
  c.traceThumb(path, w, h);
  return h_flex().id(id).flex_none().cursor_pointer().rounded(10).overflow_hidden().border_1().border_color(c.t.border)
    .on_click((_e, cx) => c.enlarge(path, size, cx))
    .child(image(rel).w(w).h(h));
}

// An image file image() can't show: its icon and name.
export function fileChip(id, label, t) {
  return h_flex().id(id).flex_none().h(boxPx(26)).px(8).gap(6).items_center().rounded(6).border_1().border_color(t.border)
    .text_size(textPx(11.5)).text_color(t.muted).child(icon("image", 12)).child(div().max_w(220).truncate().child(label));
}

// A folder for a list row: under home as ~/…, a long one as …/its last two parts.
export function tildePath(p, homeDir) {
  const rest = homeDir ? under(p, homeDir) : null;
  const t = rest === null ? p : rest ? `~/${rest}` : "~";
  if (t.length <= 36) return t;
  return "…/" + t.split("/").filter(Boolean).slice(-2).join("/");
}

export function shortPath(p, cwd) {
  if (!p) return "";
  const rest = cwd ? under(p, cwd) : null;
  return rest ? rest : p;
}

// The skills a user message ran, in order.
export const skillsOf = (it) => it?.skills ?? [];

// A user message as the person would type it again: its skills' `/command`s, then the text.
export function typedText(it, text = it?.text ?? "") {
  const lead = skillsOf(it).map((s) => `/${s.command}`).join(" ");
  return lead ? `${lead}${text ? ` ${text}` : ""}` : text;
}

export function message(e) {
  return String(e?.message ?? e ?? "error");
}

/** What an hc command prints. If the command fails, this throws the error that hc reports (`hcError()`). */
export async function hcOutput(...args) {
  const r = await hc(args);
  if (r.code === 0) return r.stdout;
  throw hcError(r, `hc ${args[0]}`);
}

// What holds code, output or a card: a soft background instead of a frame.
export const soft = (t) => alpha(t.foreground, 0.035);

// A one-line label button.
export function pill(id, label, t, { onClick = null, active = false, title = null } = {}) {
  let el = h_flex().id(id).h(boxPx(22)).px(8).gap(5).items_center().rounded(6).text_size(textPx(12))
    .text_color(active ? t.foreground : t.muted).cursor_pointer()
    .hover((s) => s.bg(t.hover).text_color(t.foreground));
  if (active) el = el.bg(t.raised);
  if (onClick) el = el.on_click(onClick);
  if (title) el = el.tooltip(title);
  return el.child(label);
}
