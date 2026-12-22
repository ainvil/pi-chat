// The scrolling of a conversation (timeline.js), on generated ones: whatever happens around what a person reads,
// it stays where it is; at the bottom, the newest stays in view.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Screen, app, cx, dice } from "./harness.ts";
import { element } from "../fake-herdr/element.ts";

const { Timeline } = await import("../../herdr-app/mods/chat/timeline.js");

type Row = { id: string; kind: "group"; chars: number; lines: number };
/** Where a row is on the screen: its upper and lower edge, in points from the top of the timeline. */
type Place = { id: string; top: number; bottom: number };

/** A pane with a timeline in it. Rows wrap: the narrower the pane, the taller they are. */
class Pane {
  rows: Row[] = [];
  width = 700;
  height = 600;
  zoom = 1;
  /** The size of the text: only the rows with an odd number of lines are text. */
  sizes = { textSize: 15 };
  private drawnWidth = 0;
  private ids = 0;
  /** The size that each row on the screen last reported: as in Herdr, it reports only another one. */
  private reported = new Map<string, string>();
  private roll: (n: number) => number;
  readonly timeline = new Timeline("timeline", () => this.zoom);

  constructor(roll: (n: number) => number) {
    this.roll = roll;
  }

  /** Mostly short rows, and now and then one taller than the pane. */
  row(): Row {
    return { id: `r${++this.ids}`, kind: "group", chars: this.roll(5) ? this.roll(600) : this.roll(9_000), lines: 1 + this.roll(4) };
  }

  heightOf(row: Row): number {
    const k = row.lines % 2 ? this.sizes.textSize / 15 : 1;
    return 20 * k * Math.max(row.lines, Math.ceil((row.chars * 7 * k) / this.width));
  }

  /** Draws until nothing changes any more, and returns the rows as a person then sees them. */
  draw(): Place[] {
    for (let frame = 0; frame < 50; frame++) {
      const redraws = app.redraws;
      const screen = new Screen(this.timeline.view(this.rows, () => element("row"), { sizes: this.sizes }));
      const size = (height: number) => ({ width: this.width * this.zoom, height: height * this.zoom });
      screen.all((el) => el.props.id === "timeline")[0]!.el.handlers.on_size_change!(size(this.height), cx);
      if (this.drawnWidth !== this.width) cx.notify(); // the chat around it does that (main.js)
      this.drawnWidth = this.width;
      const drawn = screen.all((el) => /^row-/.test(String(el.props.id))).map(({ el, around }) => ({ el, column: around.at(-1)!, row: this.byId(String(el.props.id).slice(4)) }));
      const before = this.reported;
      this.reported = new Map(drawn.map(({ row }) => [row.id, JSON.stringify(size(this.heightOf(row)))]));
      for (const { el, row } of drawn) if (before.get(row.id) !== this.reported.get(row.id)) el.handlers.on_size_change!(size(this.heightOf(row)), cx);
      if (app.redraws !== redraws) continue;
      const { top, bottom } = drawn[0]!.column.props as { top?: number; bottom?: number };
      let edge = top ?? this.height - bottom! - drawn.reduce((sum, { row }) => sum + this.heightOf(row), 0);
      return drawn.map(({ row }) => ({ id: row.id, top: edge, bottom: (edge += this.heightOf(row)) }));
    }
    throw new Error("the timeline never comes to rest");
  }

  private byId(id: string): Row {
    return this.rows.find((row) => row.id === id)!;
  }

  get total(): number {
    return this.rows.reduce((sum, row) => sum + this.heightOf(row), 0);
  }
}

/** What can happen to a conversation while a person reads it. Each says whether what is on screen may move. */
const EVENTS: Record<string, (pane: Pane, roll: (n: number) => number) => void> = {
  "a new row": (pane) => void pane.rows.push(pane.row()),
  "the last row grows": (pane, roll) => void (pane.rows.at(-1)!.chars += roll(800)),
  "the last row shrinks": (pane, roll) => void (pane.rows.at(-1)!.chars = roll(pane.rows.at(-1)!.chars + 1)),
  "older rows arrive": (pane, roll) => {
    pane.rows.unshift(...Array.from({ length: 1 + roll(30) }, () => pane.row()));
    pane.timeline.prepended();
  },
  "the pane gets another width": (pane, roll) => void (pane.width = 300 + roll(900)),
  "the zoom changes": (pane, roll) => void (pane.zoom = Math.max(0.5, pane.zoom + (roll(2) ? 0.1 : -0.1))),
};

