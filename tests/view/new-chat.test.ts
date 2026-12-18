// "New pi chat" (the mod new-pi-chat): a window that opens a chat in a new tab, and closes itself.
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { app, tab, terminalPane } from "./harness.ts";

const { default: NewChat } = await import("../../herdr-app/mods/new-chat/main.js");
const run = () => new NewChat().init();
const opened = () => app.ran.filter(([name]) => name === "tab.new").map(([, args]) => args);

beforeEach(() => {
  app.props = { overlay: "window-1" };
  app.overlays = [{ id: "window-1", spec: {} }];
  app.spaces = [{ id: "s1", name: "work", folder: "/work", tabs: [tab("tab1", "a", terminalPane("p1", "t1"))] }];
  app.terminals = [{ address: "t1", state: "live", cwd: "/work/api", labels: {} }];
  app.focusedPane = "p1";
});

test("a new chat opens in the folder of the terminal in use", () => {
  run();
  assert.equal(app.overlays.length, 0);
  assert.equal(opened().length, 1);
  const { name, mod, props } = opened()[0]!;
  assert.deepEqual([name, mod, props.cwd], ["pi", "pi-chat", "/work/api"]);
  assert.match(props.chat, /^c-[0-9a-f]{8}$/);
  app.overlays = [{ id: "window-1", spec: {} }];
  run();
  assert.notEqual(opened()[1]!.props.chat, props.chat, "every chat is one of its own");
});

test("a new chat opens in the space's folder if no terminal is in use", () => {
  delete app.terminals[0]!.cwd;
  run();
  assert.equal(opened()[0]!.props.cwd, "/work");
});

test("a space on another machine: no chat opens, and the person reads why", () => {
  app.spaces[0]!.machine = "box";
  run();
  assert.deepEqual(opened(), []);
  assert.equal(app.notices[0]!.body, "This space is on box: chats run on this computer only.");
  assert.equal(app.overlays.length, 0);
});

test("a layout that holds the mod opens no chat", () => {
  app.props = {};
  run();
  assert.deepEqual(opened(), []);
});
