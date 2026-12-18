// The chat's keys on a Mac. The mods ask for the platform once, as they load: so this is a file of its own.
import { test } from "node:test";
import assert from "node:assert/strict";
import { answer, app, openChat, user } from "./harness.ts";

app.platform = "macos";

test("on a Mac the chat's own keys are ⌘ keys, and its texts write them so", async () => {
  const chat = await openChat({ answers: { models: { models: [] } } });
  await chat.press("cmd-shift-m");
  assert.equal(chat.host.requests("models").length, 1);
  await chat.press("ctrl-shift-m");
  assert.equal(chat.host.requests("models").length, 1);
  assert.equal(chat.screen.all((el) => /\/model · ⇧⌘M$/.test(String(el.props.tooltip))).length, 1);
});

test("on a Mac Ctrl+C stops Pi, in the composer too", async () => {
  const chat = await openChat({ items: [user("go")], state: { phase: "working" } });
  await chat.press("ctrl-c");
  assert.equal(chat.host.requests("abort").length, 1);
});

test("on a Mac ⌘↩ submits a longer text", async () => {
  const chat = await openChat({ items: [answer("x")], state: { dialog: { id: "d1", method: "editor", title: "Notes" }, dialogsPending: 1 } });
  await chat.type("one");
  await chat.press("cmd-enter");
  assert.deepEqual(chat.host.requests("dialog_answer"), [{ dialog: "d1", value: "one" }]);
});
