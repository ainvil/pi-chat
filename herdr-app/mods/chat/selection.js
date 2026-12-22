// Mouse selection over monospace lines: a code card's (codeview.js CodeView) and a
// tool card's output (codeview.js OutputView). Drag, or double-click a word
// (triple-click a line) and drag on by words (lines), shift-click extends, ⌘C
// (ctrl-C) copies, Esc or a press elsewhere clears. The lines are monospace, so a
// point is a line and a column: the column width is the widest line's width over
// its length. One LineSelect per retained view: the view keeps it across renders.

import { div } from "gpui-kit";
import { v_flex, Scrollbar } from "gpui-base";
import { textPx } from "./sizes.js";
import { alpha, uiScale } from "./util.js";

const COPY = "pichat_code_copy", CLEAR = "pichat_code_clear";
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const before = (a, b) => a.r < b.r || (a.r === b.r && a.c <= b.c);
const same = (a, b) => a.r === b.r && a.c === b.c;
const WORD = /[\p{L}\p{N}_$]/u;

// The selectable lines' bindings in the app's keymap (keymap.js says when).
export function bindSelectKeys(cx) {
  cx.bind_keys([{ keystroke: "cmd-c", action: COPY, context: "PiChatCode" }, { keystroke: "ctrl-c", action: COPY, context: "PiChatCode" },
    { keystroke: "escape", action: CLEAR, context: "PiChatCode" }]);
}

export class LineSelect {
  // `changed(cx)`: the owning view redraws (and marks the chat's debug dump).
  constructor(cx, changed) {
    this.changed = changed;
    this.focus = cx.focus_handle();
    this.sel = null; // {a, b}: where the press was and where the pointer is, as {r: line, c: column}
    this.dragging = false;
    this.grab = null; // {s, e, unit}: what the last press took (a point, a word or a line), which a drag from it extends by
    this.linesW = 0; // the lines' own width (the widest), layout px
    this.lineH = null; // a line's height as drawn, layout px: the app rounds it to the window's pixels, so at some zooms it isn't the height asked for
    this.viewW = 0; // the box's width, layout px
  }

  // The selection as text (null when empty).
  selected(texts) {
    if (!this.sel) return null;
    const [s, e] = before(this.sel.a, this.sel.b) ? [this.sel.a, this.sel.b] : [this.sel.b, this.sel.a];
    if (s.r === e.r && s.c === e.c) return null;
    const out = [];
    for (let r = s.r; r <= e.r; r++) out.push((texts[r] ?? "").slice(r === s.r ? s.c : 0, r === e.r ? e.c : undefined));
    return out.join("\n");
  }

  // The selection from what the press took (grab: {s, e}) to the span under the
  // pointer ([s, e]: a point, a word or a line), in either direction: before the
  // grab it runs from the grab's end back to the span's start, else from the
  // grab's start on to the later of the two ends.
  /** @param {any} grab @param {any[]} span */
  extend(grab, [s, e]) {
    if (!before(grab.s, s)) return { a: grab.e, b: s };
    return { a: grab.s, b: before(grab.e, e) ? e : grab.e };
  }

  clear(cx) {
    if (!this.sel) return;
    this.sel = null;
    this.dragging = false;
    this.grab = null;
    this.changed(cx);
  }

