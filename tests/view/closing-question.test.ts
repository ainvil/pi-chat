// The question that the agent ends its work with: buttons above the composer, once the run has ended.
import { test } from "node:test";
import assert from "node:assert/strict";
import { later, openChat, refuse } from "./harness.ts";

const closingQuestion = { question: "Should I file this issue?", answers: ["File it", "Not now"] };
const SHOWN = /Should I file this issue\?[^]*File it[^]*Not now/;
const ASKED = /Should I file this issue\?/;

test("closing question: the buttons wait until the run has ended", async () => {
  const chat = await openChat({ state: { closingQuestion, phase: "working" } });
  assert.doesNotMatch(chat.text, ASKED);
  await chat.host.patch({ state: { phase: "idle" } });
  assert.match(chat.text, SHOWN);
  await chat.host.patch({ state: { phase: "working", closingQuestion: null } });
  assert.doesNotMatch(chat.text, ASKED);
});

test("closing question: a click sends the answer once, and leaves the draft in the composer", async () => {
  const { reply, give } = later();
  const chat = await openChat({ state: { closingQuestion }, answers: { send: reply } });
  await chat.type("a draft");
  await chat.click("Not now");
  assert.doesNotMatch(chat.text, ASKED, "no second click while the first is on its way");
  assert.deepEqual(chat.host.requests("send"), [{ text: "Not now", mode: "auto" }]);
  assert.equal(chat.typed, "a draft");
  await chat.host.patch({ state: { phase: "working", closingQuestion: null } });
  give({ disposition: "started" });
  await chat.host.patch({ state: { phase: "idle", closingQuestion } });
  assert.match(chat.text, SHOWN, "the next run's question shows");
});

test("closing question: after a failed click, the buttons are back and the chat says why", async () => {
  const chat = await openChat({ state: { closingQuestion }, answers: { send: refuse("Pi is busy") } });
  await chat.click("File it");
  assert.match(chat.text, /Pi is busy/);
  assert.match(chat.text, SHOWN);
});

test("closing question: the composer suggests no prompt beside the buttons, and takes a message as before", async () => {
  const chat = await openChat({ state: { closingQuestion, suggestion: "file it" } });
  assert.match(chat.text, /Message Pi…/);
  await chat.type("later");
  await chat.press("enter");
  assert.deepEqual(chat.host.requests("send"), [{ text: "later", mode: "auto" }]);
});
