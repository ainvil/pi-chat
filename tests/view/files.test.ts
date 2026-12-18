// A click on a file that Pi named opens it in an editor, beside the chat.
import { test } from "node:test";
import assert from "node:assert/strict";
import { answer, app, openChat, pass, terminalPane, tool, user } from "./harness.ts";
import { endTerminal, failed, ok } from "../fake-herdr/app.ts";

const READ = tool("a.ts", { name: "read", detail: { type: "read", path: "/work/src/a.ts", offset: 12 } as never, output: "x" });
const items = [user("go"), READ, answer("ok")];

test("the person's editor opens over the chat at the line; once it is closed, the chat is back", async () => {
  app.onExec = (_command, args) => (args.at(-1)!.includes("$EDITOR") ? ok("nvim") : undefined);
  const chat = await openChat({ items });
  await chat.click("Open src/a.ts");
  const run = app.hc.at(-1)!;
  assert.deepEqual(run.slice(run.indexOf("--") + 1), ["nvim", "+12", "/work/src/a.ts"]);
  const editor = app.terminals.at(-1)!;
  assert.deepEqual([editor.labels["herdr.tab"], editor.labels["herdr.space"], editor.cwd], ["tab1", "s1", "/work"]);

  app.spaces[0]!.tabs[0]!.root.children!.push(terminalPane("p3", editor.address)); // the app gives it a pane
  await pass(1_000);
  assert.deepEqual([app.focusedPane, app.zoomedPane], ["p3", "p3"]);
  endTerminal(editor.address);
  await pass(1_000);
  assert.equal(app.focusedPane, "p1");
  await chat.type("hi");
  assert.equal(chat.typed, "hi");
});

test("with the herdr-nvim mod, the file opens in the tab's own nvim", async () => {
  const nvim = `${app.appHome}/mods/herdr-nvim/bin/herdr-nvim`;
  app.files.set(nvim, "");
  const chat = await openChat({ items });
  await chat.click("Open src/a.ts");
  assert.deepEqual(app.exec.filter(([command]) => command === nvim), [[nvim, ["open", "--tab", "tab1", "--space", "s1", "/work/src/a.ts:12"]]]);
  assert.equal(app.hc.some(([command]) => command === "run"), false);
});

test("an editor that can't start: the chat says why", async () => {
  app.onHc = ([command]) => (command === "run" ? failed("no room") : undefined);
  const chat = await openChat({ items });
  await chat.click("Open src/a.ts");
  assert.match(chat.text, /open \/work\/src\/a\.ts: no room/);
});
