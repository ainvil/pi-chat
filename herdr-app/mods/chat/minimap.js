// The minimap at the pane's right edge: a stack of short marks, one per turn (protocol.md "turns"), the oldest at
// the top. It shows which turn is at the top of the view. Resting the pointer on it previews a turn, the wheel steps
// the preview from turn to turn, a click goes to the previewed turn, and a drag goes through the turns.
//
// Where there is no room for a mark per turn, neighbours share one. The pointer's height still maps to single turns.
// It is a retained view (cx.new, as in codeview.js): the pointer on it redraws only the minimap, and a redraw of the chat
// leaves it alone unless its props change.
// Heights here are in layout px. A pointer event's are in window pt, and are converted as they are read (util.js uiScale).

import { div } from "gpui-kit";
import { v_flex } from "gpui-base";
import { theme } from "herdr";
import { RetainedView, owners } from "./codeview.js";
import { boxPx, textPx } from "./sizes.js";
import { alpha, uiScale } from "./util.js";

const PITCH = 8; // from one mark to the next
const EDGE = 6; // above the first mark and below the last one, where the pointer still counts
const MARGIN = 12; // free at the pane's top and bottom
const STILL = 3; // a pointer that moved less than this has not moved
const WHEEL_STEP = 20; // how far the wheel turns for one turn: at most one turn an event

/** How many marks `n` turns get in a stack that may be `room` high. */
export const markCount = (n, room) => Math.max(0, Math.min(n, Math.floor(room / PITCH)));
/** The mark that turn `i` of `n` belongs to. */
export const markOf = (i, n, marks) => Math.floor((i * marks) / n);
/** The turn at height `y` of a stack `h` high. Above it is the first one, and below it the last. */
export const turnAt = (y, h, n) => Math.max(0, Math.min(n - 1, Math.floor((y / h) * n)));

/**
 * Props: {owner, rev (of the host's list of turns, which it reads from the chat; null: there is nothing to show), current
 * (the id of the turn being read), width and viewH (of the pane), strip (the width that no text reaches), text (its size: another one draws the marks' preview anew)}.
 */
export class Minimap extends RetainedView {
  get key() {
    return "minimap";
  }

  init(props) {
    this.p = props ?? {};
    this.h = 0; // the stack's height
    this.leave();
    if (this.owner) this.owner.minimap = this;
  }

  update(props) {
    this.p = props ?? {};
    this.owner?.debug?.mark(); // here, as Herdr calls this only some time after set_props
  }

  // The chat (main.js).
  get owner() {
    return owners.get(this.p.owner);
  }

  get turns() {
    return this.p.rev == null ? [] : this.owner?.turns?.list ?? [];
  }

  // The pointer is gone.
  leave() {
    this.preview = null; // the id of the previewed turn
    this.press = null; // {y, dragged}: the left button is down since height `y`
    this.stepped = null; // the pointer's height when the wheel last stepped the preview: it holds until the pointer moves
    this.turned = 0; // how far the wheel turned since the last step
  }

  changed(cx) {
    cx.notify();
    this.owner?.debug?.mark();
  }

  // Runs in the chat, not in this view: what the chat does with this view's `cx` would redraw only the minimap.
  tell(run) {
    const { owner } = this;
    owner?.inChat((cx) => run(owner, cx));
  }

  // The pointer's height in the stack. Without a position (the strip isn't painted yet), its top.
  y(e) {
    return (e.local_position?.y ?? 0) / uiScale() - EDGE;
  }

  at(y) {
    const { turns } = this;
    return turns[turnAt(y, this.h, turns.length)]?.id ?? null;
  }

  show(id, cx) {
    if (this.preview === id) return false;
    this.preview = id;
    this.changed(cx);
    return true;
  }

  hovered(e, cx) {
    if (this.press) return; // `moved` follows a drag, also outside the strip
    const y = this.y(e);
    if (this.stepped !== null && Math.abs(y - this.stepped) < STILL) return;
    this.stepped = null;
    this.show(this.at(y), cx);
  }

  pressed(e) {
    const y = this.y(e);
    this.preview ??= this.at(y);
    this.press = { y, dragged: false };
  }

  moved(e, cx) {
    if (!this.press) return;
    // The button was released where the window doesn't hear of it.
    if (e.pressed_button !== "left") {
      this.leave();
      this.changed(cx);
      return;
    }
    const y = this.y(e);
    if (!this.press.dragged && Math.abs(y - this.press.y) < STILL) return;
    const id = this.at(y);
    if (id === null) return;
    const first = !this.press.dragged;
    this.press.dragged = true;
    this.stepped = null;
    if (this.show(id, cx) || first) this.tell((chat, cx) => chat.dragTo(id, cx));
  }

