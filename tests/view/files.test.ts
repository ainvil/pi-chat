// A click on a file that Pi named opens it in an editor, beside the chat.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { answer, app, cx, openChat, pass, settle, terminalPane, tool, user } from "./harness.ts";
import { endTerminal, failed, ok } from "../fake-herdr/app.ts";

const READ = tool("a.ts", { name: "read", detail: { type: "read", path: "/work/src/a.ts", offset: 12 } as never, output: "x" });
const items = [user("go"), READ, answer("ok")];

const asksEditor = (args: string[]) => args.at(-1)!.includes("$EDITOR");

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

test("the editor is the one that the person's login shell sets, whatever else the profile prints", async () => {
  const home = mkdtempSync(join(tmpdir(), "pi-chat-editor-"));
  try {
    writeFileSync(join(home, ".profile"), "echo Welcome\nexport EDITOR='hx -c my.toml'\n");
    const chat = await openChat({ items, server: "box0" });
    app.onExec = (command, args) => {
      if (!asksEditor(args)) return undefined;
      const { stdout } = spawnSync(command, args, { encoding: "utf8", env: { PATH: process.env.PATH, HOME: home, SHELL: "/bin/sh" } });
      return ok(stdout);
    };
    await chat.click("Open src/a.ts");
    assert.deepEqual(app.hc.at(-1)!.slice(-5), ["hx", "-c", "my.toml", "+12", "/work/src/a.ts"]);
  } finally {
    rmSync(home, { recursive: true });
  }
});

// ---- a chat on a server ------------------------------------------------------------

test("in a chat on a server, the server's editor opens the file there, also with herdr-nvim on this computer", async () => {
  const nvim = `${app.appHome}/mods/herdr-nvim/bin/herdr-nvim`;
  app.files.set(nvim, "");
  const chat = await openChat({ items, server: "box1" });
  app.onExec = (_command, args, on) => (asksEditor(args) ? ok(on === "box1" ? "Welcome to box1\n\nhx" : "\ncode") : undefined);
  await chat.click("Open src/a.ts");
  const run = app.hc.at(-1)!;
  assert.deepEqual(run.slice(0, 3), ["run", "--on", "box1"]);
  assert.deepEqual(run.slice(run.indexOf("--") + 1), ["hx", "+12", "/work/src/a.ts"]);
  const editor = app.terminals.at(-1)!;
  assert.deepEqual([editor.labels["herdr.tab"], editor.labels["herdr.space"], editor.cwd], ["tab1", "s1", "/work"]);
  assert.equal(app.exec.some(([command]) => command === nvim), false);

  app.spaces[0]!.tabs[0]!.root.children!.push(terminalPane("box1/p3", editor.address)); // the app gives it a pane
  await pass(1_000);
  assert.deepEqual([app.focusedPane, app.zoomedPane], ["box1/p3", "box1/p3"]);
});

test("a server without $VISUAL and $EDITOR: vi opens the file, not this computer's editor", async () => {
  const chat = await openChat({ items, server: "box2" });
  app.onExec = (_command, args, on) => (asksEditor(args) ? ok(on ? "\n" : "\ncode") : undefined);
  await chat.click("Open src/a.ts");
  assert.deepEqual(app.hc.at(-1)!.slice(-3), ["vi", "+12", "/work/src/a.ts"]);
});

test("a file link in an answer of a chat on a server opens the server's file, and only if the server has it", async () => {
  app.files.set("box3:/work/src/a.ts", "x");
  app.files.set("/work/mac.ts", "x");
  const chat = await openChat({ server: "box3" });
  chat.view.openLink("src/a.ts#L7", cx);
  await settle();
  assert.deepEqual(app.hc.at(-1)!.slice(-3), ["vi", "+7", "/work/src/a.ts"]);
  const { length } = app.hc.filter(([command]) => command === "run");
  chat.view.openLink("mac.ts", cx);
  await settle();
  assert.match(chat.text, /Not opening mac\.ts: no such file/);
  assert.equal(app.hc.filter(([command]) => command === "run").length, length);
});

test("a server that can't be reached, or whose login shell fails: the chat says why, and asks for the editor again at the next click", async () => {
  const answers = [() => { throw new Error("box4 is unreachable"); }, () => failed("sh: /bin/zsh: not found"), () => ok("\nnvim")];
  const chat = await openChat({ items, server: "box4" });
  app.onExec = (_command, args) => {
    if (!asksEditor(args)) return undefined;
    return answers.shift()!();
  };
  await chat.click("Open src/a.ts");
  assert.match(chat.text, /open \/work\/src\/a\.ts: box4 is unreachable/);
  await chat.click("Open src/a.ts");
  assert.match(chat.text, /open \/work\/src\/a\.ts: sh: \/bin\/zsh: not found/);
  await chat.click("Open src/a.ts");
  assert.deepEqual(app.hc.at(-1)!.slice(-3), ["nvim", "+12", "/work/src/a.ts"]);
});

test("an editor that can't start on a server: the chat says why", async () => {
  const chat = await openChat({ items, server: "box5" });
  app.onHc = ([command]) => (command === "run" ? failed('cannot start "nvim"') : undefined);
  await chat.click("Open src/a.ts");
  assert.match(chat.text, /open \/work\/src\/a\.ts: cannot start "nvim"/);
});

test("while Herdr doesn't list the server's terminals, the chat doesn't take the editor for closed", async () => {
  const chat = await openChat({ items, server: "box6" });
  await chat.click("Open src/a.ts");
  const editor = app.terminals.at(-1)!;
  app.spaces[0]!.tabs[0]!.root.children!.push(terminalPane("box6/p3", editor.address));
  await pass(1_000);
  const { terminals } = app;
  app.terminals = [];
  await pass(1_000);
  assert.equal(app.focusedPane, "box6/p3");
  app.terminals = terminals;
  await pass(1_000);
  assert.equal(app.focusedPane, "box6/p3");
  endTerminal(editor.address);
  await pass(1_000);
  assert.equal(app.focusedPane, "box6/p1");
});