  // The lines (`rendered`, their plain `texts`) as a box that scrolls sideways by its
  // scrollbar only and selects. `padX`/`padY`: the box's padding, in which a press
  // still selects; `lineH`: a line's height (layout px) until it is measured. `onCopy(text, cx)`, `onClear(cx)`:
  // what ⌘C and Esc do besides.
  element({ id, rendered, texts, t, padX, padY, lineH: asked, onCopy, onClear }) {
    const lineH = this.lineH || asked; // (0: nothing was drawn)
    const longest = Math.max(1, ...texts.map((s) => s.length));
    // In layout px, like padX and lineH: the measured widths and the pointer
    // come in window pt and are converted where they're read (util.js uiScale).
    const colW = this.linesW > 0 ? this.linesW / longest : textPx(7.5);
    const at = (e) => {
      if (!e.local_position) return null;
      const k = uiScale();
      const p = { x: e.local_position.x / k, y: e.local_position.y / k };
      const r = clamp(Math.floor((p.y - padY) / lineH), 0, texts.length - 1);
      return { r, c: clamp(Math.round((p.x - padX) / colW), 0, (texts[r] ?? "").length) };
    };
    const word = (p) => {
      const s = texts[p.r] ?? "";
      let a = p.c, b = p.c;
      while (a > 0 && WORD.test(s[a - 1])) a--;
      while (b < s.length && WORD.test(s[b])) b++;
      return [{ r: p.r, c: a }, { r: p.r, c: b }];
    };
    const line = (p) => [{ r: p.r, c: 0 }, { r: p.r, c: (texts[p.r] ?? "").length }];
    const span = (p, unit) => unit === "word" ? word(p) : unit === "line" ? line(p) : [p, p];
    // The selection, drawn behind the text: one band per line it covers.
    const marks = [];
    if (this.sel) {
      const [s, e] = before(this.sel.a, this.sel.b) ? [this.sel.a, this.sel.b] : [this.sel.b, this.sel.a];
      for (let r = s.r; r <= Math.min(e.r, texts.length - 1); r++) {
        const c0 = r === s.r ? s.c : 0;
        const c1 = r === e.r ? e.c : (texts[r] ?? "").length + 1; // a line's end: its newline, one column
        if (c1 > c0) marks.push(div().absolute().top(padY + r * lineH).left(padX + c0 * colW).w((c1 - c0) * colW).h(lineH).bg(t.selection ?? alpha(t.accent, 0.35)));
      }
    }
    // The lines' content, at least as wide as the box: a press anywhere on it selects.
    const content = v_flex().relative().flex_none().items_start().min_w("100%").px(padX).py(padY).cursor_text()
      .on_mouse_down("left", (e, cx) => {
        const p = at(e);
        if (!p) return;
        this.focus.focus();
        if (e.click_count < 2 && e.modifiers?.shift && this.sel) this.grab = { s: this.sel.a, e: this.sel.a, unit: "char" };
        else {
          const unit = e.click_count >= 3 ? "line" : e.click_count === 2 ? "word" : "char";
          const [s, end] = span(p, unit);
          this.grab = { s, e: end, unit };
        }
        this.sel = this.extend(this.grab, span(p, this.grab.unit));
        this.dragging = true;
        this.changed(cx);
      })
      .on_mouse_move((e, cx) => {
        if (!this.dragging || !this.grab) return;
        const p = at(e);
        if (!p) return;
        const sel = this.extend(this.grab, span(p, this.grab.unit));
        if (this.sel && same(sel.a, this.sel.a) && same(sel.b, this.sel.b)) return;
        this.sel = sel;
        this.changed(cx);
      })
      .on_mouse_up("left", () => { this.dragging = false; })
      .on_hover((on) => { if (!on) this.dragging = false; })
      // The wheel never moves the lines (up/down scrolls the chat: overflow_scroll on both axes
      // keeps GPUI from turning it sideways); a sideways swipe goes nowhere.
      .on_scroll_wheel((e, cx) => { if (Math.abs(e.delta.x) > Math.abs(e.delta.y)) cx.stop_propagation(); })
      .children(marks)
      .child(v_flex().flex_none().items_start().children(rendered)
        .on_size_change((sz, cx) => {
          const w = sz.width / uiScale(), h = sz.height / uiScale() / Math.max(1, texts.length);
          if (Math.abs(w - this.linesW) <= 0.5 && h === this.lineH) return;
          this.linesW = w;
          this.lineH = h;
          this.changed(cx);
        }));
    const wide = this.linesW + 2 * padX > this.viewW + 0.5 && this.viewW > 0;
    return div().relative().w_full().key_context("PiChatCode").track_focus(this.focus)
      .on_action(COPY, (_e, cx) => {
        const text = this.selected(texts);
        if (text != null) onCopy(text, cx);
      })
      .on_action(CLEAR, (_e, cx) => { this.clear(cx); onClear?.(cx); })
      .on_mouse_down_out((_e, cx) => this.clear(cx))
      .child(v_flex().id(id).w_full().items_start().overflow_scroll()
        .on_size_change((sz, cx) => { const w = sz.width / uiScale(); if (Math.abs(w - this.viewW) > 0.5) { this.viewW = w; this.changed(cx); } })
        .child(content))
      // The bar in its own box, below the lines: without viewport_from_layout it covers the last line, without size_full it doesn't show.
      .when(wide, (el) => el.pb(10).child(div().absolute().left(0).right(0).bottom(0).h(10).child(Scrollbar.horizontal(id).mode("always").viewport_from_layout().size_full())));
  }
}
