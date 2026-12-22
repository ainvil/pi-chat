// Autocorrect in the composer (issue #140): a misspelled word is corrected when the person ends it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { app } from "../fake-herdr/app.ts";
import { Field } from "../fake-herdr/gpui-base.ts";
import { openChat, settle } from "./harness.ts";

const { correction, isWord, near, parseWords, wordBefore, wordsIn } = await import("../../herdr-app/mods/chat/spell.js");

const LIST = new URL("../../herdr-app/mods/chat/words-en.txt", import.meta.url);
const ranks = parseWords(readFileSync(LIST, "utf8"));
const SENT = `${app.appHome}/data/pi-chat/words.txt`;

test("autocorrect: a word is corrected when a space or a comma ends it, and the cursor stays after what was typed", async () => {
  const chat = await openChat();
  await chat.type("Teh cat, becuase, ");
  assert.equal(chat.typed, "The cat, because, ");
  await chat.type("wrold");
  assert.equal(chat.typed, "The cat, because, wrold", "a word is left as it is until it ends");
  await chat.type(".");
  assert.equal(chat.typed, "The cat, because, wrold.", "a full stop may be part of a file's name");
  await chat.type("\n");
  assert.equal(chat.typed, "The cat, because, world.\n");
});

test("autocorrect: a word corrected before other text keeps the cursor after the space", async () => {
  const chat = await openChat();
  await chat.type("world");
  (app.focus as Field).set_selected_range({ start: 0, end: 0 });
  await chat.type("seperate ");
  assert.equal(chat.typed, "separate world");
  assert.equal(chat.view.composer.cursor, 9);
  await chat.type("big ");
  assert.equal(chat.typed, "separate big world");
  assert.equal(chat.view.composer.cursor, 13);
});

test("autocorrect: Backspace right after a correction puts the typed word back, and the word stays for the message", async () => {
  const chat = await openChat();
  await chat.type("ainvil ");
  assert.equal(chat.typed, "anvil ");
  await chat.press("backspace");
  assert.equal(chat.typed, "ainvil");
  await chat.type(" and ainvil ");
  assert.equal(chat.typed, "ainvil and ainvil ");
  await chat.press("backspace", "backspace");
  assert.equal(chat.typed, "ainvil and ainvi", "a Backspace later only deletes");
});

test("autocorrect: a word the person has sent is known from then on, in every chat", async () => {
  const chat = await openChat();
  await chat.type("tstack ");
  await chat.press("backspace");
  await chat.type(" please");
  await chat.press("enter");
  assert.deepEqual(chat.host.requests("send"), [{ text: "tstack please", mode: "auto" }]);
  assert.equal(app.files.get(SENT), "tstack\n", "only the words that the list lacks");
  const other = await openChat({ chat: "c-2" });
  await other.type("tstack ");
  assert.equal(other.typed, "tstack ");
});

test("autocorrect: code, paths, commands and names are never corrected", async () => {
  const chat = await openChat();
  for (const text of ["`teh `", "```\nteh ", "src/teh ", "/teh ", "https://teh ", "teh_x ", "teh2 ", "tehX ", "@teh ", "--teh "]) {
    chat.view.composer.clear();
    await chat.type(text);
    assert.equal(chat.typed, text);
  }
  chat.view.composer.clear();
  await chat.type("`a` teh ");
  assert.equal(chat.typed, "`a` the ", "after the code ends");
});

test("autocorrect: pasted text is left as it is", async () => {
  const chat = await openChat();
  (app.focus as Field).replace("teh cat ");
  await settle();
  assert.equal(chat.typed, "teh cat ");
});

test("autocorrect: the setting turns it off", async () => {
  app.files.set(`${app.appHome}/data/pi-chat/settings.json`, '{"autocorrect": false}');
  const chat = await openChat();
  await chat.type("teh ");
  assert.equal(chat.typed, "teh ");
});

test("autocorrect: the word list can be read whole", () => {
  assert.ok(statSync(LIST).size < 1024 * 1024, "readTextFile() reads up to 1 MiB");
  assert.equal(ranks.size, 80_000);
  assert.equal(ranks.get("the"), 0);
});

test("autocorrect: British spellings and words with 's or 'll are words", () => {
  for (const w of ["colour", "behaviours", "centre", "analysed", "organise", "cancelled", "travelling", "catalogue", "licence", "offences", "user's", "that'll"]) {
    assert.ok(isWord(w, ranks), w);
    assert.equal(correction(w, ranks), null, w);
  }
});

