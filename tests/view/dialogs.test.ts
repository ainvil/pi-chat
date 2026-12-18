// The questions that Pi's extensions ask: pick one, yes or no, a line of text, a longer text.
import { test } from "node:test";
import assert from "node:assert/strict";
import { NOW, app, openChat, pass, user } from "./harness.ts";
import type { Dialog } from "../../host/chat.ts";

const ask = (dialog: Partial<Dialog> & { method: Dialog["method"] }) => ({ dialog: { id: "d1", title: "A question", ...dialog }, dialogsPending: 1 });
// The host gives each option of a select an id, its index, and the chat answers with that id.
const opts = (...texts: string[]) => texts.map((text, i) => ({ id: String(i), text }));
const PICK = ask({ method: "select", title: "Which tab?", options: opts("src", "docs", "tests") });

test("pick one: a click on an option answers with it", async () => {
  const chat = await openChat({ state: PICK });
  assert.match(chat.text, /Which tab\? Esc 1 src 2 docs 3 tests/);
  await chat.click("2 docs");
  assert.deepEqual(chat.host.requests("dialog_answer"), [{ dialog: "d1", option: "1" }]);
});

test("pick one: ↑ ↓ go round the options, and Enter answers", async () => {
  const chat = await openChat({ state: PICK });
  const chosen = () => chat.screen.all((el) => el.props.border_color === app.theme.accent).map(({ el }) => chat.screen.read(el));
  assert.deepEqual(chosen(), ["1 src"]);
  await chat.press("up", "up", "down", "down");
  assert.deepEqual(chosen(), ["1 src"]);
  await chat.press("down", "enter");
  assert.deepEqual(chat.host.requests("dialog_answer"), [{ dialog: "d1", option: "1" }]);
});

test("pick one: the chosen option is scrolled into view", async () => {
  const chat = await openChat({ state: ask({ method: "select", options: opts(...Array.from({ length: 30 }, (_, i) => `option ${i + 1}`)) }) });
  await chat.press("up");
  assert.equal(chat.view.dialog.scroll.shown, 29);
});

test("pick one: once something is typed, Enter sends the message and the question stays", async () => {
  const chat = await openChat({ state: PICK });
  await chat.type("wait");
  await chat.press("enter");
  assert.deepEqual(chat.host.requests("send"), [{ text: "wait", mode: "auto" }]);
  assert.deepEqual(chat.host.requests("dialog_answer"), []);
});

test("yes or no: by click and by keys", async () => {
  const chat = await openChat({ state: ask({ method: "confirm", title: "Delete it?", message: "It can't be undone." }) });
  assert.match(chat.text, /Delete it\? Esc It can't be undone\. Yes No/);
  await chat.click("No");
  await chat.press("enter");
  await chat.press("down", "enter");
  assert.deepEqual(chat.host.requests("dialog_answer").map((a) => a.confirmed), [false, true, false]);
});

test("every question: Esc cancels it, and so does a click on Esc", async () => {
  const chat = await openChat({ state: ask({ method: "confirm" }) });
  await chat.press("escape");
  await chat.click("Esc");
  await chat.host.patch({ state: ask({ method: "input", id: "d2" }) });
  await chat.press("escape");
  assert.deepEqual(chat.host.requests("dialog_answer"), [{ dialog: "d1", cancelled: true }, { dialog: "d1", cancelled: true }, { dialog: "d2", cancelled: true }]);
});

test("a line of text: its field has the keyboard, and gives it back with the answer", async () => {
  const chat = await openChat({ state: ask({ method: "input", title: "Name?", prefill: "main" }) });
  await chat.type("-2");
  await chat.press("enter");
  assert.deepEqual(chat.host.requests("dialog_answer"), [{ dialog: "d1", value: "main-2" }]);
  await chat.host.patch({ state: { dialog: null, dialogsPending: 0 } });
  await chat.type("next");
  assert.equal(chat.typed, "next");
});

test("a line of text that Pi no longer waits for: the composer has the keyboard again", async () => {
  const chat = await openChat({ state: ask({ method: "input", title: "Name?" }) });
  await chat.type("ma");
  await chat.host.patch({ state: { dialog: null, dialogsPending: 0 } });
  await chat.type("next");
  assert.equal(chat.typed, "next");
});

test("a longer text: Enter makes a new line, Ctrl+Enter and the button submit", async () => {
  const chat = await openChat({ state: ask({ method: "editor", placeholder: "Notes" }) });
  await chat.type("one");
  await chat.press("enter");
  await chat.type("two");
  await chat.press("ctrl-enter");
  await chat.click("Submit");
  assert.deepEqual(chat.host.requests("dialog_answer"), [{ dialog: "d1", value: "one\ntwo" }, { dialog: "d1", value: "one\ntwo" }]);
});

test("a question with a time limit counts down", async () => {
  const chat = await openChat({ state: { ...PICK, dialog: { ...PICK.dialog, timeoutAt: NOW + 30_000 } } });
  assert.match(chat.text, /answers itself in 29s/);
  await pass(10_000);
  assert.match(chat.text, /answers itself in 19s/);
});

test("more questions: the card says how many wait, and Pi is waiting for you", async () => {
  const chat = await openChat({ items: [user("go")], state: { ...PICK, dialogsPending: 3, phase: "working" } });
  assert.match(chat.text, /Waiting for you .*Which tab\? 2 more waiting .*Answer above · Esc cancels/);
});

test("a new question starts at its first option", async () => {
  const chat = await openChat({ state: PICK });
  await chat.press("down", "down");
  await chat.host.patch({ state: ask({ method: "select", id: "d2", options: opts("a", "b", "c") }) });
  await chat.press("enter");
  assert.deepEqual(chat.host.requests("dialog_answer"), [{ dialog: "d2", option: "0" }]);
});
