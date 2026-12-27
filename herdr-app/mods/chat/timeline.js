// The timeline's own scroller. Only the rows on screen (plus some margin)
// are built, as ordinary elements, so cards can have their own click and
// hover handlers (rows of the app's virtual lists can't). Each row's height
// is measured with on_size_change once drawn; unmeasured rows use an
// estimate. While sticky, the last row's bottom is pinned to the viewport's
// bottom (absolute bottom 0), so a growing streamed answer needs no second
// layout pass. Scrolling up unsticks; reaching the bottom sticks again.
// A prompt that the person jumped to (`pin`) stays at the top of the view while the rows around it
// are measured, until they scroll. Below a page of earlier items (`more`: newer ones aren't
// loaded), reaching the bottom doesn't stick: it isn't the conversation's end.
// A new row is drawn in the frame that makes room for it, with no fade: the
// rows above move at once, so a fade would show a blank hole first (#16).
//
// Every height and offset here is in layout px, the unit top() and bottom()
// take. What the window reports (on_size_change, a wheel's delta) is in window
// pt, layout px × the UI zoom: `scale()` (the mod's, util.js uiScale) converts
// each one where it's read (#28). A row's height in layout px doesn't change
// with the zoom (its text sizes are layout px), so a stored height stays right
// across a zoom change; the viewport's doesn't, so viewH is derived from its
// reported height at the current scale.

import { div } from "gpui-kit";
import { v_flex } from "gpui-base";

const OVERSCAN = 400;
const EST = { user: 80, assistant: 120, thinking: 34, tool: 44, notice: 32, custom: 56, group: 40, footer: 32, activity: 38 };

export class Timeline {
  // scale(): window pt per layout px, read when a size or a wheel event comes in.
  constructor(id, scale) {
    this.id = id;
    this.scale = scale;
    this.heights = new Map();
    this.widths = new Map(); // row id → the width (layout px) its height was measured at
    this.offsets = new Map();
    this.sticky = true;
    this.top = 0;
    this.total = 0;
    this.pin = null; // the id of the row held at the top
    this.opened = null; // the id of the row that is pinned because it opened at the end of the conversation
    this.growing = false; // that row isn't measured yet since it opened
    this.more = false;
    this.shown = [];
    this.viewPt = 0; // the viewport's height as reported (window pt)
    this.anchor = null; // history went in front: {rows: [{id, dy}] on screen then, laid: `laid` then}
    this.laid = null; // the last view()'s layout: {items, offs (layout px)}
    this.sizes = null; // the sizes (sizes.js) the rows were last laid out with
    this.heightsSeen = null; // debug only (trace()): row id → [[ms, height]…], the heights it was measured at
  }

  get viewH() {
    return this.viewPt / this.scale();
  }

  h(r) {
    return this.heights.get(r.id) ?? EST[r.kind === "item" ? r.item.kind : r.kind] ?? 60;
  }

  scrollBy(dy) {
    this.pin = null;
    if (this.sticky && dy > 0) {
      this.sticky = false;
      this.top = Math.max(0, this.total - this.viewH);
    }
    if (this.sticky) return;
    this.top -= dy;
    if (this.top < 0) this.top = 0;
    // Only on the way down: a small movement up must leave the bottom (#143). A chat that fits always sticks.
    if (!this.more && (this.total <= this.viewH || (dy < 0 && this.top >= this.total - this.viewH - 2))) this.sticky = true;
  }

  // Debug: the rows built, in order, each with its y in the viewport (layout px).
  rowsAt() {
    return [...this.offsets].map(([id, o]) => ({ id, y: Math.round(o - this.top) }));
  }

  // Where the row `id` is in the viewport (layout px), null when it isn't built.
  rowAt(id) {
    const o = this.offsets.get(id);
    return o === undefined ? null : { y: o - this.top, h: this.heights.get(id) ?? 0 };
  }

  trace(debug) {
    this.heightsSeen = debug.trace();
  }

  toBottom() {
    this.sticky = true;
    this.pin = null;
  }

  // Puts this row at the top of the view, or as near to it as the rows after it allow.
  pinTo(id) {
    this.sticky = false;
    this.pin = id;
    this.opened = null;
    this.growing = false;
    this.anchor = null;
  }

