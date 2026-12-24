// Quoting an answer: the "Quote" button at the end of the text that the person selected in answers, and that text as a
// Markdown quote for the composer. A drag can run over several paragraphs. Each paragraph is a TextView of its own
// (rich.js) and reports its part of the selection, so the parts are collected here.
//
// Code cards are left out: they have their own selection (selection.js).

import { div } from "gpui-kit";
import { h_flex, Popup } from "gpui-base";
import { icon, uiScale } from "./util.js";
import { boxPx, textPx } from "./sizes.js";

// A line break that doesn't start another block: inline markup ends with its block.
const SOFT_BREAK = String.raw`\n(?!\s*(?:[-*+>]\s|\d+[.)]\s|\n|$))`;
// Inside bold or slanted text: code, an escape or a line break, each as a whole.
const ATOM = String.raw`\x60[^\x60\n]*\x60|\\[^\n]|${SOFT_BREAK}`;
const WORD = String.raw`[\p{L}\p{N}_]`;
// What has markup on both sides of its text, and what must not be taken for it (escapes, images).
const MARKUP = new RegExp([
  String.raw`\\[^\n]`,
  String.raw`(?<fence>(?<=^|\n)[^\n\x60~]*(?<fenceMark>\x60{3,}|~{3,})[^\n]*\n)(?<fenced>[^]*?)\n[ >]*\k<fenceMark>`,
  String.raw`(?<tick>\x60+)(?<code>(?:[^\n]|${SOFT_BREAK})*?[^\x60\n])\k<tick>(?!\x60)`,
  String.raw`\x60+`,
  String.raw`!\[[^\[\]\n]*\]\([^()\n]*\)`,
  String.raw`\[(?<label>(?:\\[^\n]|\x60[^\x60\n]*\x60|[^\[\]\\\x60\n]|${SOFT_BREAK})+)\]\((?:[^()\n]|\([^()\n]*\))*\)`,
  String.raw`(?<star>\*{2,3}|~~)(?=\S)(?<bold>(?:${ATOM}|[^\x60\\\n])*?(?<!\s))\k<star>(?!\*)`,
  String.raw`(?<one>\*)(?=[^\s*])(?<slanted>(?:${ATOM}|\*\*[^*\x60\n]+\*\*|[^\x60\\*\n])*(?<!\s))\*`,
  String.raw`(?<!${WORD})(?<under>_{1,3})(?=\S)(?<italic>(?:${ATOM}|[^\x60\\\n])*?(?<![\s_]))\k<under>(?!${WORD})`,
].join("|"), "gu");

// Where a line's text starts: after the markers of the quotes, lists and tasks that it is in.
const LINE_START = /^(?:\s*(?:>|[-*+](?=\s)|\d+[.)](?=\s)))+\s*(?:\[[ xX]\]\s+)?/;

// The marked up pieces of `md`, outermost first: [where it starts, where its text starts, where its text ends, where it ends].
function* markedUp(md, at = 0) {
  for (const m of md.matchAll(MARKUP)) {
    const { fence, fenced, tick, code, label, star, bold, one, slanted, under, italic } = m.groups;
    const text = fenced ?? code ?? label ?? bold ?? slanted ?? italic;
    if (text === undefined) continue;
    const open = fence ?? tick ?? star ?? one ?? under ?? "[";
    const from = at + m.index;
    yield [from, from + open.length, from + open.length + text.length, from + m[0].length];
    if (fenced === undefined && code === undefined) yield* markedUp(text, from + open.length);
  }
}

// The part of `md` that was selected, as Markdown of its own. Herdr's range runs from the first selected character to
// the last, so it leaves out the markup around them: a "`" or a link's address, and the marker of the first list item.
export function cutMarkdown(md, { start, end }) {
  // Without the space at its ends: "**word **" isn't bold.
  while (start < end && /\s/.test(md[start])) start++;
  while (end > start && /\s/.test(md[end - 1])) end--;
  let before = "", after = "";
  let line = start && md.lastIndexOf("\n", start - 1) + 1;
  for (const [from, textFrom, textTo, to] of [...markedUp(md)]) {
    if (start >= textFrom && start < textTo) {
      before += md.slice(from, textFrom);
      if (before.endsWith("\n")) {
        // In a code block, what looks like a marker is code. The block's own line has the marker, and the code's first
        // line gets back what it has in front of the code: the spaces of a list, the ">" of a quote.
        before += /^[ >]*/.exec(md.slice(line, Math.min(start, line + before.search(/\x60{3}|~{3}/))))[0];
        line = from;
      }
    }
    if (end > textFrom && end <= textTo) after = md.slice(textTo, to) + after;
  }
  const cut = md.slice(start, end);
  // Of a single line, only the text: its marker would make a list of one item.
  if (!(before + cut).includes("\n")) return before + cut + after;
  const marker = LINE_START.exec(md.slice(line))?.[0].slice(0, start - line) ?? "";
  const head = before.startsWith(marker) ? before : marker + before;
  const indent = /^ */.exec(head)[0].length;
  const outdent = new RegExp(`^ {1,${indent || 1}}`);
  // A nested list starts at the margin: four spaces in front of it would make it code.
  return (head + cut + after).split("\n").map((l) => (indent ? l.replace(outdent, "") : l)).join("\n");
}

