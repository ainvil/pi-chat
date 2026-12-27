// Timeline rows → elements: user bubbles, assistant prose and rich blocks,
// thinking, tool cards (bash, read, edit diff, write, search, generic),
// questions, proposed chats, work groups, notices, the turn footer, the hover action row and the live
// activity line (visual-v2.md §2, §3, §5, §6).
//
// `c` is the render context from main.js: theme `t`, `mono`, sets/maps of
// UI state (`expanded`, `full`), the column width `colW`, and the actions
// (toggle, more, control, copy, copied, enlarge, svgSize, copies, openFile, openLink, editResend, quote (quote.js),
// hover, setHover, svgHover, setSvgHover, groupOpen, modelName, now), and
// traceThumb, debug only: the box each thumbnail is drawn at (the dump's thumbsSeen);
// traceActions, debug only: the buttons the hovered message shows (the dump's hoverActions).

import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { absTime, alpha, baseName, count, duration, fileChip, icon, money, plural, relTime, secsSince, shortPath, skillsOf, soft, spinner, thumbnail, typedText } from "./util.js";
import { blocks, copyButton, diffView, markdown, outputTail, prose, textDiff } from "./rich.js";
import { currentWork, defaultOpen, groupSummary } from "./rows.js";
import { SPACE } from "./space.js";
import { boxPx, textPx } from "./sizes.js";

function mono(text, c, color, size = 12) {
  return div().font_family(c.mono).text_size(textPx(size)).line_height(`${boxPx(18)}px`).text_color(color ?? c.t.muted).child(text);
}

const asLines = (text) => (text ?? "").replace(/\n$/, "").split("\n").map((l) => [{ text: l }]);

// A row of the timeline (rows.js) → its element, before the column wrapper.
// Rows carry no vertical padding of their own: `r.gap` (space.js) is the
// space above each one.
export function row(r, c) {
  return div().pt(r.gap ?? 0).child(rowBody(r, c));
}

const MESSAGE = new Set(["user", "assistant"]);

function rowBody(r, c) {
  // Messages take the hover themselves. The run's other rows do it for the footer row after them.
  if (r.footed && !MESSAGE.has(r.item?.kind)) return hoverable(div(), r, c).child(plainRow(r, c));
  return plainRow(r, c);
}

function plainRow(r, c) {
  if (r.kind === "group") return group(r, c);
  if (r.kind === "footer") return hoverable(div(), r, c).child(actions(r, r.footer, c));
  if (r.kind === "activity") return activity(c);
  return item(r.item, c, r.footer, r.slot);
}

// `slot`: an answer that ends its turn keeps its actions and footer in a row
// under it (inside the turn gap); otherwise they show over its last line on hover.
export function item(it, c, footer, slot) {
  switch (it.kind) {
    case "user": return user(it, c);
    case "assistant": return assistant(it, c, footer, slot);
    case "thinking": return thinking(it, c);
    case "tool": return tool(it, c);
    case "notice": return notice(it, c);
    case "custom": return custom(it, c);
    default: return div().text_color(c.t.dim).child(`(${it.kind})`);
  }
}

// Thumbnails of image files within 320 × 320 and 60 % of the column, never
// enlarged; a click enlarges. `sizes`: each file's pixel size from the host
// (protocol.md v3.7), so the row has its final height in its first frame.
// Without one (the host couldn't read it), a 16:10 box. A file image() can't show
// (outside the app home, or a server's that can't be copied) is a named chip; a click says why.
function images(paths, sizes, owner, c) {
  if (!paths?.length) return null;
  const maxW = Math.min(320, c.colW * 0.6);
  return h_flex().gap(8).flex_wrap().children(paths.map((path, i) => {
    const size = sizes?.[i] ?? null;
    const k = size && Math.min(1, maxW / size.w, 320 / size.h);
    const [w, h] = (size ? [size.w * k, size.h * k] : [maxW, (maxW * 10) / 16]).map((v) => Math.max(1, Math.round(v)));
    return thumbnail(`img-${owner}-${i}`, { path, size }, w, h, c)
      ?? fileChip(`img-${owner}-${i}`, baseName(path), c.t).cursor_pointer().on_click((_e, cx) => c.enlarge(path, size, cx));
  }));
}

