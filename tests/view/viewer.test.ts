// The picture viewer: a picture in a dialog, to zoom and to move.
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { Screen, app, cx, dice, settle, launcher } from "./harness.ts";

const { default: HerdrChat } = await import("../../herdr-app/mods/chat/main.js");
const { readSvgSize, scaledSvg } = await import("../../herdr-app/mods/chat/viewer.js");

type Point = { x: number; y: number };
type Box = Point & { w: number; h: number };

/** A picture in the viewer, and the window around it. All sizes are in points of the window. */
class Viewer {
  readonly view: any = new HerdrChat();
  frame = { width: 800, height: 500 };

  constructor(picture: { path: string; w?: number; h?: number }) {
    app.props = { overlay: "overlay-1", viewer: { want: [900, 600], ...picture } };
    app.overlays = [{ id: "overlay-1", spec: {} }];
    this.view.init({ launcher: launcher() }, cx);
  }

  get screen(): Screen {
    for (;;) {
      const screen = new Screen(this.view.render(cx));
      const redraws = app.redraws;
      screen.all((el) => el.props.id === "viewer-frame")[0]!.el.handlers.on_size_change!(this.frame, cx);
      if (app.redraws === redraws) return screen;
    }
  }

  /** Where the picture is in its frame, and what is drawn. */
  get picture(): Box & { path: string } {
    const { el, around } = this.screen.all((x) => x.type === "image").at(-1)!;
    const { left, top, w, h } = around.at(-1)!.props;
    const zoom = app.settings.zoom as number;
    return { x: left * zoom, y: top * zoom, w: w * zoom, h: h * zoom, path: el.args[0] };
  }

  private at(name: string) {
    return this.screen.all((el) => name in el.handlers)[0]!.el.handlers[name]!;
  }
  wheel(delta: Point, { over = { x: 400, y: 250 }, zoom = false } = {}): void {
    this.at("on_scroll_wheel")({ delta, local_position: over, modifiers: { control: zoom } }, cx);
  }
  drag(by: Point): void {
    const from = { x: 300, y: 200 };
    this.at("on_mouse_down:left")({ local_position: from, position: { x: 1_000, y: 900 } }, cx);
    this.at("on_mouse_move")({ position: { x: 1_000 + by.x, y: 900 + by.y } }, cx);
    this.at("on_mouse_up:left")({}, cx);
  }
  key(key: string, modifiers = {}): void {
    this.at("on_key_down")({ key, modifiers }, cx);
  }
}

let viewer: Viewer;
beforeEach(() => (viewer = new Viewer({ path: "data/pi-chat/shot.png", w: 1_600, h: 800 })));
const close = (a: number, b: number, slack = 1.5) => Math.abs(a - b) <= slack;

test("a picture opens as large as the window lets it, in the middle", () => {
  const { x, y, w, h } = viewer.picture;
  assert.deepEqual([x, y, w, h], [0, 50, 800, 400]);
  assert.match(viewer.screen.text, /shot\.png .*50 %/);
});

test("the keys and the buttons zoom, and Fit goes back", () => {
  viewer.key("1");
  assert.equal(viewer.picture.w, 1_600);
  viewer.key("+");
  assert.equal(viewer.picture.w, 2_000);
  viewer.key("+", { control: true });
  assert.equal(viewer.picture.w, 2_000, "Ctrl++ is the app's own zoom");
  viewer.key("-");
  viewer.screen.click("Zoom out (-)");
  assert.equal(viewer.picture.w, 1_280);
  viewer.screen.click("#viewer-fit");
  assert.equal(viewer.picture.w, 800);
  viewer.screen.click("Close (Esc)");
  assert.equal(app.overlays.length, 0);
});

test("a drag moves a large picture as far as the pointer moved", () => {
  viewer.key("1");
  const before = viewer.picture;
  viewer.drag({ x: 100, y: 50 });
  const after = viewer.picture;
  assert.deepEqual([after.x - before.x, after.y - before.y], [100, 50]);
});

