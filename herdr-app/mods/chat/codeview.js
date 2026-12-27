// A finished block (code card, or markdown that's no longer the streaming
// tail) as a retained nested view (cx.new): it rebuilds
// only when its props change (set_props), not on every render of the chat,
// so a long answer streaming under a few big highlighted blocks stays cheap.
// Its clicks go back to the chat view that owns it (`owners`, by `owner` id).
//
// A code card's lines, and an open tool card's output (OutputView), scroll
// sideways by their scrollbar only and select with the mouse (selection.js).

import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { theme } from "herdr";
import { codeLine, monoFont, spansText } from "./util.js";
import { codeCard, markdown, outputFrame, outputLines } from "./rich.js";
import { LineSelect } from "./selection.js";
import { codeLineH, outLineH } from "./sizes.js";

export const owners = new Map(); // owner id → the chat view (main.js)

// A retained view inside the chat, which `key` names there. A subclass draws itself in draw(). If the app stops that, the chat
// has the view drawn again (stopped.js).
export class RetainedView extends View {
  /** @type {Record<string, any>} */
  p = {};

  get key() {
    return this.p.key;
  }

  draw() {
    return div();
  }

  render() {
    const stopped = owners.get(this.p.owner)?.stopped;
    stopped?.began(this.key);
    const el = this.draw();
    stopped?.ended(this.key);
    return el;
  }
}

const PAD_X = 12, PAD_Y = 8;

export class CodeView extends RetainedView {
  init(props, cx) {
    this.p = props ?? {};
    if (this.p.markdown != null) return;
    this.select = new LineSelect(cx, (cx) => this.changed(cx));
    owners.get(this.p.owner)?.codeSel?.set(this.p.key, this.select); // the E2E's pi-chat.codesel command
  }

  update(props) {
    this.p = props ?? {};
  }

  // A redraw, and the chat's debug dump (main.js) rewritten with it.
  changed(cx) {
    cx.notify();
    owners.get(this.p.owner)?.debug?.mark();
  }

  body(rendered, texts, t) {
    const owner = () => owners.get(this.p.owner);
    return this.select.element({ id: `code-${this.p.owner}-${this.p.key}`, rendered, texts, t, padX: PAD_X, padY: PAD_Y, lineH: codeLineH(),
      onCopy: (text, cx) => owner()?.copySelection(text, cx), onClear: () => owner()?.focusInput() });
  }

  draw() {
    const p = this.p;
    if (p.markdown != null) {
      return markdown(p.id, p.markdown, (url, cx) => owners.get(p.owner)?.openLink(url, cx), (...part) => owners.get(p.owner)?.quote.selected(p.key, ...part));
    }
    const t = theme();
    const key = p.key;
    const owner = () => owners.get(p.owner);
    const c = {
      t, mono: monoFont(),      expanded: new Set(p.full ? [`code:${key}`] : []),
      copied: () => Boolean(p.copied),
      copy: (id, text, cx) => owner()?.copy(id, text, cx),
      toggle: (id, cx) => owner()?.toggle(id, cx),
      codeBody: (rendered, texts) => this.body(rendered, texts, t),
    };
    return codeCard(key, p.lang, p.code ?? "", p.lines, false, c);
  }
}

// An open tool card's output (cards.js toolOutput: styled lines, an optional
// line-number gutter from `first`) as a retained view, so its selection lives
// across the chat's renders. The gutter and the "… earlier lines" note stay out
// of the selection: only the output's own text copies. A new output (more lines,
// "Show all", a snapshot) clears the selection: its rows may be other lines now.
// It holds the output box's side padding (OUT_PAD_X) inside, as a code card does.
// Props: {owner, key ("out:<tool id>"), lines, first, color (a theme key)}.
const OUT_PAD_X = 10, OUT_CAP = 400; // lines shown (the rest: "Show all" fetches the whole output, the copy button copies it)
export class OutputView extends RetainedView {
  init(props, cx) {
    this.p = props ?? {};
    this.select = new LineSelect(cx, (cx) => this.changed(cx));
    owners.get(this.p.owner)?.codeSel?.set(this.p.key, this.select); // the E2E's pi-chat.codesel command
  }

  update(props) {
    const text = (p) => (p?.lines ?? []).map(spansText).join("\n");
    if (this.select.sel && (props?.first !== this.p.first || text(props) !== text(this.p))) {
      this.select.sel = null; this.select.grab = null; this.select.dragging = false;
    }
    this.p = props ?? {};
  }

  changed(cx) {
    cx.notify();
    owners.get(this.p.owner)?.debug?.mark();
  }

  draw() {
    const p = this.p, t = /** @type {Record<string, import("gpui-kit").Color>} */ (theme());
    const owner = () => owners.get(p.owner);
    const { shown, from, gutterW } = outputLines(p.lines ?? [], p.first, OUT_CAP);
    const color = t[p.color] ?? t.muted;
    const out = this.select.element({ id: `out-${p.owner}-${p.key}`, rendered: shown.map((l) => codeLine(l, t, color)),
      texts: shown.map(spansText), t, padX: OUT_PAD_X, padY: 0, lineH: outLineH(),
      onCopy: (text, cx) => owner()?.copySelection(text, cx), onClear: () => owner()?.focusInput() });
    const gutter = p.first != null
      ? v_flex().flex_none().w(gutterW).pl(OUT_PAD_X).text_color(t.dim).opacity(0.7).items_end()
        .children(shown.map((_l, i) => div().child(String(p.first + from + i))))
      : null;
    return outputFrame(from, h_flex().w_full().items_start().children(gutter ? [gutter] : []).child(div().flex_1().min_w(0).child(out)), t, monoFont(), OUT_PAD_X);
  }
}