// Under a message: the run's footer, when it was, copy, and edit and resend (the person's own messages only:
// not a report card, another agent's). It fades in on hover. A footer row of its own (rows.js) has only the footer.
function actions(it, footer, c, { align = "start", text = null } = {}) {
  const t = c.t;
  const on = c.hover === it.id || Boolean(it.run?.includes(c.hover)), message = it.kind !== "footer";
  const editable = it.kind === "user" && !it.from;
  if (on && message) c.traceActions(it.id, editable ? ["copy", "edit"] : ["copy"]);
  const btn = (id, ic, tip, fn) => h_flex().id(id).h(boxPx(22)).w(boxPx(24)).items_center().justify_center().rounded(6).cursor_pointer()
    .text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(tip).on_click(fn).child(icon(ic, 12.5));
  const fade = (el) => el.opacity(on ? 1 : 0).transition("opacity", { duration: 120, easing: "ease-out" });
  const acts = message ? fade(h_flex().gap(2).items_center())
    .child(div().id(`ts-${it.id}`).px(4).text_size(textPx(11)).text_color(t.dim).tooltip(absTime(it.ts)).child(relTime(it.ts, c.now)))
    .when(on, (e) => e.child(copyButton(`msg:${it.id}`, text ?? it.text ?? "", c, { size: 12.5 }))
      .when(editable, (x) => x.child(btn(`edit-${it.id}`, "pencil", "Edit and resend", (_e, cx) => c.editResend(it, cx)))))
    : null;
  let foot = null;
  if (footer) {
    const parts = [];
    if (footer.model) parts.push(c.modelName(footer.model));
    if (footer.ms) parts.push(duration(footer.ms));
    if (footer.output) parts.push(`${count(footer.output)} tok`);
    if (footer.cost != null && c.showCost !== false) parts.push(money(footer.cost));
    const tip = [`in ${count(footer.input)} · out ${count(footer.output)}`, footer.cache ? `cache ${count(footer.cache)}` : null]
      .filter(Boolean).join(" · ");
    foot = fade(div().id(`foot-${it.id}`)).text_size(textPx(11)).text_color(t.dim).tooltip(tip).child(parts.join(" · "));
  }
  return h_flex().h(SPACE.slot).gap(8).items_center().when(align === "end", (e) => e.justify_end())
    .children(foot ? [foot] : []).children(acts ? [acts] : []);
}

function hoverable(el, it, c) {
  return el.id(`msg-${it.id}`).on_hover((h, cx) => c.setHover(it.id, h, cx));
}

// A user message: from the person, a bubble; from another agent (`from`, which the host
// sets: an `hc send` sender, or "an extension"), a report card.
function user(it, c) {
  if (it.from) return report(it, c);
  const t = c.t;
  const text = it.text;
  const tags = [];
  if (it.source === "external") tags.push(div().child("from outside"));
  else if (it.source === "queued") tags.push(div().child("queued"));
  if (it.images) tags.push(h_flex().gap(4).items_center().child(icon("image", 11)).child(plural(it.images, "image")));
  // The actions sit left of the bubble, on its last line: no extra height.
  const b = SPACE.bubble;
  // One TextView per paragraph, like an answer: a single one thousands of px tall flickers while it scrolls.
  const body = (key) => div().text_size(textPx(14)).line_height(`${SPACE.lineH}px`).child(markdown(`md-${it.id}${key}`, text || " ", c.openLink));
  const skills = skillsOf(it);
  const skillBody = skillBodies(it, c);
  // Skills: their pills, then the message: beside them when that is one short line,
  // else under them (as the bubble's own rows: a nested column sizes the text too narrow).
  const pills = () => skillPills(it, c);
  let content;
  if (!skills.length) content = [body("")];
  else if (!text) content = [pills(), ...skillBody];
  // One pill sits beside a short line; several wrap as a row of their own (beside the text, it can't size itself).
  else if (skills.length === 1 && !text.includes("\n") && text.length <= 80) content = [h_flex().gap(8).items_center().child(skillPill(it, skills[0], 0, c)).child(body("-i").flex_1().min_w(0)), ...skillBody];
  else content = [pills(), ...skillBody, body("-s")];
  return hoverable(h_flex().gap(6).items_end().justify_end(), it, c)
    .child(div().flex_none().pb(2).child(actions(it, null, c, { align: "end", text: typedText(it, text) })))
    .child(v_flex().max_w(Math.round(c.colW * 0.85)).gap(6).px(b.x).py(b.y).rounded(b.r).bg(t.raised)
      .when(tags.length > 0, (e) => e.child(h_flex().gap(8).text_size(textPx(11)).text_color(t.dim).children(tags)))
      .children(content)
      .children([images(it.imagePaths, it.imageSizes, it.id, c)].filter(Boolean)));
}

