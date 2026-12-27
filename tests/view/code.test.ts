// Code, diffs, diagrams and output: how they are drawn, and how a person selects text in them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Screen, answer, app, cx, dice, openChat, pass, settle, tool, user } from "./harness.ts";
import type { Chat } from "./harness.ts";
import type { Block } from "../../host/timeline.ts";

const { LineSelect } = await import("../../herdr-app/mods/chat/selection.js");
const { mdChunks } = await import("../../herdr-app/mods/chat/rich.js");
const { codeLineH, textPx } = await import("../../herdr-app/mods/chat/sizes.js");

const numbered = (n: number, word = "line") => Array.from({ length: n }, (_, i) => `${word} ${i + 1}`).join("\n");
const said = (...blocks: Block[]) => ({ items: [user("go"), answer("x", { blocks })] });
const spans = (code: string) => code.split("\n").map((text) => [{ text }]);

// ---- code cards --------------------------------------------------------------------------

test("code: a card names its language and copies all of it; a long one shows the rest on a click", async () => {
  const code = numbered(45);
  const chat = await openChat(said({ type: "code", lang: "ts", code, open: false, lines: spans(code) }));
  assert.match(chat.text, /ts .*line 30 Show all 45 lines/);
  await chat.click("Copy");
  assert.equal(app.clipboard, code);
  assert.equal(chat.screen.has("Copied"), true);
  await pass(2_000);
  assert.equal(chat.screen.has("Copied"), false);
  await chat.click("Show all 45 lines");
  assert.match(chat.text, /line 45 Show less/);
  await chat.click("Show less");
  assert.doesNotMatch(chat.text, /line 31/);
});

test("code: while it streams it is plain, and has its colors once it is complete", async () => {
  const chat = await openChat({ items: [user("go")], state: { phase: "working" } });
  const part = answer("x", { streaming: true, stopReason: undefined, blocks: [{ type: "code", lang: "ts", code: "const x", open: true }] });
  await chat.host.patch({ upsert: [part] });
  const color = (text: string) => chat.screen.all((el) => el.props.text_color !== undefined && el.kids.length === 1 && el.kids[0] === text).at(-1)?.el.props.text_color;
  assert.equal(color("const x"), app.theme.foreground);
  await chat.host.patch({ upsert: [{ ...part, blocks: [{ type: "code", lang: "ts", code: "const x", open: false, lines: [[{ text: "const", fg: "syn:keyword" }, { text: " x" }]] }] }] });
  assert.equal(color("const"), app.theme.ansi5);
});

test("diffs: old and new line numbers, and what was added and removed", async () => {
  const diff = "--- a/x.ts\n+++ b/x.ts\n@@ -4,3 +4,4 @@\n one\n-two\n+2\n+2.5\n three";
  const chat = await openChat({ items: [user("go"), tool("x.ts", { name: "edit", detail: { type: "edit", path: "/work/x.ts", diff, added: 2, removed: 1 } as never })] });
  await chat.click(`#tool-${chat.host.items[1]!.id}`);
  assert.match(chat.text, /@@ -4,3 \+4,4 @@ 4 4 one 5 − two 5 \+ 2 6 \+ 2\.5 6 7 three/);
});

test("output: what was read keeps the file's line numbers, and a running command shows its last lines", async () => {
  const chat = await openChat({ items: [user("go"), tool("a.ts", { name: "read", detail: { type: "read", path: "/work/a.ts", offset: 41 } as never, output: "x\ny\n" })] });
  await chat.click(`#tool-${chat.host.items[1]!.id}`);
  assert.match(chat.text, /41 42 x y Copy output/);
  await chat.host.patch({ state: { phase: "working" }, upsert: [tool("make", { status: "running", output: numbered(9, "step") })] });
  await pass(3_000);
  assert.match(chat.text, /Running make · 3s step 6 step 7 step 8 step 9 Message/);
});