test("whatever a person does, the picture covers its frame or sits in the middle of it", () => {
  for (let seed = 1; seed <= 60; seed++) {
    const roll = dice(seed);
    app.settings.zoom = [0.8, 1, 1.25][roll(3)]!;
    viewer = new Viewer({ path: "data/pi-chat/shot.png", w: 50 + roll(4_000), h: 50 + roll(4_000) });
    const anywhere = () => ({ x: roll(viewer.frame.width), y: roll(viewer.frame.height) });
    const some = () => ({ x: roll(800) - 400, y: roll(800) - 400 });
    const events: [string, () => void][] = [
      ["zoom by the wheel", () => viewer.wheel({ x: 0, y: roll(160) - 80 }, { over: anywhere(), zoom: true })],
      ["scroll", () => viewer.wheel(some())],
      ["drag", () => viewer.drag(some())],
      ["a key", () => viewer.key("+-01"[roll(4)]!)],
      ["another window size", () => (viewer.frame = { width: 200 + roll(1_200), height: 200 + roll(800) })],
      ["another zoom of the app", () => (app.settings.zoom = [0.8, 1, 1.25][roll(3)]!)],
    ];
    for (let step = 1; step <= 25; step++) {
      const [name, event] = events[roll(events.length)]!;
      event();
      const { x, y, w, h } = viewer.picture;
      for (const [from, size, frame] of [[x, w, viewer.frame.width], [y, h, viewer.frame.height]] as const) {
        const fine = size > frame + 2 ? from <= 1.5 && from + size >= frame - 1.5 : close(from + size / 2, frame / 2, 2.5);
        assert.ok(fine, `run ${seed}, step ${step}, ${name}: from ${from}, ${size} long in a frame of ${frame}`);
      }
    }
  }
});

test("zooming by the wheel keeps the point under the pointer, as far as the picture still covers its frame", () => {
  viewer.key("1");
  for (let seed = 1; seed <= 200; seed++) {
    const roll = dice(seed);
    const over = { x: 200 + roll(400), y: 150 + roll(200) };
    const before = viewer.picture;
    viewer.wheel({ x: 0, y: roll(60) - 25 }, { over, zoom: true });
    const after = viewer.picture;
    for (const [at, from, size, to, sizeNow, frame] of [[over.x, before.x, before.w, after.x, after.w, 800], [over.y, before.y, before.h, after.y, after.h, 500]] as const) {
      if (sizeNow <= frame) continue; // it sits in the middle: the test above
      const stays = at - ((at - from) / size) * sizeNow;
      assert.ok(close(to, Math.min(0, Math.max(frame - sizeNow, stays)), 3), `seed ${seed}: from ${to}, not ${stays}`);
    }
  }
});

test("a diagram that is zoomed in is drawn from a larger copy, so it stays sharp", async () => {
  const svg = '<?xml version="1.0"?><svg width="400" height="200" class="x"><rect/></svg>';
  app.files.set(`${app.appHome}/data/pi-chat/mermaid/1.svg`, svg);
  viewer = new Viewer({ path: "data/pi-chat/mermaid/1.svg" });
  await settle();
  assert.equal(viewer.picture.w, 800);
  viewer.key("1");
  await settle();
  assert.equal(viewer.picture.path, "data/pi-chat/mermaid/1.svg");
  for (let i = 0; i < 6; i++) viewer.key("+");
  await settle();
  const { path } = viewer.picture;
  assert.match(path, /^data\/pi-chat\/zoom\/.*@4x\.svg$/);
  assert.equal(app.files.get(`${app.appHome}/${path}`), '<?xml version="1.0"?><svg width="1600" height="800" viewBox="0 0 400 200" class="x"><rect/></svg>');
});

test("the size of a diagram: its width and height, else its viewBox", async () => {
  const size = (text: string) => (app.files.set("/x.svg", text), readSvgSize("/x.svg"));
  assert.deepEqual(await size('<svg width="300px" height="150" viewBox="0 0 10 10">'), { w: 300, h: 150 });
  assert.deepEqual(await size('<svg viewBox="-5 0 640.5 480">'), { w: 640.5, h: 480 });
  assert.equal(await size("<svg>"), null);
  assert.equal(scaledSvg("no picture", { w: 1, h: 1 }, 2), null);
});
