// Scrolling through a conversation: older messages arrive on the way up, and a button leads back down.
import { test } from "node:test";
import assert from "node:assert/strict";
import { answer, openChat, pass, user } from "./harness.ts";

const talk = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => user(`question ${from + i}`));

test("older messages arrive as a person nears the top, and what they read stays in view", async () => {
  const older = talk(0, 40);
  const chat = await openChat({ items: talk(40, 140), hasOlder: true, answers: { history: { items: older, hasOlder: false } } });
  const first = chat.host.items[0]!.id;
  assert.match(chat.text, /question 139/);
  assert.deepEqual(chat.host.requests("history"), []);

  chat.screen.wheel("#herdr-chat-timeline", 100_000);
  assert.match(chat.text, /question 40/);
  await pass(1_000);
  assert.deepEqual(chat.host.requests("history"), [{ before: first, limit: 100 }]);
  assert.match(chat.text, /question 40/);
  assert.doesNotMatch(chat.text, /question 0 /);
  chat.screen.wheel("#herdr-chat-timeline", 100_000);
  assert.match(chat.text, /question 0 /);
  await pass(1_000);
  assert.equal(chat.host.requests("history").length, 1, "there is nothing before the first message");
});

test("scrolled up, a new answer doesn't pull the person down; Latest leads there", async () => {
  const chat = await openChat({ items: talk(0, 100) });
  assert.equal(chat.screen.has("Latest"), false);
  chat.screen.wheel("#herdr-chat-timeline", 2_000);
  await chat.host.patch({ upsert: [answer("The newest.")] });
  assert.doesNotMatch(chat.text, /The newest\./);
  await chat.click("#latest");
  assert.match(chat.text, /The newest\./);
});

test("the wheel over a code card scrolls the conversation, but a sideways swipe doesn't", async () => {
  const chat = await openChat({ items: [...talk(0, 100), answer("", { text: "let a;", blocks: [{ type: "code", lang: null, code: "let a;", open: false }] })] });
  chat.screen.wheel("let a;", 100, 2_000);
  assert.match(chat.text, /question 99 /);
  chat.screen.wheel("let a;", 2_000, 100);
  assert.doesNotMatch(chat.text, /question 99 /);
});

test("at the bottom, a new answer is in view at once", async () => {
  const chat = await openChat({ items: talk(0, 100) });
  await chat.host.patch({ upsert: [answer("The newest.")] });
  assert.match(chat.text, /The newest\./);
});