  // A row is about to open to more text. At the end of the conversation it would grow upward, and its start would leave the view.
  opening(id) {
    if (!this.sticky) return;
    this.pinTo(id);
    this.opened = id;
    this.growing = true;
  }

  // The row closes again. Unless the person has scrolled since it opened, the view goes back to the end.
  closing(id) {
    if (this.pin === id) this.toBottom();
  }

  // The pinned row is gone. If it was pinned because it opened, the person never left the end, so the view goes back there.
  unpin() {
    if (this.pin !== null && this.pin === this.opened) this.toBottom();
    this.pin = null;
  }

  // The prompts laid out, each with its y in the viewport.
  prompts() {
    const { items, offs } = this.laid ?? { items: [], offs: [] };
    return items.map((it, i) => ({ it, y: offs[i] - this.top })).filter(({ it }) => it.kind === "item" && it.item.kind === "user");
  }

  // The prompt nearest to the view's top, above it (dir < 0) or below it; null when none is laid out.
  // One that sits at the top is neither.
  promptFrom(dir) {
    const prompts = this.prompts();
    const found = dir < 0 ? prompts.filter(({ y }) => y < -1).at(-1) : prompts.find(({ y }) => y > 1);
    return found?.it.id ?? null;
  }

  // The last prompt that is at the view's top or above it: null when none is laid out.
  promptAtTop() {
    return this.prompts().filter(({ y }) => y <= 1).at(-1)?.it.id ?? null;
  }

  // Whether the rows from this one on are too short to fill the view: then it can't reach the top.
  nearEnd(id) {
    const i = this.laid?.items.findIndex((it) => it.id === id) ?? -1;
    return i >= 0 && !this.more && this.laid.offs[i] > this.total - this.viewH;
  }

  // Items were put in front (history): keep what's on screen where it is. The
  // next view() finds one of the rows shown now and puts it back at the same
  // y. (The items themselves don't say how much room they take: tools and
  // thinking fold into groups, and some items draw nothing.) When none of them
  // is left (all regrouped), top moves by as much as the first row that was
  // there before did: the estimated height of the new rows in front of it.
  prepended() {
    if (this.sticky) return;
    this.anchor = { rows: this.shown.map((id) => ({ id, dy: (this.offsets.get(id) ?? 0) - this.top })), laid: this.laid };
  }

  // The view's top after a prepend, laid out at `offs` now (null: leave it).
  anchored(items, offs) {
    const index = new Map(items.map((it, i) => [it.id, i]));
    const kept = this.anchor.rows.find((x) => index.has(x.id));
    if (kept) return offs[index.get(kept.id)] - kept.dy;
    const was = this.anchor.laid;
    if (!was) return null;
    const before = new Map(was.items.map((it, i) => [it.id, i]));
    const i = items.findIndex((it) => before.has(it.id));
    return i < 0 ? null : this.top + offs[i] - was.offs[before.get(items[i].id)];
  }