test("autocorrect: typos that look like British spellings are still corrected", () => {
  for (const [typo, word] of [["untill", "until"], ["allways", "always"], ["writeing", "writing"], ["useing", "using"]]) {
    assert.equal(isWord(typo, ranks), false, typo);
    assert.equal(correction(typo, ranks), word, typo);
  }
});

test("autocorrect: the keys that touch on a QWERTY keyboard", () => {
  const keys = "abcdefghijklmnopqrstuvwxyz";
  for (const a of keys) {
    const touching = [...keys].filter((b) => near(a, b));
    assert.ok(touching.length >= 2 && touching.length <= 6, `${a}: ${touching.join("")}`);
    for (const b of touching) assert.ok(near(b, a), `${a} and ${b}`);
  }
  assert.deepEqual([..."abcdefghijklmnopqrstuvwxyz"].filter((b) => near("g", b)).join(""), "bfhtvy");
  assert.equal(near("a", "l"), false);
});

test("autocorrect: a word is only taken where one word one edit away is far more frequent than any other", () => {
  assert.equal(correction("teh", ranks), "the");
  assert.equal(correction("Somehwere", ranks), "Somewhere");
  assert.equal(correction("thier", ranks), "their");
  assert.equal(correction("recieve", ranks), "receive", "two letters swapped, not one changed (relieve)");
  assert.equal(correction("adn", ranks), "and");
  assert.equal(correction("helo", ranks), null, "hello, help, held: too close to call");
  assert.equal(correction("qzxv", ranks), null, "nothing one edit away");
  assert.equal(correction("teh", ranks, new Set(["teh"])), null, "a known word");
  assert.equal(correction("te", ranks), null, "too short");
});

// Every kind of edit, at every place, in words of every length: most corrections must give back the word.
test("autocorrect: typos made from the list's words are corrected to them, or left alone", () => {
  const words = [...ranks.keys()].filter((_w, i) => i % 40 === 0 && /^[a-z]+$/.test(_w)).slice(0, 1500);
  const typos = (w: string, i: number) => [
    w.slice(0, i) + w.slice(i + 1), // a letter left out
    w.slice(0, i) + w[i] + w.slice(i), // a letter twice
    w.slice(0, i) + (w[i + 1] ?? "") + w[i] + w.slice(i + 2), // two letters swapped
    w.slice(0, i) + (w[i] === "e" ? "a" : "e") + w.slice(i + 1), // a letter changed
  ];
  let right = 0;
  let wrong = 0;
  let seen = 0;
  for (const [n, w] of words.entries()) {
    for (const t of typos(w, n % w.length)) {
      if (t === w || ranks.has(t)) continue;
      seen++;
      const c = correction(t, ranks);
      if (c === w) right++;
      else if (c) wrong++;
    }
  }
  assert.ok(seen > 3000, `${seen} typos`);
  assert.ok(wrong / (right + wrong) < 0.1, `${wrong} wrong of ${right + wrong}`);
  assert.ok(right / seen > 0.3, `${right} right of ${seen}`);
});

test("autocorrect: the word that ends at a place in the text", () => {
  assert.deepEqual(wordBefore("say (teh), ok", 10), { start: 5, end: 8, word: "teh" });
  assert.deepEqual(wordBefore("a\n\"Teh\"", 7), { start: 3, end: 6, word: "Teh" });
  assert.equal(wordBefore("```js\nx\n```\nteh", 15)?.word, "teh", "after a code block");
  assert.equal(wordBefore("a.b", 3), null);
  assert.deepEqual([...wordsIn("Tstack's job, see `code` and src/x")], ["tstack's", "job", "see", "and"]);
});

// Random texts of words, code, quotes and punctuation: a sent message's words are those that wordBefore() finds.
test("autocorrect: the words of a sent message are the words that typing it would check", () => {
  const parts = ["teh", "Cat", "a", "`", "```", " ", " ", "\n", ".", ",", "(", ")", "'", '"', "/", "x1", "don't", "B"];
  let seed = 1;
  const pick = () => parts[(seed = (seed * 1103515245 + 12345) % 2 ** 31) % parts.length]!;
  for (let k = 0; k < 5000; k++) {
    const text = Array.from({ length: 1 + (k % 14) }, pick).join("");
    const checked = new Set<string>();
    for (let i = 1; i <= text.length; i++) {
      if (i < text.length && !/\s/.test(text.charAt(i))) continue;
      const w = wordBefore(text, i);
      if (w) checked.add(w.word.toLowerCase());
    }
    assert.deepEqual([...wordsIn(text)].sort(), [...checked].sort(), JSON.stringify(text));
  }
});