// The key in `c.expanded` that opens a message's i-th skill.
const skillKey = (it, i) => `skill:${it.id}:${i}`;

// A skill a message ran: a tinted pill with its name. Its file shows on
// hover; a click shows what the agent got (when the agent says).
function skillPill(it, s, i, c) {
  const t = c.t;
  const key = skillKey(it, i);
  const open = c.expanded.has(key);
  const tip = [s.path ? s.path.replace(/^\/Users\/[^/]+/, "~") : `/${s.command}`, s.body ? (open ? "click to hide it" : "click to read it") : null].filter(Boolean).join(" · ");
  return h_flex().id(`skill-pill-${it.id}-${i}`).flex_none().h(boxPx(22)).px(7).gap(5).items_center().rounded(6)
    .bg(alpha(t.accent, 0.14)).text_color(t.accent).text_size(textPx(12)).font_medium().tooltip(tip)
    .when(Boolean(s.body), (e) => e.cursor_pointer().hover((x) => x.bg(alpha(t.accent, 0.22))).on_click((_e, cx) => c.toggle(key, cx)))
    .child(icon("book", 12)).child(s.name)
    .when(Boolean(s.body), (e) => e.child(icon(open ? "chevron-up" : "chevron-down", 10)));
}

// What the agent got for each skill opened, under the pills.
function skillBodies(it, c) {
  const t = c.t;
  return skillsOf(it).flatMap((s, i) => (s.body && c.expanded.has(skillKey(it, i))
    ? [div().pl(12).border_l_1().border_color(t.border).text_size(textPx(12.5)).line_height(`${boxPx(19)}px`).text_color(t.muted).child(prose(`skill-${it.id}-${i}`, s.body, c.openLink))]
    : []));
}

const skillPills = (it, c) => h_flex().gap(6).flex_wrap().items_center().children(skillsOf(it).map((s, i) => skillPill(it, s, i, c)));

const REPORT_LINES = 10;

// A report card: a message from another agent (`from`: an `hc send` sender like "t7 review",
// or "an extension": a Pi extension's message). Left-aligned like the
// agent's side, headed "↩ from t7 review", then its skills, the text as markdown and its
// images. Folded to its first lines when long (a click on the header or "Show all" opens it).
function report(it, c) {
  const t = c.t;
  const text = it.text ?? "";
  const skills = skillsOf(it);
  const lines = text.split("\n");
  const long = lines.length > REPORT_LINES + 2 || text.length > 1200;
  const open = !long || c.expanded.has(`report:${it.id}`);
  const shown = open ? text : lines.slice(0, REPORT_LINES).join("\n").slice(0, 1000).trimEnd() + "\n\n…";
  // Its actions sit in the header (a click there doesn't fold the card): no row under it.
  const acts = h_flex().id(`report-acts-${it.id}`).flex_none().on_click((_e, cx) => cx.stop_propagation()).child(actions(it, null, c, { text: typedText(it) }));
  const pics = images(it.imagePaths, it.imageSizes, it.id, c);
  return hoverable(v_flex(), it, c)
    .child(v_flex().id(`report-${it.id}`).w_full().rounded(12).bg(soft(t)).overflow_hidden()
      .child(h_flex().id(`report-head-${it.id}`).h(boxPx(30)).px(10).gap(7).items_center().text_size(textPx(12)).text_color(t.muted)
        .when(long, (e) => e.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => c.toggle(`report:${it.id}`, cx)))
        .child(icon("corner-up-right", 12).text_color(t.dim))
        .child(div().flex_none().child("from"))
        .child(div().flex_1().min_w(0).truncate().font_medium().text_color(t.foreground).child(it.from))
        .child(acts)
        .when(long, (e) => e.child(h_flex().flex_none().gap(4).items_center().text_size(textPx(11.5)).text_color(t.dim)
          .child(open ? "Fold" : plural(lines.length, "line")).child(icon(open ? "chevron-up" : "chevron-down", 11)))))
      .child(v_flex().px(12).pt(4).pb(8).gap(6).text_size(textPx(13.5)).line_height(`${boxPx(20)}px`)
        .when(skills.length > 0, (e) => e.child(skillPills(it, c)).children(skillBodies(it, c)))
        // One TextView per paragraph, like an answer: a single one thousands of px tall flickers while it scrolls.
        .when(Boolean(text) || !skills.length, (e) => e.child(markdown(`rp-${it.id}-${open ? 1 : 0}`, shown || " ", c.openLink)))
        .children(pics ? [pics] : []))
      .when(long && !open, (e) => e.child(div().id(`report-more-${it.id}`).px(12).pb(8).text_size(textPx(11.5)).text_color(t.accent).cursor_pointer()
        .on_click((_e, cx) => c.toggle(`report:${it.id}`, cx)).child("Show all"))));
}

