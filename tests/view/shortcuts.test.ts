// The chat's keys (KEYS.md): the defaults, and the person's own in data/pi-chat/keys.json.
import { test } from "node:test";
import assert from "node:assert/strict";
import { answer, app, openChat, pass, settle, user } from "./harness.ts";
import { filesChanged } from "../fake-herdr/app.ts";

const { firstKeystroke, keyLabel } = await import("../../herdr-app/mods/chat/chord.js");
const myKeys = (keys: object | string) => app.files.set(`${app.appHome}/data/pi-chat/keys.json`, typeof keys === "string" ? keys : JSON.stringify(keys));

test("the default keys open the lists, Pi's interface and a new chat", async () => {
  const chat = await openChat({ items: [user("go"), answer("Done.")], answers: { handoff: { argv: ["pi"] } } });
  await chat.press("ctrl-shift-i");
  assert.match(chat.text, /Thinking.*off medium high/);
  await chat.press("ctrl-l");
  assert.doesNotMatch(chat.text, /off medium high/);
  await chat.type("hi");
  assert.equal(chat.typed, "hi");
  await chat.press("ctrl-alt-n");
  const [name, args] = app.ran.at(-1)!;
  assert.deepEqual([name, args.mod, args.props.cwd, args.space], ["tab.new", "pi-chat", "/work", "s1"]);
  assert.notEqual(args.props.chat, "c-1");
  await chat.press("ctrl-alt-shift-t");
  assert.equal(chat.host.requests("handoff").length, 1);
});

test("an agent opens a chat beside its own on the same server", async () => {
  const chat = await openChat({ server: "box" });
  chat.view.place = null; // The host reconnected before the layout lookup finished.
  chat.host.send({ t: "open_chat", chat: "c-other", cwd: "/other" });
  await settle();
  await pass(500);
  assert.equal(app.ran.filter(([name]) => name === "tab.new").length, 1);
  const [name, args] = app.ran.at(-1)!;
  assert.deepEqual([name, args.mod, args.space, args.props], ["tab.new", "pi-chat", "box/s1", { chat: "c-other", cwd: "/other" }]);
});

test("Ctrl+C in the composer copies, and never stops Pi", async () => {
  const chat = await openChat({ items: [user("go")], state: { phase: "working" } });
  await chat.type("a draft");
  await chat.press("ctrl-a", "ctrl-c");
  assert.equal(app.clipboard, "a draft");
  assert.equal(chat.host.requests("abort").length, 0);
});

test("the person's keys: other ones, several for one action, or none", async () => {
  myKeys({ steer: ["ctrl-enter", "f5"], effort: null });
  const chat = await openChat();
  await chat.type("one");
  await chat.press("enter");
  assert.equal(chat.typed, "one\n");
  await chat.press("ctrl-enter");
  await chat.type("two");
  await chat.press("f5");
  assert.deepEqual(chat.host.requests("send").map((x) => x.text), ["one", "two"]);
  await chat.press("ctrl-shift-i");
  assert.doesNotMatch(chat.text, /off medium high/);
  assert.equal(chat.screen.all((el) => /Thinking level: medium · \/thinking$/.test(String(el.props.tooltip))).length, 0);
});

test("the person's keys: one that an action had by default leaves it", async () => {
  myKeys({ model: "shift-tab" });
  const chat = await openChat({ answers: { models: { models: [] } } });
  await chat.press("shift-tab");
  assert.equal(chat.host.requests("models").length, 1);
  assert.equal(chat.host.requests("set_thinking").length, 0);
});

test("the person's keys: a mistake costs only its own action, and the log names it", async () => {
  myKeys({ model: "ctlr-m", tui: "f9", resume: "f9", sned: "f2" });
  const chat = await openChat();
  await chat.type("hi");
  await chat.press("enter");
  assert.equal(chat.host.requests("send").length, 1);
  const { errors: found } = await import("../../herdr-app/mods/chat/shortcuts.js");
  assert.equal(found.length, 3, found.join("\n"));
  assert.match(found.join("\n"), /unknown action "sned"/);
  assert.match(found.join("\n"), /"f9" is bound to both tui and resume/);
  assert.match(found.join("\n"), /model: ctlr-m/);
});

test("the person's keys: a file that can't be read leaves the defaults, and the log names it", async () => {
  myKeys("{ steer: ");
  const chat = await openChat();
  await chat.type("hi");
  await chat.press("enter");
  assert.equal(chat.host.requests("send").length, 1);
  const { errors: found } = await import("../../herdr-app/mods/chat/shortcuts.js");
  assert.match(found.join("\n"), /keys\.json: /);
});

test("the keys come back after Herdr dropped them, which it does when its own keys.json is written", async () => {
  const chat = await openChat();
  await chat.type("hi");
  app.bindings = [];
  filesChanged(`${app.appHome}/settings.json`);
  await pass(2_000);
  assert.equal(app.bindings.length, 0);
  filesChanged(`${app.appHome}/keys.json`);
  await pass(2_000);
  await chat.press("enter");
  assert.equal(chat.host.requests("send").length, 1);
});

test("chords as people read them, and in one spelling", () => {
  const label = (mac: boolean) => ["cmd-shift-m", "alt-enter", "ctrl-shift-down", "cmd--", "ctrl-j a", "super-space", "secondary-c"].map((chord) => keyLabel(chord, mac));
  assert.deepEqual(label(true), ["⇧⌘M", "⌥↩", "⌃⇧↓", "⌘-", "⌃J A", "⌘Space", "⌘C"]);
  assert.deepEqual(label(false), ["Super+Shift+M", "Alt+Enter", "Ctrl+Shift+↓", "Super+-", "Ctrl+J A", "Super+Space", "Ctrl+C"]);
  assert.equal(firstKeystroke("Shift-Ctrl-End x", false), "ctrl-shift-end");
  assert.equal(firstKeystroke("secondary-c", false), firstKeystroke("ctrl-c", false));
});
