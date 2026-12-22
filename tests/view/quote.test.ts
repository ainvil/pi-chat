// Quoting an answer: text selected in it, and the "Quote" button that puts it in the composer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { answer, app, cx, dice, openChat, settle, thinking, user } from "./harness.ts";
import type { Chat } from "./harness.ts";
import type { AssistantItem } from "../../host/timeline.ts";

const { asQuote, cutMarkdown, Quote } = await import("../../herdr-app/mods/chat/quote.js");

/** The paragraph whose Markdown is `md`. */
const paragraph = (chat: Chat, md: string) => chat.screen.all((el) => el.type === "TextView" && el.kids[0] === md)[0]!.el;

/** Where the answers' top left corner is in the window. */
const CORNER = { x: 300, y: 200 };

/**
 * Selects text with one drag: `parts` are the paragraphs' Markdown, each with what is selected in it. As in Herdr, the
 * release comes first, then each paragraph reports its part, with the place of the pointer.
 */
async function select(chat: Chat, parts: [md: string, text: string][], to = { x: 400, y: 260 }): Promise<void> {
  for (const { el } of chat.screen.all((x) => "on_window_mouse_up" in x.handlers)) {
    el.handlers.on_window_mouse_up!({ position: to, local_position: { x: to.x - CORNER.x, y: to.y - CORNER.y } }, cx);
  }
  for (const [md, text] of parts) {
    const start = md.indexOf(text);
    paragraph(chat, md).handlers.on_selection_change!({ text, range: { start, end: start + text.length }, position: to }, cx);
  }
  await settle();
}

const buttons = (chat: Chat) => chat.screen.all((el) => el.props.id === "quote");

/** Presses the button. As in Herdr, the press also clears the selection, and the paragraphs report that after it. */
async function pressQuote(chat: Chat): Promise<void> {
  const [button] = buttons(chat);
  assert.ok(button, "there is a Quote button");
  const texts = chat.screen.all((el) => "on_selection_change" in el.handlers);
  button.el.handlers["on_mouse_down:left"]!({}, cx);
  for (const { el } of texts) el.handlers.on_selection_change!(null, cx);
  await settle();
}

test("quote: the selected text goes into the composer as a quote, and the person types the reply under it", async () => {
  const md = "Run `npm test` first. Then push.";
  const chat = await openChat({ items: [answer(md)] });
  assert.equal(buttons(chat).length, 0);
  app.focus = null;
  await select(chat, [[md, "Run `npm test` first."]]);
  await pressQuote(chat);
  assert.equal(chat.typed, "> Run `npm test` first.\n\n");
  assert.equal(buttons(chat).length, 0, "the button is gone");
  await chat.type("Why?");
  await chat.press("enter");
  assert.deepEqual(chat.host.requests("send"), [{ text: "> Run `npm test` first.\n\nWhy?", mode: "auto" }]);
});

test("quote: it goes after what the composer holds, also after another quote", async () => {
  const md = "One thing. Another thing.";
  const chat = await openChat({ items: [answer(md)] });
  await chat.type("Two notes.");
  for (const text of ["One thing.", "Another thing."]) {
    await select(chat, [[md, text]]);
    await pressQuote(chat);
  }
  assert.equal(chat.typed, "Two notes.\n\n> One thing.\n\n> Another thing.\n\n");
});

test("quote: a drag over several paragraphs quotes them in their order, whichever reports first", async () => {
  const chat = await openChat({ items: [answer("First one.\n\nSecond one."), answer("Third one.")] });
  await select(chat, [["Third one.", "Third"], ["Second one.", "Second one."], ["First one.", "one."]]);
  assert.equal(buttons(chat).length, 1);
  await pressQuote(chat);
  assert.equal(chat.typed, "> one.\n>\n> Second one.\n>\n> Third\n\n");
});

