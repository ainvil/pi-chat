// A suggestion for the next prompt: the empty composer shows it in place of its placeholder, and Tab puts it in.
import { test } from "node:test";
import assert from "node:assert/strict";
import { openChat } from "./harness.ts";

test("suggestion: the empty composer shows it in place of the placeholder, and Tab puts it in", async () => {
  const chat = await openChat({ state: { suggestion: "run the tests" } });
  assert.match(chat.text, /run the tests/);
  assert.doesNotMatch(chat.text, /Message Pi…/);
  await chat.press("tab");
  assert.equal(chat.typed, "run the tests");
  await chat.press("enter");
  assert.deepEqual(chat.host.requests("send"), [{ text: "run the tests", mode: "auto" }]);
});

test("suggestion: without one, the composer shows its placeholder, and Tab puts nothing in", async () => {
  const chat = await openChat();
  assert.match(chat.text, /Message Pi…/);
  await chat.press("tab");
  assert.equal(chat.typed, "");
});

test("suggestion: once the person types, it doesn't come back, and Tab doesn't take it", async () => {
  const chat = await openChat({ state: { suggestion: "run the tests" } });
  await chat.type("n");
  assert.doesNotMatch(chat.text, /run the tests/);
  await chat.press("backspace");
  assert.equal(chat.typed, "");
  assert.doesNotMatch(chat.text, /run the tests/);
  assert.match(chat.text, /Message Pi…/);
  await chat.press("tab");
  assert.equal(chat.typed, "");
});

test("suggestion: a new one shows after the person typed over the last one", async () => {
  const chat = await openChat({ state: { suggestion: "run the tests" } });
  await chat.type("n");
  await chat.press("backspace");
  await chat.host.patch({ state: { suggestion: "commit it" } });
  assert.match(chat.text, /commit it/);
  await chat.press("tab");
  assert.equal(chat.typed, "commit it");
});

test("suggestion: after a run, the same suggestion shows again", async () => {
  const chat = await openChat({ state: { suggestion: "run the tests" } });
  await chat.press("tab");
  await chat.press("enter");
  assert.equal(chat.typed, "");
  await chat.host.patch({ state: { phase: "working", suggestion: null } });
  await chat.host.patch({ state: { phase: "idle", suggestion: "run the tests" } });
  assert.match(chat.text, /run the tests/);
  await chat.press("tab");
  assert.equal(chat.typed, "run the tests");
});

test("suggestion: it doesn't show while a run works, or once the host drops it", async () => {
  const chat = await openChat({ state: { suggestion: "run the tests", phase: "working" } });
  assert.doesNotMatch(chat.text, /run the tests/);
  await chat.host.patch({ state: { phase: "idle" } });
  assert.match(chat.text, /run the tests/);
  await chat.host.patch({ state: { suggestion: null } });
  assert.doesNotMatch(chat.text, /run the tests/);
  assert.match(chat.text, /Message Pi…/);
});

test("suggestion: the slash menu keeps Tab while it is open", async () => {
  const chat = await openChat({ state: { suggestion: "run the tests" } });
  await chat.type("/com");
  await chat.press("tab");
  assert.equal(chat.typed, "/compact ");
});