  released(e, cx) {
    if (!this.press) return;
    const { dragged } = this.press;
    const id = this.preview;
    this.press = null;
    const { local_position: p, bounds: b } = e;
    if (p && b && (p.x < 0 || p.y < 0 || p.x > b.width || p.y > b.height)) this.leave();
    if (!dragged && id !== null) this.tell((chat, cx) => chat.jumpTo(id, cx));
    this.changed(cx);
  }

  wheel(e, cx) {
    cx.stop_propagation(); // the conversation stays where it is
    const { turns } = this;
    if (this.press || !e.delta.y || !turns.length) return;
    const y = this.y(e);
    this.preview ??= this.at(y);
    if (Math.sign(e.delta.y) !== Math.sign(this.turned)) this.turned = 0;
    this.turned += e.delta.y / uiScale();
    this.stepped = y;
    if (Math.abs(this.turned) >= WHEEL_STEP) {
      const i = turns.findIndex((x) => x.id === this.preview) - Math.sign(this.turned);
      this.turned = 0;
      this.preview = turns[Math.max(0, Math.min(turns.length - 1, i))].id;
    }
    this.changed(cx);
  }

  // The strip with the marks, and the preview while there is one, in a box as high as the pane.
  draw() {
    const { turns } = this;
    const { current, viewH, strip } = this.p;
    const t = /** @type {Record<string, import("gpui-kit").Color>} */ (theme());
    const n = turns.length;
    const marks = markCount(n, viewH - 2 * (MARGIN + EDGE));
    this.h = marks * PITCH;
    if (!marks) {
      this.leave();
      return div();
    }
    const index = (id) => turns.findIndex((x) => x.id === id);
    const shown = index(this.preview);
    if (shown < 0) this.preview = null;
    const now = index(current);
    const lit = now < 0 ? -1 : markOf(now, n, marks);
    const aimed = shown < 0 ? -1 : markOf(shown, n, marks);
    const over = shown >= 0;
    const top = (viewH - this.h) / 2;
    const rest = alpha(t.muted, over ? 0.7 : 0.35), bright = alpha(t.foreground, 0.85);
    const markAt = (k) => div().absolute().right(3).top(EDGE + k * PITCH + PITCH / 2 - 1).h(2).rounded(1)
      .w((strip - 4) * (k === aimed ? 1 : over ? 0.75 : 0.5)).bg(k === aimed || k === lit ? bright : rest);
    const el = div().id("minimap").absolute().right(0).top(top - EDGE).w(strip).h(this.h + 2 * EDGE).cursor_pointer()
      .on_hover((on, cx) => { if (!on && !this.press) { this.leave(); this.changed(cx); } })
      .on_mouse_move((e, cx) => this.hovered(e, cx))
      .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.pressed(e); this.changed(cx); })
      .on_window_mouse_move((e, cx) => this.moved(e, cx))
      .on_window_mouse_up("left", (e, cx) => this.released(e, cx))
      .on_scroll_wheel((e, cx) => this.wheel(e, cx))
      .children(Array.from({ length: marks }, (_, k) => markAt(k)));
    return div().relative().w(strip).h(viewH).child(el)
      .children(over ? [this.card(t, turns[shown], top + (aimed + 0.5) * PITCH)] : []);
  }

  // The previewed turn, beside its mark. It grows away from the nearer end of the pane, so it needs no height of its own.
  card(t, turn, y) {
    const { width, viewH, strip } = this.p;
    const line = boxPx(18);
    const el = v_flex().id("minimap-preview").absolute().right(strip + 4).w(Math.min(320, width - 2 * strip - 8)).px(12).py(8).gap(4)
      .rounded(10).bg(t.popover).border_1().border_color(t.input).shadow_md().text_size(textPx(12)).line_height(`${line}px`)
      .child(div().w_full().truncate().text_color(t.foreground).child(turn.prompt))
      .when(Boolean(turn.reply), (e) => e.child(div().w_full().max_h(3 * line).overflow_hidden().text_color(t.muted).child(turn.reply)));
    return y < viewH / 2 ? el.top(Math.max(4, y - 16)) : el.bottom(Math.max(4, viewH - y - 16));
  }

  // Debug: the turns and marks last drawn, and which turn (its place in the list, -1: none) is read and previewed.
  dump() {
    const { turns } = this;
    const index = (id) => turns.findIndex((x) => x.id === id);
    return { turns: turns.length, marks: this.h / PITCH, h: this.h, current: index(this.p.current), preview: index(this.preview) };
  }
}