  /**
   * items: the rows (rows.js); row(r): its element; onNearTop(): page older
   * items; onNearBottom(): page newer items, which exist when `more`; onScroll(): the mouse wheel moved the rows;
   * sizes: those the rows are drawn with (sizes.js).
   * @param {any[]} items @param {(r: any) => any} row
   * @param {{onNearTop?: (() => void) | null, onNearBottom?: (() => void) | null, more?: boolean, onScroll?: (() => void) | null, sizes?: object | null}} [options]
   */
  view(items, row, { onNearTop = null, onNearBottom = null, more = false, onScroll = null, sizes = null } = {}) {
    // Other sizes lay every row out again, as another width does. The heights stay until then: a row
    // that comes out as tall as before reports nothing.
    if (sizes !== this.sizes) this.widths = new Map([...this.widths.keys()].map((id) => [id, 0]));
    this.sizes = sizes;
    let total = 0;
    const offs = new Array(items.length);
    for (let i = 0; i < items.length; i++) {
      offs[i] = total;
      total += this.h(items[i]);
    }
    this.total = total;
    if (this.anchor) {
      const top = this.sticky ? null : this.anchored(items, offs);
      if (top != null) this.top = top;
      this.anchor = null;
    }
    this.more = more;
    this.laid = { items, offs };
    if (this.pin !== null) {
      const i = items.findIndex((it) => it.id === this.pin);
      if (i < 0) this.unpin();
      // The whole conversation fits: there is nowhere to scroll, so it goes on following.
      // A row that opens may take it past the view's height, which shows once the row is measured.
      else if (!this.growing && !more && total <= this.viewH && items.every((it) => this.heights.has(it.id))) this.toBottom();
      else this.top = offs[i];
    }
    const rows = [];
    let place;
    if (this.sticky || total <= this.viewH) {
      let used = 0;
      let i = items.length - 1;
      while (i >= 0 && used < this.viewH + OVERSCAN) used += this.h(items[i--]);
      for (let k = i + 1; k < items.length; k++) rows.push(k);
      this.top = Math.max(0, total - this.viewH);
      place = (e) => (total <= this.viewH ? e.top(0) : e.bottom(0));
    } else {
      this.top = Math.max(0, Math.min(this.top, total - this.viewH));
      let i = 0;
      while (i < items.length && offs[i] + this.h(items[i]) < this.top - OVERSCAN) i++;
      const first = i < items.length ? offs[i] : 0;
      while (i < items.length && offs[i] < this.top + this.viewH + OVERSCAN) rows.push(i++);
      place = (e) => e.top(first - this.top);
    }
    this.offsets = new Map(rows.map((i) => [items[i].id, offs[i]]));
    this.shown = rows.map((i) => items[i].id);
    if (this.top < 300 && onNearTop && !this.sticky) onNearTop();
    else if (this.sticky && total < this.viewH && onNearTop) onNearTop();
    if (more && this.top > total - this.viewH - 300) onNearBottom?.();
    const measured = (it) => div().id(`row-${it.id}`).w_full()
      .child(row(it)).on_size_change((s, cx) => {
      const h = s.height / this.scale();
      const w = s.width / this.scale();
      const old = this.heights.get(it.id);
      const rewrapped = Math.abs((this.widths.get(it.id) ?? w) - w) >= 0.5; // the pane's width, the zoom or the sizes changed
      this.widths.set(it.id, w);
      if (old !== undefined && Math.abs(old - h) < 0.01) return;
      const was = this.h(it); // the height it was laid out with: its last measure, else the estimate
      this.heights.set(it.id, h);
      if (this.opened === it.id) this.growing = false;
      const fitted = this.total <= this.viewH; // the rows were placed from the top
      this.total += h - was;
      this.heightsSeen?.add(it.id, Math.round(h));
      // The rows after it move by as much, so their offsets (a prepend's anchor) do too.
      const off = this.offsets.get(it.id);
      if (off !== undefined) {
        for (const [id, o] of this.offsets) if (o > off) this.offsets.set(id, o + h - was);
        // A row whose top is above the view changed size: keep what's on screen still.
        const entirelyAbove = off + was <= this.top;
        const straddles = off < this.top && !entirelyAbove;
        // A straddling row keeps its bottom (the view moves) when it shrank (a "Show less" stays
        // under the pointer), rewrapped to a new width (zoom, resize) or was first measured (its
        // estimate corrected). Only one whose content grew keeps its top: it grows downward, and
        // the text being read stays put (#91).
        const keepsBottom = straddles && (h < was || rewrapped || old === undefined);
        if (!this.sticky && (entirelyAbove || keepsBottom)) this.top += h - was;
      }
      // Sticky, a known row growing needs no redraw: it's pinned to the bottom, or all rows still
      // fit. One that takes the rows past the view's height does: they were placed from the top
      // (#134). So does one that got shorter: the rows above it may no longer fill the view.
      const outgrew = fitted && this.total > this.viewH;
      if (!this.sticky || old === undefined || rewrapped || h < was || outgrew) cx.notify();
    });
    return div().id(this.id).relative().flex_1().min_h(0).w_full().overflow_hidden()
      .on_size_change((s, cx) => {
        if (s.height === this.viewPt) return;
        this.viewPt = s.height;
        cx.notify();
      })
      .on_scroll_wheel((e, cx) => {
        const before = [this.top, this.sticky];
        this.scrollBy(e.delta.y / this.scale()); // window pt: the content follows the finger
        if (before[0] === this.top && before[1] === this.sticky) return;
        onScroll?.();
        cx.notify();
      })
      .child(place(v_flex().absolute().left(0).right(0)).children(rows.map((i) => measured(items[i]))));
  }
}