// Text as a Markdown quote, and an empty line to type the reply after.
export const asQuote = (text) => `${text.split("\n").map((l) => (l.trim() ? `> ${l}` : ">")).join("\n")}\n\n`;

export class Quote {
  // The options: {redraw: () => void, draws the chat again; mark: () => void, has the debug dump written again;
  // take: () => void, called when the button is pressed, while text() is the quote}.
  constructor({ redraw, mark, take }) {
    this.redraw = redraw;
    this.mark = mark;
    this.take = take;
    this.parts = new Map(); // paragraph ("<item>:<block>:<chunk>") → {item, block, chunk, text, plain, at}: `text` is Markdown, `plain` as Herdr shows it, `at` in window pt, null for select-all
    this.corners = new Map(); // item id → the top left corner of its answer in window pt, when a mouse button was last released
    this.offered = true; // whether there is a composer that the quote can go to
    this.shown = false; // debug only: whether the button is on screen
  }

  // The left mouse button was released, anywhere in the window. Herdr reports a selection after that.
  released(item, e) {
    if (e.local_position) this.corners.set(item, { x: e.position.x - e.local_position.x, y: e.position.y - e.local_position.y });
  }

  // What is selected now in a paragraph of an answer (rich.js markdown): `sel` is Herdr's report, null for nothing.
  // The `key` is "<item>:<block>", and `md` the paragraph's Markdown.
  selected(key, chunk, md, sel) {
    const id = `${key}:${chunk}`;
    if (!sel) {
      if (this.parts.delete(id)) this.changed();
      return;
    }
    const colon = key.lastIndexOf(":");
    this.parts.delete(id); // the last one reported is last in the map
    this.parts.set(id, { item: key.slice(0, colon), block: Number(key.slice(colon + 1)), chunk,
      text: sel.range ? cutMarkdown(md, sel.range) : sel.text, plain: sel.text, at: sel.position ?? null });
    this.changed();
  }

  clear() {
    if (!this.parts.size) return;
    this.parts.clear();
    this.changed();
  }

  // Drops the selection once its end has left the timeline's view, as when more of the conversation arrives: the button
  // would be drawn over what is around the timeline, and a row that isn't built any more reports no end of its selection.
  // The `row` is where the row of an item is in the view, {y, h}, null when it isn't built, and `viewH` the view's height.
  keep(row, viewH) {
    const last = [...this.parts.values()].at(-1);
    if (!last) return;
    const r = row(last.item);
    if (!r) return this.clear();
    const corner = this.corners.get(last.item);
    const y = r.y + (last.at && corner ? (last.at.y - corner.y) / uiScale() : r.h);
    // A drag can end outside the view: from there, only a move further out counts.
    last.min ??= Math.min(0, y);
    last.max ??= Math.max(viewH, y);
    if (y < last.min - 1 || y > last.max + 1) this.clear();
  }

  changed() {
    if (!this.parts.size) this.shown = false;
    this.mark();
    this.redraw();
  }

  // The selected parts in the order of the conversation (`items`).
  sorted(items) {
    const order = new Map(items.map((it, i) => [it.id, i]));
    return [...this.parts.values()].sort((a, b) => (order.get(a.item) ?? 0) - (order.get(b.item) ?? 0) || a.block - b.block || a.chunk - b.chunk);
  }

  // The selected text as a quote.
  text(items) {
    return asQuote(this.sorted(items).map((p) => p.text).join("\n\n"));
  }

  // The selected text as it is shown, for the clipboard; empty for nothing.
  plain(items) {
    return this.sorted(items).map((p) => p.plain).join("\n\n");
  }

  // The button's anchor in the answer `item`, with the button if that answer holds the end of the selection. The answer
  // is its positioned parent, so the button moves with the text while more of the conversation arrives. The anchor is
  // always there: a Popup measures it in the first frame, and shows its content only from the next one on.
  anchor(item, t) {
    const last = [...this.parts.values()].at(-1);
    const here = last?.item === item ? last : null;
    const corner = this.corners.get(item);
    const k = uiScale();
    const spot = div().absolute();
    // Under the pointer's line, so that it doesn't cover the text or take the next press of a triple-click.
    if (here?.at && corner) spot.left((here.at.x - corner.x) / k).top((here.at.y - corner.y) / k + boxPx(14));
    else spot.left(0).bottom(0);
    // A Popup draws over the rows below, and stays inside the window.
    return spot.child(Popup.new(`quote-anchor-${item}`, div().size(1)).anchor("top_left").when(Boolean(here) && this.offered, (e) => e.content(
      h_flex().id("quote").h(boxPx(26)).px(10).gap(6).items_center().rounded(8).bg(t.popover).border_1().border_color(t.input).shadow_md()
        .text_size(textPx(12)).text_color(t.foreground).cursor_pointer().hover((s) => s.bg(t.hover))
        .on_size_change(() => { this.shown = true; this.mark(); })
        .on_mouse_down_out(() => this.clear())
        // On the press: Herdr clears the selection then, so a click would find no button any more.
        .on_mouse_down("left", (_e, cx) => {
          cx.stop_propagation();
          this.take();
          this.clear();
        })
        .child(icon("message", 12)).child("Quote"))));
  }
}