function* runs(count: number, steps: number): Generator<{ pane: Pane; roll: (n: number) => number; name: string; event: () => void }> {
  for (let seed = 1; seed <= count; seed++) {
    const roll = dice(seed);
    const pane = new Pane(roll);
    pane.rows = Array.from({ length: 1 + roll(80) }, () => pane.row());
    pane.draw();
    for (let step = 1; step <= steps; step++) {
      const kind = Object.keys(EVENTS)[roll(Object.keys(EVENTS).length)]!;
      yield { pane, roll, name: `run ${seed}, step ${step}: ${kind}`, event: () => EVENTS[kind]!(pane, roll) };
    }
  }
}

test("at the bottom: the last row ends at the bottom of the pane, whatever happens", () => {
  for (const { pane, name, event } of runs(600, 25)) {
    event();
    const places = pane.draw();
    const last = places.at(-1)!;
    assert.equal(last.id, pane.rows.at(-1)!.id, name);
    if (pane.total >= pane.height) assert.equal(Math.round(last.bottom), pane.height, name);
    else assert.equal(places[0]!.top, 0, `${name}: a short conversation starts at the top`);
  }
});

test("scrolled up: what a person reads stays where it is, whatever happens", () => {
  for (const { pane, roll, name, event } of runs(150, 25)) {
    pane.timeline.scrollBy((roll(3_000) - 1_000) * pane.zoom);
    const before = pane.draw();
    if (pane.timeline.sticky) continue;
    const read = before.find((x) => x.top >= 0 && x.top < pane.height)!;
    event();
    const after = pane.draw().find((x) => x.id === read?.id);
    if (!read || pane.timeline.sticky) continue;
    const atAnEnd = pane.timeline.top === 0 || pane.timeline.top >= pane.timeline.total - pane.height - 2;
    if (!atAnEnd) assert.ok(after && Math.abs(after.top - read.top) <= 1, `${name}: ${read.id} moved from ${read.top} to ${after?.top}`);
  }
});

test("the rows drawn fill the pane, wherever a person scrolls", () => {
  for (const { pane, roll, name, event } of runs(100, 25)) {
    event();
    pane.timeline.scrollBy(roll(5_000) - 2_500);
    const places = pane.draw();
    if (pane.total < pane.height) continue;
    assert.ok(places[0]!.top <= 1 && places.at(-1)!.bottom >= pane.height - 1, `${name}: rows from ${places[0]!.top} to ${places.at(-1)!.bottom}`);
    places.slice(1).forEach((place, i) => assert.equal(place.top, places[i]!.bottom, name));
  }
});

test("another text size: the newest stays in view at the bottom, and scrolled up, what a person reads stays where it is", () => {
  for (let seed = 1; seed <= 400; seed++) {
    const roll = dice(seed);
    const pane = new Pane(roll);
    pane.rows = Array.from({ length: 1 + roll(80) }, () => pane.row());
    pane.draw();
    for (let step = 1; step <= 10; step++) {
      const name = `run ${seed}, step ${step}`;
      if (roll(4)) pane.timeline.scrollBy(roll(3_000) - 1_000);
      const before = pane.draw();
      const atBottom = pane.timeline.sticky;
      pane.sizes = { textSize: 10 + roll(15) };
      const after = pane.draw();
      if (pane.total >= pane.height) assert.ok(after[0]!.top <= 1 && after.at(-1)!.bottom >= pane.height - 1, `${name}: rows from ${after[0]!.top} to ${after.at(-1)!.bottom}`);
      if (atBottom) {
        assert.equal(after.at(-1)!.id, pane.rows.at(-1)!.id, name);
        continue;
      }
      // Not where one long message covers most of the pane: as it shrinks, rows above it come into view, and shrink too.
      const read = before.find((x) => x.top >= 0 && x.top < pane.height / 2);
      const now = after.find((x) => x.id === read?.id);
      const atAnEnd = pane.timeline.sticky || pane.timeline.top === 0 || pane.timeline.top >= pane.timeline.total - pane.height - 2;
      if (read && !atAnEnd) assert.ok(now && Math.abs(now.top - read.top) <= 1, `${name}: ${read.id} moved from ${read.top} to ${now?.top}`);
    }
  }
});

test("a row that a person jumped to is at the top of the pane, or as near as the rows after it allow, whatever happens", () => {
  for (const { pane, roll, name, event } of runs(150, 25)) {
    if (pane.timeline.pin === null) pane.timeline.pinTo(pane.rows[roll(pane.rows.length)]!.id);
    const { pin } = pane.timeline;
    const fitted = pane.total <= pane.height; // then it follows the end instead
    event();
    const places = pane.draw();
    if (fitted || pane.total <= pane.height) continue;
    const at = pane.rows.findIndex((row) => row.id === pin);
    const below = pane.rows.slice(at).reduce((sum, row) => sum + pane.heightOf(row), 0);
    const place = places.find((x) => x.id === pin);
    assert.ok(place && Math.abs(place.top - Math.max(0, pane.height - below)) <= 1, `${name}: ${pin} is at ${place?.top}, with ${below} from its top to the end`);
  }
});