test("diagrams: one that can't be drawn shows as text, with its source on a click", async () => {
  const chat = await openChat(said({ type: "mermaid", source: "graph TD; A-->B", open: false, ascii: spans("[A]->[B]"), error: "no renderer" } as never));
  assert.match(chat.text, /mermaid · shown as text .*\[A\]->\[B\]/);
  assert.doesNotMatch(chat.text, /graph TD/);
  await chat.click("Show source");
  assert.match(chat.text, /graph TD; A-->B/);
});

// ---- a render that the app stopped ----------------------------------------------------------

const CARD = "This view could not be rendered";
const cards = (chat: Chat) => chat.text.split(CARD).length - 1;

test("stopped renders: paragraphs, code and output are drawn again, whichever the app stopped and however often", async () => {
  for (let seed = 1; seed <= 10; seed++) {
    const roll = dice(seed);
    const blocks = Array.from({ length: 1 + roll(5) }, (_, i): Block => (roll(2)
      ? { type: "code", lang: "ts", code: `code ${i}`, open: false, lines: spans(`code ${i}`) } : { type: "markdown", text: `text ${i}` }));
    const chat = await openChat({ items: [user("go"), tool("ls", { output: "the output" }), answer("x", { blocks })] });
    await chat.click("ls");
    const whole = chat.text;
    const left = new Map<string, number>(); // how often the app still stops each view
    app.stops = (view) => {
      const key = view.p.key ?? "minimap";
      const n = left.get(key) ?? roll(4);
      left.set(key, n - 1);
      return n > 0;
    };
    for (let s = 0; s < 12; s++) {
      app.redraws++;
      void chat.text;
      await pass(1_000);
    }
    assert.equal(chat.text, whole, `seed ${seed}`);
    app.stops = () => false;
    chat.host.stop();
  }
});

test("stopped renders: while the machine stays busy the tries get rarer, and the view comes back once it is calm", async () => {
  const chat = await openChat(said({ type: "code", lang: "ts", code: "const x", open: false, lines: spans("const x") }));
  let tries = 0;
  app.stops = (view) => view.p.key?.endsWith(":0") && ++tries > 0;
  void chat.text;
  assert.equal(cards(chat), 1);
  for (let s = 0; s < 300; s++) {
    await pass(1_000);
    void chat.text;
  }
  assert.equal(cards(chat), 1);
  assert.ok(tries >= 10 && tries <= 20, `${tries} tries in 5 minutes`);
  app.stops = () => false;
  await pass(31_000);
  assert.match(chat.text, /const x/);
  assert.equal(cards(chat), 0);
});

test("stopped renders: a view that goes while it waits to be drawn again is forgotten", async () => {
  const chat = await openChat({ items: [user("go"), tool("ls", { output: "the output" })] });
  app.stops = (view) => String(view.p.key).startsWith("out:");
  await chat.click("ls");
  assert.equal(cards(chat), 1);
  await pass(2_000);
  await chat.click("ls");
  assert.equal(cards(chat), 0);
  await pass(5_000);
  assert.equal(chat.view.stopped.views.size, 0);
});

test("stopped renders: the chat itself is drawn again too", async () => {
  const chat = await openChat(said({ type: "markdown", text: "hello" }));
  await pass(5_000);
  void chat.text;
  const { renders } = chat.view;
  chat.view.stopped.began("chat"); // all that a stopped render of the chat leaves behind
  await pass(500);
  void chat.text;
  assert.ok(chat.view.renders > renders);
  assert.equal(chat.view.stopped.views.size, 0);
});

// ---- markdown in pieces --------------------------------------------------------------------