// `slot`: the actions and footer in a row under the answer (it ends its turn:
// the row sits inside the turn gap); else, on hover, over its last line's end.
function assistant(it, c, footer, slot) {
  const t = c.t;
  const over = !slot && !it.streaming && c.hover === it.id;
  return hoverable(v_flex().relative().gap(SPACE.slotGap), it, c)
    .on_window_mouse_up("left", (e) => c.quote.released(it.id, e))
    .when(Boolean(it.autonomous), (e) => e.child(h_flex().gap(5).items_center().text_size(textPx(11)).text_color(t.dim).child(icon("rotate", 11)).child("on its own")))
    .when(Boolean(it.text), (e) => e.child(div().text_size(textPx(14)).line_height(`${SPACE.lineH}px`).child(blocks(it, c))))
    .when(it.stopReason === "aborted", (e) => e.child(div().text_size(textPx(11.5)).text_color(t.dim).child("Stopped")))
    .when(it.stopReason === "length", (e) => e.child(div().text_size(textPx(11.5)).text_color(t.blocked).child("Stopped at the length limit")))
    .when(it.stopReason !== "aborted" && (Boolean(it.error) || it.stopReason === "error"), (e) => e.child(h_flex().gap(6).items_center().text_size(textPx(12)).text_color(t.ansi1)
      .child(icon("alert", 12)).child(it.error ?? "The model returned an error")))
    .child(c.quote.anchor(it.id, t))
    .when(slot && !it.streaming, (e) => e.child(actions(it, footer, c)))
    .when(over, (e) => e.child(h_flex().absolute().right(0).bottom(0).pl(4).rounded(8).bg(t.background).child(actions(it, null, c))));
}

// "Thinking… 4s" (pulsing) while it streams; "Thought for 6s" after,
// collapsed, the text in dim italic when opened.
export function thinking(it, c) {
  const t = c.t;
  const open = c.expanded.has(it.id);
  const secs = it.streaming ? secsSince(it.ts, c.now) : null;
  const label = it.streaming ? "Thinking…" : it.durationMs != null ? `Thought for ${duration(Math.max(1000, it.durationMs)).replace(/\.\d+s$/, "s")}` : "Thought";
  return v_flex()
    .child(h_flex().id(`think-${it.id}`).h(boxPx(28)).gap(6).items_center().rounded(6).px(4).cursor_pointer().text_size(textPx(12.5)).text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.muted)).on_click((_e, cx) => c.toggle(it.id, cx))
      .child(icon(open ? "chevron-down" : "chevron-right", 12))
      .child(it.streaming
        ? div().flex_none().text_color(t.muted).child(label).loop("opacity", { from: 0.35, to: 1, period: 1400 })
        : div().flex_none().child(label))
      .when(secs != null, (e) => e.child(div().flex_none().text_color(t.dim).child(`${secs}s`))))
    .when(open, (e) => e.child(div().ml(9).mt(2).mb(6).pl(14).border_l_1().border_color(t.border).text_size(textPx(13)).line_height(`${boxPx(20)}px`)
      .text_color(t.dim).italic().child(prose(`th-${it.id}`, it.text || " ", c.openLink))));
}

const TOOL_ICON = { bash: "terminal", read: "file-text", edit: "pencil", write: "file-plus", search: "search", generic: "wrench" };
const VERB = { read: "Read", edit: "Edit", write: "Write" };

// A finished call or group has none.
export function statusIcon(status, t, size = 13) {
  if (status === "running" || status === "pending") return spinner(size - 1, t.working);
  if (status === "error") return icon("x", size).text_color(t.ansi1);
  return null;
}

function chip(text, color, t) {
  return div().flex_none().h(boxPx(18)).px(6).rounded(6).flex().items_center().text_size(textPx(11)).text_color(color).bg(alpha(color, 0.13)).child(text);
}