test("quote: a path that is drawn as a link is quoted as the agent wrote it", async () => {
  const chat = await openChat({ items: [answer("See `a.ts:3` and **`b.ts` or [c](https://x.y)**.\n\n- `d.ts`\n- e")] });
  const first = "See [`a.ts:3`](<a.ts:3>) and **[`b.ts`](<b.ts>) or [c](https://x.y)**.";
  const list = "- [`d.ts`](<d.ts>)\n- e";
  for (const [parts, quote] of [
    [[[first, "a.ts:3"]], "> `a.ts:3`"],
    [[[first, "ts:3`](<a.ts:3>) and **[`b"]], "> `ts:3` and **`b`**"],
    [[[first, "b.ts`](<b.ts>) or [c"], [list, "d.ts`](<d.ts>)\n- e"]], "> **`b.ts` or [c](https://x.y)**\n>\n> - `d.ts`\n> - e"],
  ] as [[string, string][], string][]) {
    await select(chat, parts);
    assert.equal(chat.view.quote.text(chat.view.store.items).trimEnd(), quote);
    chat.view.quote.clear();
  }
});

test("quote: without a place in the Markdown, the text as it reads", async () => {
  const md = "Fish &amp; chips.";
  const chat = await openChat({ items: [answer(md)] });
  paragraph(chat, md).handlers.on_selection_change!({ text: "Fish & chips." }, cx);
  await settle();
  await pressQuote(chat);
  assert.equal(chat.typed, "> Fish & chips.\n\n");
});

test("quote: the button is under the end of the selection, at any zoom", async () => {
  for (const zoom of [1, 1.5]) {
    app.settings.zoom = zoom;
    const chat = await openChat({ items: [answer("Some text.")] });
    await select(chat, [["Some text.", "text"]], { x: 390, y: 260 });
    const at = buttons(chat)[0]!.around.findLast((el) => el.props.absolute)!;
    assert.equal(at.props.left, 90 / zoom);
    assert.ok(at.props.top > 60 / zoom && at.props.top < 60 / zoom + 30, `${at.props.top} at zoom ${zoom}`);
  }
});

test("quote: the button goes when the selection does, on a press elsewhere and when the person scrolls", async () => {
  const long = Array.from({ length: 60 }, (_, i) => answer(`Answer ${i}.`));
  const md = "Answer 59.";
  const chat = await openChat({ items: long });
  await select(chat, [[md, "Answer"]]);
  paragraph(chat, md).handlers.on_selection_change!(null, cx);
  await settle();
  assert.equal(buttons(chat).length, 0, "cleared");
  await select(chat, [[md, "Answer"]]);
  buttons(chat)[0]!.el.handlers.on_mouse_down_out!({}, cx);
  await settle();
  assert.equal(buttons(chat).length, 0, "a press elsewhere");
  await select(chat, [[md, "Answer"]]);
  chat.screen.wheel("#herdr-chat-timeline", 30);
  await settle();
  assert.equal(buttons(chat).length, 0, "scrolled");
  await select(chat, [[md, "Answer"]]);
  await chat.press("ctrl-shift-down");
  assert.equal(buttons(chat).length, 0, "scrolled to the latest message by its key");
  assert.equal(chat.typed, "");
});

test("quote: an answer that is still written can be quoted, and the button stays while more arrives", async () => {
  const item = (text: string): AssistantItem => answer(text, { id: "a-live", streaming: true });
  const chat = await openChat({ items: [item("Done so far.\n\nAnd")], state: { phase: "working" } });
  await select(chat, [["Done so far.", "Done"]]);
  await chat.host.patch({ upsert: [item("Done so far.\n\nAnd more.")] });
  await pressQuote(chat);
  assert.equal(chat.typed, "> Done\n\n");
});

test("quote: a selection that more of the conversation pushed out of view is not quoted with the next one", async () => {
  const chat = await openChat({ items: [answer("Old text.")], state: { phase: "working" } });
  await select(chat, [["Old text.", "Old"]]);
  await chat.host.patch({ upsert: [answer("One more.")] });
  assert.equal(buttons(chat).length, 1, "it is still in view");
  // Enough rows that the answer's row is not built any more, so it can't report the end of its selection.
  await chat.host.patch({ upsert: Array.from({ length: 60 }, (_, i) => answer(`Answer ${i}.`)) });
  await settle();
  assert.equal(chat.screen.all((el) => el.kids[0] === "Old text.").length, 0, "the row is not built");
  assert.equal(buttons(chat).length, 0);
  await select(chat, [["Answer 59.", "Answer"]]);
  await pressQuote(chat);
  assert.equal(chat.typed, "> Answer\n\n");
});

