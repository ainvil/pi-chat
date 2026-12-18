// Sending a message: what the person types and presses, and what the host gets.
import { test } from "node:test";
import assert from "node:assert/strict";
import { SILENCE, answer, openChat, pass, refuse, settle, user } from "./harness.ts";

test("send: Enter sends what was typed, and empties the composer", async () => {
  const chat = await openChat();
  await chat.type("hello");
  await chat.press("enter");
  assert.deepEqual(chat.host.requests("send"), [{ text: "hello", mode: "auto" }]);
  assert.equal(chat.typed, "");
});

test("send: the button sends too, and nothing goes out while nothing is typed", async () => {
  const chat = await openChat();
  await chat.click("Send (Enter)");
  await chat.press("enter");
  assert.deepEqual(chat.host.requests("send"), []);
  await chat.type("hello");
  await chat.click("Send (Enter)");
  assert.deepEqual(chat.host.requests("send"), [{ text: "hello", mode: "auto" }]);
});

test("send: Shift+Enter makes a new line", async () => {
  const chat = await openChat();
  await chat.type("one");
  await chat.press("shift-enter");
  await chat.type("two");
  assert.equal(chat.typed, "one\ntwo");
  assert.deepEqual(chat.host.requests("send"), []);
});

test("send: while Pi works, Enter steers it and Alt+Enter waits for the end of the run", async () => {
  const chat = await openChat({ state: { phase: "working" } });
  await chat.type("use tabs");
  await chat.press("enter");
  await chat.type("then run the tests");
  await chat.press("alt-enter");
  assert.deepEqual(chat.host.requests("send"), [{ text: "use tabs", mode: "auto" }, { text: "then run the tests", mode: "followUp" }]);
});

test("send: a message that the host refuses comes back, with the reason, after what was typed meanwhile", async () => {
  const chat = await openChat({ answers: { send: refuse("Pi is starting") } });
  await chat.type("hello");
  await chat.press("enter");
  assert.equal(chat.typed, "hello");
  assert.match(chat.text, /send: Pi is starting(?! \(it may)/);

  let give = () => {};
  chat.host.answers.send = () => new Promise((_resolve, reject) => (give = () => reject(new Error("no"))));
  await chat.press("enter");
  await chat.type("something new");
  give();
  await settle();
  assert.equal(chat.typed, "something new\n\nhello");
  assert.match(chat.text, /send: no/);
  await pass(7_000);
  assert.doesNotMatch(chat.text, /send: no/, "the reason goes after a few seconds");
});

test("send: a message that nobody answers comes back, marked as maybe sent", async () => {
  const chat = await openChat({ answers: { send: SILENCE } });
  await chat.type("hello");
  await chat.press("enter");
  await pass(89_000);
  assert.equal(chat.typed, "");
  await pass(3_000);
  assert.equal(chat.typed, "hello");
  assert.match(chat.text, /(^|[^:] )send: no reply from the host \(it may have been sent\)/, "the hint names the request once");
});

test("send: a message that was on its way as the link broke comes back at once, marked as maybe sent", async () => {
  const chat = await openChat({ answers: { send: SILENCE } });
  await chat.type("hello");
  await chat.press("enter");
  chat.host.hangUp();
  await settle();
  assert.equal(chat.typed, "hello");
  assert.match(chat.text, /disconnected \(it may have been sent\)/);
});

test("send: while the chat is cut off from its host, the message stays", async () => {
  const chat = await openChat();
  chat.host.stop();
  await pass(100);
  await chat.type("hello");
  await chat.press("enter");
  assert.equal(chat.typed, "hello");
  assert.match(chat.text, /send: not connected to the host/);
});

test("send: ↑ brings back the messages sent before, and ↓ returns to the empty composer", async () => {
  const chat = await openChat({ items: [user("first"), answer("ok"), user("second"), answer("ok"), user("from elsewhere", { source: "external" })] });
  const seen = [];
  for (const key of ["up", "up", "up", "down", "down"]) {
    await chat.press(key);
    seen.push(chat.typed);
  }
  assert.deepEqual(seen, ["second", "first", "first", "second", ""]);
});

test("stop: Esc stops Pi, and the messages that were waiting come back to the composer", async () => {
  const chat = await openChat({ state: { phase: "working" }, answers: { abort: { restored: ["waiting one", "waiting two"] } } });
  await chat.type("a draft");
  await chat.press("escape");
  assert.equal(chat.host.requests("abort").length, 1);
  assert.equal(chat.typed, "waiting one\n\nwaiting two\n\na draft");
});

test("stop: the button stops Pi while nothing is typed, and steers it once something is", async () => {
  const chat = await openChat({ state: { phase: "working" } });
  await chat.click("Stop (Esc)");
  assert.equal(chat.host.requests("abort").length, 1);
  await chat.type("use tabs");
  await chat.click("Steer (Enter)");
  assert.deepEqual(chat.host.requests("send"), [{ text: "use tabs", mode: "auto" }]);
});

test("stop: there is nothing to stop while Pi waits for you", async () => {
  const chat = await openChat();
  await chat.press("escape");
  assert.deepEqual(chat.host.requests("abort"), []);
});

test("hints: the line under the composer says what the keys do now", async () => {
  const chat = await openChat();
  assert.match(chat.text, /Enter sends · Shift\+Enter new line · \/ commands · @ files/);
  await chat.host.patch({ state: { phase: "working" } });
  assert.match(chat.text, /Enter steers · Alt\+Enter after this run · Esc stops/);
});

test("text from an extension: it goes into the composer once, after what is typed, and the host is told", async () => {
  const chat = await openChat();
  await chat.type("my draft");
  await chat.host.patch({ state: { editorText: "from the extension" } });
  assert.equal(chat.typed, "my draft\n\nfrom the extension");
  await chat.host.patch({ state: { editorText: "from the extension\n\nand more" } });
  assert.equal(chat.typed, "my draft\n\nfrom the extension\n\nand more");
  assert.equal(chat.host.requests("ack_editor_text").length, 2);
});

test("text from the host: after a reconnect the view doesn't add it again, but confirms it again", async () => {
  const chat = await openChat();
  await chat.host.patch({ state: { editorText: "came back" } });
  assert.equal(chat.typed, "came back");
  // The link drops before the host gets the confirmation, so the next snapshot still has the text.
  chat.host.hangUp();
  await pass(300);
  assert.equal(chat.typed, "came back");
  assert.equal(chat.host.requests("ack_editor_text").length, 2);
  const [first, second] = chat.host.views;
  assert.ok(first, "the view has an id");
  assert.equal(second, first, "and keeps it when it reconnects");
});