// The line a file tool opens at: read's offset, the edit's first hunk.
export function lineOf(d) {
  if (d.type === "read") return d.offset ?? 1;
  if (d.type === "edit") return d.diffLines?.find((l) => l.new != null && l.kind !== "hunk")?.new ?? Number(/@@ -\d+(?:,\d+)? \+(\d+)/.exec(d.diff ?? "")?.[1] ?? 1);
  return 1;
}

// A tool's one-line title, detail-aware: "$ cmd", "Read <path link> :10-40",
// "mcp server · tool".
function toolTitle(it, d, c) {
  const t = c.t;
  const color = it.status === "error" ? t.ansi1 : t.muted;
  if (VERB[d.type] && d.path) {
    const rest = (it.title ?? "").replace(/^\S+\s+/, "").slice(String(d.path).length);
    const shown = shortPath(d.path, c.cwd);
    return h_flex().flex_1().min_w(0).gap(6).items_center()
      .child(div().flex_none().text_size(textPx(12)).text_color(color).child(VERB[d.type]))
      .child(div().id(`path-${it.id}`).min_w(0).truncate().font_family(c.mono).text_size(textPx(12)).text_color(color).cursor_pointer()
        .hover((s) => s.text_color(t.accent).text_decoration_1()).tooltip(`Open ${shown}`)
        .on_click((_e, cx) => { cx.stop_propagation(); c.openFile(d.path, lineOf(d), cx); })
        .child(shown))
      .when(Boolean(rest) && !/^\s*$/.test(rest), (e) => e.child(div().flex_none().font_family(c.mono).text_size(textPx(12)).text_color(t.dim).child(rest.trim())));
  } else {
    return div().flex_1().min_w(0).truncate().font_family(c.mono).text_size(textPx(12)).text_color(color).child(it.title || it.name);
  }
}

// The last lines of a running call's output, so a long command shows life.
const lastLines = (it, c) => outputTail(`${it.id}-tail`, (it.outputLines?.length ? it.outputLines : asLines(it.output)).slice(-4), c);

export function tool(it, c) {
  const t = c.t;
  const d = it.detail ?? { type: "generic", tool: it.name };
  if (d.type === "question") return question(d, c);
  if (d.type === "proposal") return proposal(it, d, c);
  const open = c.expanded.has(it.id);
  const title = toolTitle(it, d, c);
  const added = d.added ?? null, removed = d.removed ?? null;
  const head = h_flex().id(`tool-${it.id}`).h(boxPx(30)).px(6).gap(8).items_center().rounded(8).cursor_pointer()
    .hover((s) => s.bg(t.hover)).on_click((_e, cx) => c.toggle(it.id, cx))
    .child(icon(TOOL_ICON[d.type] ?? "wrench", 13).text_color(it.status === "error" ? t.ansi1 : t.dim))
    .child(title)
    .when(d.type === "edit" && (added != null || removed != null), (e) => e.child(h_flex().flex_none().gap(6).font_family(c.mono).text_size(textPx(11.5))
      .child(div().text_color(t.ansi2).child(`+${added ?? 0}`)).child(div().text_color(t.ansi1).child(`−${removed ?? 0}`))))
    .when(d.type === "bash" && d.exitCode != null && d.exitCode !== 0, (e) => e.child(chip(`exit ${d.exitCode}`, t.ansi1, t)))
    .when(it.durationMs != null && it.durationMs >= 100, (e) => e.child(div().flex_none().text_size(textPx(11)).text_color(t.dim).child(duration(it.durationMs))))
    .children([statusIcon(it.status, t)].filter(Boolean));
  let body = null;
  if (open) body = toolBody(it, d, c);
  else if (it.status === "running" && it.output) {
    // Running: the output's last lines, so a long command shows life.
    body = div().px(10).py(6).child(lastLines(it, c));
  }
  // Below the line, from where its title starts: the head's padding, its icon and the gap after it.
  const below = () => div().ml(6 + textPx(13) + 8);
  return v_flex()
    .child(head).children(body ? [below().mt(2).mb(6).rounded(12).overflow_hidden().bg(soft(t)).child(body)] : [])
    .children(it.images?.length ? [below().mt(2).mb(6).child(images(it.images, it.imageSizes, it.id, c))] : []);
}