test("quote: the button goes once the end of the selection is out of the timeline's view", () => {
  const quote = new Quote({ redraw() {}, mark() {}, take() {} });
  // Where the row is after each move, in a view 500 high, and whether the button is still there.
  const moves = (to: { x: number; y: number }, ys: number[]) => {
    quote.clear();
    quote.released("a", { position: to, local_position: { x: 10, y: 80 } }); // 80 down in its row
    quote.selected("a:0", 0, "Some text.", { text: "Some", range: { start: 0, end: 4 }, position: to });
    return ys.map((y) => (quote.keep(() => ({ y, h: 100 }), 500), quote.parts.size > 0));
  };
  assert.deepEqual(moves({ x: 1, y: 300 }, [300, 0, -70, -90]), [true, true, true, false], "up");
  assert.deepEqual(moves({ x: 1, y: 300 }, [300, 410, 430]), [true, true, false], "down");
  assert.deepEqual(moves({ x: 1, y: 900 }, [470, 470, 300, 480]), [true, true, true, false], "a drag that ended below the view");
  quote.selected("a:0", 0, "Some text.", { text: "Some", range: { start: 0, end: 4 } });
  quote.keep(() => null, 500);
  assert.equal(quote.parts.size, 0, "its row is not built");
});

test("quote: only answers can be quoted", async () => {
  const thought = thinking("A thought.");
  const chat = await openChat({ items: [user("A question."), thought, answer("An answer.")] });
  const quotable = chat.screen.all((el) => "on_selection_change" in el.handlers).map(({ el }) => el.kids[0]);
  assert.deepEqual(quotable, ["An answer."]);
});

test("quote: a skill's command in a quote is only text, and one that the person typed still runs", async () => {
  const md = "Run /skill:review next.";
  const commands = [{ name: "skill:review", description: "", source: "skill" }] as any;
  const chat = await openChat({ items: [answer(md)], state: { commands } });
  await chat.type("/skill:review ");
  await select(chat, [[md, "Run /skill:review next."]]);
  await pressQuote(chat);
  assert.deepEqual(chat.view.composer.skillPills().map((p: any) => p.range.start), [0]);
  await chat.press("enter");
  assert.deepEqual(chat.host.requests("send"), [{ text: "/skill:review > Run /skill:review next.", mode: "auto" }]);
});

// ---- the Markdown of a selection -------------------------------------------------

/** What `text` selects in `md`, where Herdr's range runs from its first character to its last. */
const cut = (md: string, text: string): string => {
  const start = md.indexOf(text);
  assert.ok(start >= 0, `${JSON.stringify(text)} is in ${JSON.stringify(md)}`);
  return cutMarkdown(md, { start, end: start + text.length });
};

test("a selection's Markdown keeps the markup that it starts or ends in", () => {
  assert.equal(cut("see `code` here", "code"), "`code`");
  assert.equal(cut("see `code` here", "de` here"), "`de` here");
  assert.equal(cut("see [the docs](https://x.y/a_(b)) here", "docs"), "[docs](https://x.y/a_(b))");
  assert.equal(cut("a **bold `x` word**", "a **bold `x"), "a **bold `x`**");
  assert.equal(cut("**bold *both*** x", "both"), "***both***");
  assert.equal(cut("*slanted **both** x* y", "both** x* y"), "***both** x* y");
  assert.equal(cut("``a ` b`` c", "a ` b"), "``a ` b``");
});

test("a selection's Markdown: what only looks like markup stays as it is", () => {
  for (const md of ["2 * 3 * 4", "a snake_case_name here", "a \\*star\\* here", "one ` tick", "* a\n* b", "**open"]) {
    assert.equal(cutMarkdown(md, { start: 0, end: md.length }), md);
  }
  assert.equal(cut("a snake_case_name here", "case"), "case");
  assert.equal(cut("- *a\n- b* c", "b* c"), "b* c");
});

test("a selection in a list: several items stay a list at the margin, one item is only its text", () => {
  const list = "1. First\n   - Inner one\n   - Inner two\n2. Last";
  assert.equal(cut(list, "First"), "First");
  assert.equal(cut(list, "First\n   - Inner one"), "1. First\n   - Inner one");
  assert.equal(cut(list, "one\n   - Inner two\n2. Last"), "- one\n- Inner two\n2. Last");
  assert.equal(cut("- [x] Done\n- [ ] Open", "Done\n- [ ] Open"), "- [x] Done\n- [ ] Open");
  assert.equal(cut("> a\n> b", "a\n> b"), "> a\n> b");
  assert.equal(cut("- Run:\n  ```sh\n  one\n  two\n  ```", "Run:\n  ```sh\n  one"), "- Run:\n  ```sh\n  one\n  ```");
});

