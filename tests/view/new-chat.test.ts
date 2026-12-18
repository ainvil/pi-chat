// "New pi chat" (the mod new-pi-chat): a window that opens a chat in a new tab, and closes itself.
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { app, cx, settle, tab, terminalPane } from "./harness.ts";

const { default: NewChat } = await import("../../herdr-app/mods/new-chat/main.js");
// The command reads the install first, so the window closes a moment later.
const run = async () => {
  new NewChat().init({}, cx);
  await settle();
};
const opened = () => app.ran.filter(([name]) => name === "tab.new").map(([, args]) => args);

beforeEach(() => {
  app.props = { overlay: "window-1" };
  app.overlays = [{ id: "window-1", spec: {} }];
  app.spaces = [{ id: "s1", name: "work", folder: "/work", tabs: [tab("tab1", "a", terminalPane("p1", "t1"))] }];
  app.terminals = [{ address: "t1", state: "live", cwd: "/work/api", labels: {} }];
  app.focusedPane = "p1";
  // A host installed on this computer, as in the app tests.
  app.files.set(`${app.appHome}/mods/pi-chat/config.json`, JSON.stringify({ host: "/opt/pi-chat/bin/herdr-chat-host" }));
});

test("a new chat opens in the folder of the terminal in use", async () => {
  await run();
  assert.equal(app.overlays.length, 0);
  assert.equal(opened().length, 1);
  const { name, mod, props } = opened()[0]!;
  assert.deepEqual([name, mod, props.cwd], ["pi", "pi-chat", "/work/api"]);
  assert.match(props.chat, /^c-[0-9a-f]{8}$/);
  app.overlays = [{ id: "window-1", spec: {} }];
  await run();
  assert.notEqual(opened()[1]!.props.chat, props.chat, "every chat is one of its own");
});

test("a new chat opens in the space's folder if no terminal is in use", async () => {
  delete app.terminals[0]!.cwd;
  await run();
  assert.equal(opened()[0]!.props.cwd, "/work");
});

test("a space on a server: the chat opens in that space, in the folder of the terminal in use there", async () => {
  app.files.clear(); // no host on this computer: the server has its own
  app.spaces = [{ id: "box/s1", name: "api", folder: "/srv", machine: "box", tabs: [tab("box/tab1", "a", terminalPane("box/p1", "box/t1"))] }];
  app.terminals = [{ address: "box/t1", state: "live", cwd: "/srv/api", labels: {} }];
  app.focusedPane = "box/p1";
  await run();
  assert.equal(app.overlays.length, 0);
  assert.deepEqual(opened().map(({ space, mod, props }) => [space, mod, props.cwd]), [["box/s1", "pi-chat", "/srv/api"]]);
  assert.deepEqual(app.notices, []);
});

test("a space on this computer without a host here: no chat opens, and the person reads why", async () => {
  app.files.clear();
  await run();
  assert.deepEqual(opened(), []);
  assert.equal(app.notices[0]!.body, "A chat needs a space on a server. Open a space on a server, then try again.");
  assert.equal(app.overlays.length, 0);
});

test("a layout that holds the mod opens no chat", async () => {
  app.props = {};
  await run();
  assert.deepEqual(opened(), []);
});