// A chat that the agent proposed (protocol.md v3.17): its title, the reason, the first message once opened,
// and Start and Dismiss. Once started, a click on the card goes to the new chat. Once dismissed, it is one dim line.
function proposal(it, d, c) {
  const t = c.t;
  const key = `proposal:${it.id}`;
  const open = c.expanded.has(key);
  const message = () => v_flex().id(`proposal-message-${it.id}`).gap(4).pl(10).border_l_1().border_color(t.border).on_click((_e, cx) => cx.stop_propagation())
    .child(h_flex().gap(8).items_center().text_size(textPx(11.5)).text_color(t.dim)
      .child(div().flex_1().min_w(0).truncate().child(shortPath(d.folder, c.cwd)))
      .child(copyButton(`proposal:${it.id}`, d.message, c, { label: "Copy message" })))
    .child(div().text_size(textPx(13)).line_height(`${boxPx(20)}px`).text_color(t.muted).child(markdown(`pm-${it.id}`, d.message, c.openLink)));
  if (d.state === "dismissed") {
    return v_flex().gap(6)
      .child(h_flex().id(`proposal-${it.id}`).h(boxPx(22)).px(4).gap(6).items_center().rounded(6).cursor_pointer().text_size(textPx(12)).text_color(t.dim)
        .hover((s) => s.bg(t.hover)).on_click((_e, cx) => c.toggle(key, cx))
        .child(icon("message", 12)).child(div().min_w(0).truncate().child(`Dismissed: ${d.title}`)))
      .children(open ? [message()] : []);
  }
  const button = (id, label, primary, what) => h_flex().id(`proposal-${id}-${it.id}`).flex_none().h(boxPx(26)).px(12).items_center().rounded(6).cursor_pointer()
    .border_1().border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised).text_color(primary ? t.solid_foreground : t.foreground)
    .text_size(textPx(12)).font_medium().hover((s) => s.opacity(0.85)).on_click((_e, cx) => { cx.stop_propagation(); c.control(what, cx); }).child(label);
  const status = (mark, text) => h_flex().gap(6).items_center().text_size(textPx(12)).text_color(t.muted).child(mark).child(text);
  const started = d.state === "started";
  // An open card with a problem: the host can't read whether the person has chosen already.
  const foot = d.state === "open"
    ? !d.problem && h_flex().gap(8).child(button("start", "Start", true, `proposal:start:${it.id}`)).child(button("dismiss", "Dismiss", false, `proposal:dismiss:${it.id}`))
    : started ? status(icon("check", 13).text_color(t.ansi2), "Started") : status(spinner(12, t.working), "Starting…");
  return v_flex().id(`proposal-${it.id}`).w_full().px(12).py(10).gap(8).rounded(10).border_1().border_color(t.border).bg(t.surface)
    .when(started, (e) => e.cursor_pointer().hover((s) => s.bg(t.hover)).tooltip("Go to the new chat").on_click((_e, cx) => c.control(`proposal:go:${it.id}`, cx)))
    .child(h_flex().gap(8).items_center().child(icon("message", 13).text_color(t.dim))
      .child(div().flex_1().min_w(0).text_size(textPx(13.5)).font_medium().text_color(t.foreground).child(d.title)))
    .child(div().text_size(textPx(13)).line_height(`${boxPx(19)}px`).text_color(t.muted).child(d.reason))
    .child(h_flex().child(h_flex().id(`proposal-more-${it.id}`).flex_none().gap(5).items_center().rounded(6).cursor_pointer().text_size(textPx(12)).text_color(t.dim)
      .hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => { cx.stop_propagation(); c.toggle(key, cx); })
      .child(icon(open ? "chevron-down" : "chevron-right", 12)).child("First message")))
    .children(open ? [message()] : [])
    .children(d.problem ? [h_flex().gap(6).items_start().text_size(textPx(12)).text_color(t.blocked)
      .child(div().pt(2).child(icon("alert", 12))).child(div().flex_1().min_w(0).child(started ? `${d.problem} The message is still on this card.` : d.problem))] : [])
    .children(foot ? [foot] : []);
}

// A question that the model asked, and what the person answered (null: they skipped it). As plain text, like its dialog.
function question(d, c) {
  const t = c.t;
  const line = (text, color) => div().text_size(textPx(13.5)).line_height(`${boxPx(20)}px`).text_color(color).child(text);
  return h_flex().w_full().px(12).py(10).gap(8).items_start().rounded(10).border_1().border_color(t.border).bg(t.surface)
    .child(div().flex_none().pt(3).child(icon("message", 13).text_color(t.dim)))
    .child(v_flex().flex_1().min_w(0).gap(4)
      .child(line(d.question, t.muted))
      .child(d.answer === null ? line("Skipped", t.dim).italic() : line(d.answer, t.foreground).font_medium()));
}

