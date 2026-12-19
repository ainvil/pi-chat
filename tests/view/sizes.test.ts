// The chat's text size, line height and column width, from the person's settings.json.
import { test } from "node:test";
import assert from "node:assert/strict";
import { answer, app, cx, openChat, pass, user } from "./harness.ts";
import type { Chat } from "./harness.ts";

const { boxPx, codeLineH, outLineH, parseSizes, setSizes, sizes } = await import("../../herdr-app/mods/chat/sizes.js");
const { SPACE } = await import("../../herdr-app/mods/chat/space.js");
const { footerTier } = await import("../../herdr-app/mods/chat/chrome.js");

const HERE = `${app.appHome}/data/pi-chat/settings.json`;
const set = (settings: object, file = HERE) => void app.files.set(file, JSON.stringify(settings));
const DEFAULTS = { textSize: 15, lineHeight: 24, columnWidth: 720 };

/** The size of the text that says `text`: its own, else that of what it is in. */
function textSize(chat: Chat, text: string): number {
  const found = chat.screen.all((el) => chat.screen.read(el) === text).at(-1)!;
  return [...found.around, found.el].findLast((el) => el.props.text_size !== undefined)!.props.text_size;
}
const columns = (chat: Chat) => new Set(chat.screen.all((el) => el.props.max_w > 500).map(({ el }) => el.props.max_w));

test("sizes: without settings, and the line height follows the text unless it is set", () => {
  assert.deepEqual(parseSizes({}), { sizes: DEFAULTS, ignored: [] });
  assert.deepEqual(parseSizes({ textSize: 20 }).sizes, { ...DEFAULTS, textSize: 20, lineHeight: 32 });
  assert.deepEqual(parseSizes({ textSize: 14, lineHeight: 22, columnWidth: 800 }).sizes, { textSize: 14, lineHeight: 22, columnWidth: 800 });
});

test("sizes: a value that can't be used leaves the default of its own key, and is named", () => {
  for (const bad of ["16", "16px", null, NaN, true, [16], {}, 0, -5, 9.9, 1e9]) {
    for (const key of ["textSize", "lineHeight", "columnWidth"]) {
      const { sizes: got, ignored } = parseSizes({ [key]: bad });
      assert.deepEqual(got, DEFAULTS, `${key}: ${JSON.stringify(bad)}`);
      assert.deepEqual(ignored.map((s: string) => s.split(" ")[0]), [key]);
    }
  }
  assert.equal(parseSizes({ textSize: 20, lineHeight: 18 }).sizes.lineHeight, 32, "a line lower than its text");
});

test("sizes: everything grows with them, and nothing is lower than the text in it", () => {
  for (let text = 10; text <= 24; text++) {
    setSizes(parseSizes({ textSize: text }).sizes);
    assert.ok(codeLineH() >= (12.5 / 14) * text && outLineH() >= (12 / 14) * text, `${text} px`);
    assert.ok(boxPx(16) >= (11 / 14) * text, `${text} px`);
    assert.equal(footerTier(520 * (text / 14) + 1), "full");
    assert.equal(footerTier(520 * (text / 14) - 1), "md");
    assert.ok(SPACE.turn > SPACE.reply && SPACE.reply > SPACE.block && SPACE.block > SPACE.work && SPACE.work >= SPACE.card && SPACE.slotGap > 0, `${text} px`);
  }
});

test("sizes: the row under an answer is as high as its buttons, at any line height", () => {
  for (let text = 10; text <= 24; text++) {
    for (const lineHeight of [text, 2 * text, 3 * text]) {
      setSizes(parseSizes({ textSize: text, lineHeight }).sizes);
      assert.ok(SPACE.slot >= boxPx(22) - 4, `${text}/${lineHeight} px`); // the buttons reach 1 to 2 px over it, as at 14 px
    }
  }
});

test("a settings file that can't be read leaves the sizes as they are", async () => {
  setSizes(parseSizes({ textSize: 21 }).sizes);
  app.files.set(HERE, '{"textSize": 18,');
  const chat = await openChat({ items: [user("go"), answer("Done.")] });
  assert.equal(textSize(chat, "Done."), 21);
  assert.ok(chat.view.logLines.some((l: string) => l.includes("settings.json: can't use the file")));
});

test("a chat has the text size and the column of the settings", async () => {
  set({ textSize: 21, columnWidth: 600 });
  const chat = await openChat({ items: [user("go"), answer("Done.")] });
  assert.equal(textSize(chat, "Done."), 21);
  assert.deepEqual(columns(chat), new Set([600]));
  assert.equal(textSize(chat, "go"), 21);
});

test("a chat on a server has this computer's sizes, not the server's", async () => {
  set({ textSize: 18 });
  set({ textSize: 11 }, "box:.local/state/pi-chat/settings.json");
  const chat = await openChat({ server: "box", items: [user("go"), answer("Done.")] });
  assert.equal(textSize(chat, "Done."), 18);
});

test("an open chat takes the sizes that a chat opened later reads, and its finished code is drawn again", async () => {
  const code = "let a = 1;";
  const chat = await openChat({ items: [user("go"), answer("x", { blocks: [{ type: "code", lang: "ts", code, open: false, lines: [[{ text: code }]] }] })] });
  const before = sizes();
  assert.equal(chat.view.sizes, before);
  setSizes(parseSizes({ textSize: 20 }).sizes); // what another chat does as it opens
  const told: unknown[] = [];
  const { notify } = cx;
  cx.notify = ((entity?: unknown) => { if (entity) told.push(entity); notify(); }) as typeof notify;
  try {
    await pass(400);
  } finally {
    cx.notify = notify;
  }
  assert.deepEqual(told, [...chat.view.codeViews.values()].map((v: any) => v.entity));
  assert.equal(textSize(chat, code), (12.5 * 20) / 14);
});