test("markdown: it is split between its paragraphs without losing a line, and never inside a code fence", () => {
  const parts = ["A sentence.", "Two\nlines.", "# Heading", "## Another", "- one\n- two", "- loose\n\n- list", "1. first\n\n   its text", "```js\nlet a;\n\n# no heading\n```",
    "~~~\n```\n\n~~~", "| a | b |\n|---|---|\n| 1 | 2 |", "> quoted", "", "\n"];
  for (let seed = 1; seed <= 400; seed++) {
    const roll = dice(seed);
    const used = Array.from({ length: 1 + roll(8) }, () => parts[roll(parts.length)]!);
    const apart = roll(2) === 1;
    const text = used.join(apart ? "\n\n" : "\n");
    const chunks: { text: string; heading: boolean }[] = mdChunks(text);
    const lines = (s: string) => s.split("\n").filter((l) => l.trim());
    assert.deepEqual(chunks.flatMap((c) => lines(c.text)), lines(text), `seed ${seed}`);
    for (const fenced of used.filter((part) => /^[`~]{3}/.test(part))) assert.ok(chunks.some((c) => c.text.includes(fenced)), `seed ${seed}: ${fenced}`);
    for (const c of chunks.filter((x) => x.heading)) assert.match(c.text, /^#+ [^\n]+$/, `seed ${seed}`);
    if (apart) for (const paragraph of used.filter((part) => /^[AT]/.test(part))) assert.ok(chunks.some((c) => c.text === paragraph), `seed ${seed}: ${paragraph}`);
  }
});

test("markdown: links that are defined at the end of a text keep it in one piece", () => {
  const text = "See [this].\n\nAnd [that].\n\n[this]: https://a\n[that]: https://b";
  assert.deepEqual(mdChunks(text), [{ text, heading: false }]);
});

// ---- selecting -----------------------------------------------------------------------------

const PAD = { x: 12, y: 8 }, LINE = codeLineH(), COLUMN = textPx(7.5);
type Point = { line: number; column: number };

/** Lines that a person selects in with the mouse. */
class Lines {
  copied: string | null = null;
  readonly texts: string[];
  private select = new LineSelect(cx, () => {});

  constructor(texts: string[]) {
    this.texts = texts;
  }

  private mouse(name: string, at: Point, more = {}): void {
    const screen = new Screen(this.select.element({ id: "x", rendered: [], texts: this.texts, t: app.theme, padX: PAD.x, padY: PAD.y, lineH: LINE, onCopy: (text: string) => (this.copied = text), onClear() {} }));
    const local_position = { x: PAD.x + (at.column + 0.2) * COLUMN, y: PAD.y + (at.line + 0.5) * LINE };
    screen.all((el) => name in el.handlers)[0]!.el.handlers[name]!({ local_position, click_count: 1, modifiers: {}, ...more }, cx);
  }
  press(at: Point, more = {}): void {
    this.mouse("on_mouse_down:left", at, more);
  }
  drag(...to: Point[]): void {
    for (const at of to) this.mouse("on_mouse_move", at);
    this.mouse("on_mouse_up:left", to.at(-1)!);
  }
  get selected(): string | null {
    return this.select.selected(this.texts);
  }
}

const TEXTS = ["const total = a + b;", "", "  return total_2;", "}"];
/** Where a point is in the text as a whole. */
const offset = (texts: string[], { line, column }: Point) => texts.slice(0, line).reduce((sum, l) => sum + l.length + 1, 0) + column;

test("selecting: a drag takes what is between its ends, in either direction", () => {
  const all = TEXTS.join("\n");
  for (let seed = 1; seed <= 500; seed++) {
    const roll = dice(seed);
    const anywhere = (): Point => {
      const line = roll(TEXTS.length);
      return { line, column: roll(TEXTS[line]!.length + 1) };
    };
    const lines = new Lines(TEXTS);
    const points = [anywhere(), anywhere(), anywhere()];
    lines.press(points[0]!);
    lines.drag(points[1]!, points[2]!);
    const [from, to] = [offset(TEXTS, points[0]!), offset(TEXTS, points[2]!)].sort((a, b) => a - b);
    assert.equal(lines.selected ?? "", all.slice(from, to), `seed ${seed}`);
    lines.press(points[1]!, { modifiers: { shift: true } });
    const [first, last] = [offset(TEXTS, points[0]!), offset(TEXTS, points[1]!)].sort((a, b) => a - b);
    if (from !== to) assert.equal(lines.selected ?? "", all.slice(first, last), `seed ${seed}: Shift and a click`);
  }
});

test("selecting: a double click takes the word, a drag from it whole words, and a triple click the line", () => {
  const lines = new Lines(TEXTS);
  lines.press({ line: 2, column: 11 }, { click_count: 2 });
  assert.equal(lines.selected, "total_2");
  lines.press({ line: 0, column: 8 }, { click_count: 2 });
  lines.drag({ line: 2, column: 4 });
  assert.equal(lines.selected, "total = a + b;\n\n  return");
  lines.press({ line: 2, column: 11 }, { click_count: 2 });
  lines.drag({ line: 0, column: 2 });
  assert.equal(lines.selected, "const total = a + b;\n\n  return total_2");
  lines.press({ line: 2, column: 3 }, { click_count: 3 });
  assert.equal(lines.selected, "  return total_2;");
});

test("selecting: far down a long text, the line under the pointer, at the height the app drew the lines", () => {
  const texts = Array.from({ length: 600 }, (_, i) => `line ${i}`);
  for (const drawn of [LINE - 0.4, LINE, LINE + 1 / 6]) {
    const select = new LineSelect(cx, () => {});
    const box = () => new Screen(select.element({ id: "x", rendered: [], texts, t: app.theme, padX: PAD.x, padY: PAD.y, lineH: LINE, onCopy() {}, onClear() {} }));
    const content = () => box().all((el) => el.props.cursor_text === true)[0]!.el;
    (content().kids.at(-1) as any).handlers.on_size_change({ width: 8 * COLUMN, height: texts.length * drawn }, cx);
    for (const line of [0, 29, 300, 599]) {
      content().handlers["on_mouse_down:left"]!({ local_position: { x: PAD.x, y: PAD.y + (line + 0.5) * drawn }, click_count: 3, modifiers: {} }, cx);
      assert.equal(select.selected(texts), `line ${line}`, `lines ${drawn} px high`);
    }
  }
});

/** Double-clicks a word in the only code card or output on the screen. */
async function doubleClick(chat: Chat, at: Point): Promise<void> {
  const [content] = chat.screen.all((el) => el.props.cursor_text === true);
  const [lines] = [...content!.el.kids].slice(-1) as any[];
  lines.handlers.on_size_change({ width: 10 * COLUMN, height: 20 }, cx);
  content!.el.handlers["on_mouse_down:left"]!({ local_position: { x: PAD.x + at.column * COLUMN, y: PAD.y + (at.line + 0.5) * LINE }, click_count: 2, modifiers: {} }, cx);
  await settle();
}

test("selecting in a card: Ctrl+C copies what is selected, and Esc gives the keyboard back", async () => {
  const code = "let a = 1;";
  const chat = await openChat(said({ type: "code", lang: "ts", code, open: false, lines: spans(code) }));
  await doubleClick(chat, { line: 0, column: 1 });
  await chat.press("ctrl-c");
  assert.equal(app.clipboard, "let");
  assert.match(chat.text, /Copied 3 characters/);
  await chat.press("escape");
  await chat.type("hi");
  assert.equal(chat.typed, "hi");
});

test("selecting in an output: new output clears the selection, since its lines may be others", async () => {
  const chat = await openChat({ items: [user("go"), tool("ls", { output: "aaaa bbbbb" })] });
  const item = chat.host.items[1]!;
  await chat.click("ls");
  await doubleClick(chat, { line: 0, column: 1 });
  await chat.host.patch({ upsert: [answer("Something else.")] });
  assert.equal(chat.view.codeSel.get(`out:${item.id}`).selected(["aaaa bbbbb"]), "aaaa");
  await chat.host.patch({ upsert: [{ ...item, output: "0\naaaa bbbbb" } as never] });
  assert.equal(chat.view.codeSel.get(`out:${item.id}`).selected(["0", "aaaa bbbbb"]), null);
});