// A bash command in full, wrapped: "$ <command>".
function commandLine(command, c) {
  const t = c.t;
  return h_flex().gap(8).font_family(c.mono).text_size(textPx(12.5)).line_height(`${boxPx(19)}px`)
    .child(div().flex_none().text_color(t.dim).child("$")).child(div().flex_1().min_w(0).text_color(t.muted).child(command ?? ""));
}

// What an open tool card shows as output (null: none, or its diff): the lines, the
// gutter's first number (read output without its own), the cap, the theme color key.
// `fullText`: the whole output once "Show all" fetched it.
export function toolOutput(it, fullText) {
  const d = it.detail ?? { type: "generic" };
  const out = fullText ?? it.output ?? "";
  if (!out || (d.type === "edit" && (d.diffLines?.length || d.diff))) return null;
  const lines = fullText == null && it.outputLines?.length ? it.outputLines : asLines(out);
  const numbered = d.type === "read" && !/^\s*\d+[\t│|:]/.test(lines[0]?.map?.((s) => s.text).join("") ?? "");
  return { lines, first: numbered ? d.offset ?? 1 : null, color: d.type === "read" ? "foreground" : "muted" };
}

function toolBody(it, d, c) {
  const t = c.t;
  const fullText = c.full.get(it.id);
  const out = fullText ?? it.output ?? "";
  const truncated = it.outputTruncated && fullText == null;
  // The box's side padding is each part's: the output's is inside its selectable box
  // (codeview.js OutputView), so a press just left of the text selects from its start.
  const box = v_flex().py(8).gap(8).max_w_full();
  const parts = [], padded = new Set();
  if (d.type === "bash") {
    parts.push(commandLine(d.command, c));
  }
  if (d.type === "edit") {
    if (d.diffLines?.length) parts.push(diffView(it.id, d.diffLines, c));
    else if (d.diff) parts.push(textDiff(it.id, d.diff, c));
    else parts.push(mono(d.path ?? "", c));
  }
  if (d.type === "write" && d.bytes != null) parts.push(div().text_size(textPx(11.5)).text_color(t.dim).child(`${count(d.bytes)} bytes`));
  if (d.type === "generic" || (d.type !== "bash" && d.type !== "edit" && !out)) {
    if (it.args && it.args !== "{}") parts.push(mono(it.args, c, t.dim));
  }
  const o = toolOutput(it, fullText);
  if (o) {
    if (truncated) parts.push(h_flex().gap(8).text_size(textPx(11)).text_color(t.dim).child("… earlier output")
      .child(div().id(`more-${it.id}`).text_color(t.accent).cursor_pointer().on_click((_e, cx) => c.more(it.id, cx)).child("Show all")));
    // The selectable output (codeview.js OutputView), made by the chat (syncOutputs) once the card opened.
    const view = c.outputView?.(it.id);
    if (view) { padded.add(view); parts.push(view); }
  }
  // The exit code, and a copy button for the whole output (as loaded: "Show all" fetches the rest).
  const exit = d.type === "bash" && d.exitCode != null ? chip(`exit ${d.exitCode}`, d.exitCode === 0 ? t.dim : t.ansi1, t) : null;
  if (exit || o) parts.push(h_flex().items_center().children(exit ? [exit] : []).child(div().flex_1())
    .children(o ? [copyButton(`out:${it.id}`, out.replace(/\n$/, ""), c, { label: "Copy output" })] : []));
  if (!parts.length) parts.push(div().text_size(textPx(11.5)).text_color(t.dim).child(it.status === "running" ? "Running…" : "No output"));
  return box.children(parts.map((x) => (padded.has(x) ? x : div().px(10).child(x))));
}

// How long a command runs before its last lines show below a closed group.
const TAIL_AFTER_S = 3;