test("a selection that starts in a code block of a list or a quote: the block stays whole, and its code is no marker", () => {
  const diff = "1. Run:\n   ```diff\n   - old line\n   + new line\n   ```\n2. Next";
  assert.equal(cut(diff, "old line\n   + new"), "```diff\nold line\n+ new\n```");
  assert.equal(cut(diff, "- old line"), "```diff\n- old line\n```");
  assert.equal(cut(diff, "new line\n   ```\n2. Next"), "```diff\nnew line\n```\n2. Next");
  assert.equal(cut("- a\n  - b\n    ~~~\n    one\n      two\n    ~~~", "one\n      two"), "~~~\none\n  two\n~~~");
  assert.equal(cut("> ```\n> one\n> two\n> ```", "one\n> two"), "> ```\n> one\n> two\n> ```");
  assert.equal(cut("- ```yaml\n  - a: 1\n  - b: 2\n  ```", "a: 1\n  - b"), "- ```yaml\n  a: 1\n  - b\n  ```");
});

test("a quote marks each line, and an empty one without a space at its end", () => {
  assert.equal(asQuote("a\n\nb"), "> a\n>\n> b\n\n");
});

type Piece = { open: string; close: string; kids: (Piece | string)[] };

test("a selection's Markdown: any stretch of any marked up text has its own markup, whole", () => {
  const MARKS = [["`", "`"], ["[", "](https://x.y)"], ["**", "**"], ["*", "*"], ["~~", "~~"], ["_", "_"]];
  let checked = 0;
  for (let seed = 1; seed <= 150; seed++) {
    const roll = dice(seed);
    const word = () => Array.from({ length: 1 + roll(3) }, () => "abcxyz"[roll(6)]).join("");
    // Words with a space between them, some marked up, and marks inside marks (none in code, none twice).
    const make = (used: string[]): (Piece | string)[] => Array.from({ length: 1 + roll(3) }, (_, i): (Piece | string)[] => {
      const free = MARKS.filter(([open]) => !used.includes(open!) && !(open === "*" && used.includes("**")) && !(open === "**" && used.includes("*")));
      const mark = used.length < 3 && roll(2) ? free[roll(free.length)] : null;
      const piece = mark ? { open: mark[0]!, close: mark[1]!, kids: mark[0] === "`" ? [word()] : make([...used, mark[0]!]) } : word();
      return i ? [" ", piece] : [piece];
    }).flat();
    const doc = make([]);
    /** The Markdown of the visible characters from `a` up to `b`, and where each visible character is in it. */
    const render = (a: number, b: number) => {
      let md = "", seen = 0;
      const at: number[] = [];
      const add = (x: Piece | string): void => {
        if (typeof x === "string") {
          for (const ch of x) {
            if (seen >= a && seen < b) { at.push(md.length); md += ch; }
            seen++;
          }
          return;
        }
        const [before, had] = [md, at.length];
        md += x.open;
        x.kids.forEach(add);
        if (at.length === had) md = before;
        else md += x.close;
      };
      doc.forEach(add);
      return { md, at };
    };
    const whole = render(0, Infinity);
    for (let a = 0; a < whole.at.length; a++) {
      for (let b = a + 1; b <= whole.at.length; b++) {
        const range = { start: whole.at[a]!, end: whole.at[b - 1]! + 1 };
        // A space at an end doesn't count, and Herdr reports a space alone as nothing.
        const [from, to] = [a + Number(whole.md[whole.at[a]!] === " "), b - Number(whole.md[whole.at[b - 1]!] === " ")];
        if (from >= to) continue;
        assert.equal(cutMarkdown(whole.md, range), render(from, to).md, `${JSON.stringify(whole.md)} from ${range.start} to ${range.end} (seed ${seed})`);
        checked++;
      }
    }
  }
  assert.ok(checked > 5_000, `${checked} selections`);
});

test("a selection's Markdown is quick to find in a long text full of unclosed marks", () => {
  const md = "**a `b [c _d ~~e ".repeat(600);
  const start = performance.now();
  cutMarkdown(md, { start: 5, end: md.length });
  assert.ok(performance.now() - start < 2_000);
});