// A work group: one row, which says what Pi does now while the group is live, and then
// sums up what it did. Open, its cards come below.
function group(r, c) {
  const t = c.t;
  const work = r.live ? currentWork(r.items, c.now) : null;
  const s = work ? null : groupSummary(r.items);
  const open = c.groupOpen(r.id) ?? defaultOpen(r);
  const step = work?.step;
  const tail = !open && step?.detail?.type === "bash" && step.status === "running" && step.output && work.secs >= TAIL_AFTER_S;
  const head = h_flex().id(`grp-${r.id}`).h(boxPx(30)).px(6).gap(7).items_center().rounded(8).cursor_pointer()
    .text_size(textPx(12.5)).text_color(t.muted).hover((x) => x.bg(t.hover).text_color(t.foreground))
    .on_click((_e, cx) => c.toggle(r.id, cx))
    .child(icon(open ? "chevron-down" : "chevron-right", 12).text_color(t.dim))
    .child(div().min_w(0).truncate().child(work ? work.text : s.text))
    .when(work?.secs > 0, (e) => e.child(div().flex_none().text_color(t.dim).child(`${step.kind === "thinking" ? "" : "· "}${work.secs}s`)))
    .when(s?.ms >= 1000, (e) => e.child(div().flex_none().text_size(textPx(11.5)).text_color(t.dim).child(duration(s.ms))))
    .children([statusIcon(work ? "running" : s.failed ? "error" : "done", t, 12)].filter(Boolean));
  // Opening and closing animate the cards' height (main.js `groupAnim`):
  // an explicit height that changes once, with a native transition.
  const anim = c.groupAnim(r.id);
  let body = open || anim?.target === "close"
    ? v_flex().id(`grp-cards-${r.id}`).flex_none().gap(SPACE.card).pt(SPACE.card).on_size_change((sz, cx) => c.groupMeasured(r.id, sz.height, cx))
      .children(r.items.map((m) => (m.kind === "thinking" ? thinking(m, c) : tool(m, c))))
    : null;
  if (body && anim) {
    const h = anim.step === 0 ? (anim.target === "open" ? 0 : anim.h ?? 0) : anim.target === "open" ? anim.h ?? 0 : 0;
    body = div().id(`grp-body-${r.id}`).overflow_hidden().h(h).opacity(anim.target === "close" && anim.step === 1 ? 0 : 1)
      .transition("height", { duration: 160, easing: "ease-out" }).transition("opacity", { duration: 160, easing: "ease-out" }).child(body);
  }
  return v_flex()
    .child(head)
    .children(body ? [body] : tail ? [div().pl(25).pr(6).pb(4).child(lastLines(step, c))] : []);
}

// While Pi works, or waits: what no live group says, at the bottom of the timeline.
function activity(c) {
  const t = c.t;
  const a = c.activity;
  if (!a) return div();
  return h_flex().h(boxPx(30)).gap(8).items_center().text_size(textPx(12.5)).text_color(t.muted)
    .child(a.waiting
      ? div().flex_none().w(8).h(8).rounded_full().bg(t.blocked).loop("opacity", { from: 0.35, to: 1, period: 1200 })
      : spinner(12, t.working))
    .child(div().flex_none().child(a.text));
}

// With a summary (of a compaction, or of the branch that the conversation left), a click opens and closes it.
function notice(it, c) {
  const t = c.t;
  const open = Boolean(it.summary) && c.expanded.has(it.id);
  const color = it.level === "error" ? t.ansi1 : it.level === "warning" ? t.blocked : t.dim;
  const line = h_flex().gap(8).items_start().text_size(textPx(12))
    .child(div().pt(2).child(icon(it.level === "info" ? "info" : "alert", 12).text_color(color)))
    .child(div().flex_1().min_w(0).text_color(t.muted).child(it.spans?.length ? spansOrText(it, c, t.muted) : it.text ?? ""));
  if (!it.summary) return line;
  return v_flex()
    .child(line.id(`notice-${it.id}`).rounded(6).cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => c.toggle(it.id, cx))
      .child(div().pt(2).child(icon(open ? "chevron-down" : "chevron-right", 12).text_color(t.dim))))
    .when(open, (e) => e.child(div().ml(5).mt(6).pl(14).border_l_1().border_color(t.border).text_size(textPx(14)).line_height(`${SPACE.lineH}px`)
      .child(markdown(`notice-md-${it.id}`, it.summary, c.openLink))));
}

function spansOrText(it, c, base) {
  return h_flex().flex_wrap().children(it.spans.map((s) => div().text_color(s.fg ? c.color(s.fg) ?? base : base).child(s.text ?? "")));
}

function custom(it, c) {
  const t = c.t;
  return v_flex()
    .child(v_flex().gap(4).px(12).py(8).rounded(12).bg(soft(t))
      .child(div().text_size(textPx(11)).text_color(t.dim).child(it.customType ?? "message"))
      .child(div().text_size(textPx(13.5)).child(prose(`cu-${it.id}`, it.text || " ", c.openLink))));
}
