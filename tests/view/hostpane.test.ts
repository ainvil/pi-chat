// The host's terminal sits in a hidden pane of the chat's tab, so Herdr lists the chat among its agents
// (docs/dev/architecture.md). The chat writes that pane into the app's layout document.
import { test } from "node:test";
import assert from "node:assert/strict";
import { answer, app, cx, dice, openChat, pass, tab, terminalPane, user } from "./harness.ts";
import { allPanes, failed, ok } from "../fake-herdr/app.ts";
import type { Node, Space } from "../fake-herdr/app.ts";

const { hideHost, hideIn, inStep, locate } = await import("../../herdr-app/mods/chat/hostpane.js");
const HOST = "/opt/pi-chat/bin/herdr-chat-host";
const ran = (name: string) => app.ran.filter(([command]) => command === name).map(([, args]) => args);
const paneOf = (terminal: string) => [...allPanes()].find(({ node }) => node.content?.terminal === terminal);

// ---- the edit ----------------------------------------------------------------------

/** A layout of any shape: one to three spaces, each with one to four tabs, each with up to three levels of rows and columns. */
function anyLayout(roll: (n: number) => number): Space[] {
  let ids = 0;
  const node = (depth: number): Node => {
    if (depth === 0 || roll(3) === 0) return { id: `p${++ids}`, type: "block", content: roll(2) ? { terminal: `t${ids}` } : { mod: "notes" } };
    return { id: `s${++ids}`, type: roll(2) ? "row" : "column", children: Array.from({ length: 1 + roll(3) }, () => node(depth - 1)) };
  };
  return Array.from({ length: 1 + roll(3) }, (_, s) => ({
    id: `space${s}`, name: "x", tabs: Array.from({ length: 1 + roll(4) }, (_x, t) => ({ id: `tab${s}-${t}`, name: "x", root: node(roll(4)) })),
  }));
}
const panesOf = (spaces: Space[]) => {
  app.spaces = spaces;
  return [...allPanes()].map(({ node, tab: at }) => ({ ...node, tab: at.id }));
};

test("the edit hides one pane in the chat's tab, and leaves every other pane as it is, in any layout", () => {
  for (let seed = 1; seed <= 500; seed++) {
    const roll = dice(seed);
    const doc = { spaces: anyLayout(roll) };
    const before = panesOf(structuredClone(doc.spaces));
    const home = doc.spaces[roll(doc.spaces.length)]!;
    const at = home.tabs[roll(home.tabs.length)]!.id;
    const there = before.filter((p) => p.content?.terminal);
    const terminal = there.length && roll(2) ? there[roll(there.length)]!.content!.terminal! : "t-new";

    const edit = hideIn(doc, at, terminal);
    const after = panesOf(doc.spaces);
    const hidden = after.filter((p) => p.hidden);
    assert.deepEqual(hidden.map((p) => [p.id, p.content?.terminal]), [[edit?.pane, terminal]], `seed ${seed}`);
    const { host } = locate(doc, null, terminal) as { host: { pane: string; hidden: boolean } | null };
    assert.deepEqual([host?.pane, host?.hidden], [edit?.pane, true], `seed ${seed}`);
    if (terminal === "t-new") assert.equal(hidden[0]!.tab, at, `seed ${seed}`);
    assert.deepEqual(after.filter((p) => !p.hidden), before.filter((p) => p.content?.terminal !== terminal), `seed ${seed}`);
    assert.equal(hideIn(doc, at, terminal), null, `seed ${seed}: there is nothing left to do`);
  }
});

test("the edit waits while the app has a change that isn't in the document yet", async () => {
  app.spaces = [{ id: "s1", name: "x", tabs: [tab("tab1", "a", terminalPane("p1", "t1"))] }];
  const written = { spaces: structuredClone(app.spaces) };
  assert.equal(inStep(written), true);
  app.spaces[0]!.tabs.push(tab("tab2", "b", terminalPane("p2", "t2")));
  assert.equal(inStep(written), false);

  app.onExec = (_command, args) => (args.at(-1)!.includes("doc.get") ? ok(JSON.stringify({ id: 2, result: { value: written, version: 1 } })) : undefined);
  assert.equal((await hideHost("tab1", "t1")).did, "waiting");
  assert.equal(app.docVersion, 1, "nothing was written");
});

test("a change that another client wrote meanwhile is kept", async () => {
  app.spaces = [{ id: "s1", name: "x", tabs: [tab("tab1", "a", terminalPane("p1", "t1"))] }];
  let others = 0;
  const beforeWrite = async () => {
    if (others++) return null;
    app.spaces[0]!.tabs[0]!.name = "renamed";
    app.docVersion++;
    return null;
  };
  assert.equal((await hideHost("tab1", "t1", { beforeWrite: beforeWrite as never })).did, "flagged");
  assert.equal(app.spaces[0]!.tabs[0]!.name, "renamed");
  assert.equal(paneOf("t1")!.node.hidden, true);
});

// ---- the chat ----------------------------------------------------------------------

test("a new host gets a hidden pane in the chat's tab, and then its labels", async () => {
  const chat = await openChat({ running: false });
  chat.host.start("t1");
  await pass(3_000);
  assert.deepEqual([paneOf("t1")?.tab.id, paneOf("t1")?.node.hidden], ["tab1", true]);
  const { labels } = app.terminals[0]!;
  assert.deepEqual([labels["herdr.space"], labels["herdr.tab"]], ["s1", "tab1"]);
  const version = app.docVersion;
  await pass(60_000);
  assert.equal(app.docVersion, version, "once is enough");
});

test("a host's pane that shows again is hidden again", async () => {
  await openChat();
  await pass(3_000);
  paneOf("t1")!.node.hidden = false;
  await pass(8_000);
  assert.equal(paneOf("t1")!.node.hidden, true);
});

test("if the layout can't be written, the pane gets no width instead, and the person is told once per Herdr version", async () => {
  app.onExec = (_command, args) => (args.at(-1)!.includes("doc.set") ? failed("read-only") : undefined);
  const open = async (chat: string) => {
    const opened = await openChat({ chat });
    const shown = [...allPanes()].find(({ node }) => node.content?.terminal)!.node;
    shown.hidden = false;
    await pass(15_000);
    assert.deepEqual(ran("layout.resize").at(-1), { id: shown.id, px: 0 });
    opened.view.close(cx);
  };
  await open("c-1");
  assert.match(app.notices[0]!.body!, /Herdr 0\.1\.21 changed how panes hide/);
  await open("c-2");
  assert.equal(app.notices.length, 1);
  app.version = "0.1.22";
  await open("c-3");
  assert.equal(app.notices.length, 2);
});

test("if hc can't reach the core, the notice gives hc's message and hint, not the record hc printed", async () => {
  const record = { error: { kind: "unreachable", message: "no core is running", hint: "start Herdr" } };
  app.onExec = (_command, args) => (args.at(-1)!.includes("doc.set") ? failed(JSON.stringify(record)) : undefined);
  await openChat();
  [...allPanes()].find(({ node }) => node.content?.terminal)!.node.hidden = false;
  await pass(15_000);
  assert.match(app.notices[0]!.body!, /\(the layout document can't be written: no core is running \(start Herdr\)\)$/);
});

test("a way that leads to the hidden pane ends in the chat, with the keyboard in the composer", async () => {
  const chat = await openChat();
  app.focusedPane = "p2";
  app.focus = null;
  await pass(1_000);
  assert.equal(app.focusedPane, "p1");
  await chat.type("hi");
  assert.equal(chat.typed, "hi");
});

test("a finished run counts as seen while the person looks at the chat, and only then", async () => {
  const chat = await openChat({ items: [user("go"), answer("Done.")] });
  app.window.active = false;
  app.terminals[0]!.turn = 3;
  await pass(1_000);
  assert.equal(app.terminals[0]!.labels["herdr.seen"], undefined);
  app.window.active = true;
  await pass(1_000);
  assert.equal(app.terminals[0]!.labels["herdr.seen"], "3");
  assert.equal(chat.host.connections, 1);
});

test("a chat that is pinned in the agents list stays pinned when its host is replaced", async () => {
  const chat = await openChat();
  app.terminals[0]!.pinned = true;
  await pass(500);
  chat.host.stop();
  await pass(3_000);
  await chat.click("Restart");
  await pass(2_500);
  const next = app.terminals.at(-1)!;
  next.status = "idle";
  chat.host.start(next.address);
  await pass(2_500);
  assert.equal(next.pinned, true);
});

test("a host that landed in another tab is started again in the chat's own, on the same session", async () => {
  const chat = await openChat();
  app.terminals[0]!.labels["herdr.tab"] = "tab9";
  await pass(1_000);
  assert.equal(chat.host.requests("shutdown").length, 1);
  chat.host.stop();
  await pass(1_000);
  const starts = app.hc.filter(([command]) => command === "run");
  assert.deepEqual(starts.map((args) => args[args.indexOf("--session") + 1]), ["/sessions/s1.jsonl"]);
});

test("a chat that the person moves to another tab takes its host along", async () => {
  const chat = await openChat();
  const [first] = app.spaces[0]!.tabs;
  app.spaces[0]!.tabs.push(tab("tab2", "other", first!.root.children!.shift()!));
  await pass(1_000);
  assert.equal(chat.host.requests("shutdown").length, 1);
  chat.host.stop();
  await pass(1_000);
  chat.host.start(app.terminals.at(-1)!.address);
  await pass(4_000);
  assert.deepEqual([...allPanes()].map(({ node, tab: at }) => [at.id, node.hidden ?? false]), [["tab2", false], ["tab2", true]]);
});

test("without the layout document, a chat that is the only one still starts its host, in its own tab", async () => {
  app.onExec = () => failed("hc: command not found");
  const chat = await openChat({ running: false, atRest: false });
  assert.match(chat.text, /Connecting… \(waiting for the chat's tab\)/);
  await pass(3_000);
  assert.equal(app.hc.filter(([command]) => command === "run").length, 1);
  assert.equal(chat.view.place.tab, "tab1");
});

test("hosts that no chat has any more are ended, after a second look; a chat's own host isn't", async () => {
  await openChat();
  const other = (address: string, chat: string, argv = [HOST, "serve"]) => app.terminals.push({ address, state: "live", argv, labels: { "pi-chat.chat": chat } });
  other("t7", "c-closed");
  other("t8", "c-1", ["/bin/zsh", "-l"]);
  other("t9", "c-1");
  app.terminals.push({ address: "t10", state: "live", argv: ["vim"], labels: {} });
  await pass(40_000);
  assert.deepEqual(ran("terminal.kill"), []);
  await pass(30_000);
  assert.deepEqual(ran("terminal.kill").map((x) => x.terminal), ["t7", "t8", "t9"]);
  assert.deepEqual(app.terminals.map((t) => t.address), ["t1", "t10"]);
});

// ---- the tab -----------------------------------------------------------------------

test("the tab is called after the chat: the first message, an extension's title, then the session's name", async () => {
  const chat = await openChat({ items: [user("Please  fix the login page, which breaks\non small screens")] });
  await pass(500);
  assert.equal(app.spaces[0]!.tabs[0]!.name, "Please fix the login page, whic…");
  await chat.host.patch({ state: { title: "Fixing the login" } });
  await pass(500);
  assert.equal(app.spaces[0]!.tabs[0]!.name, "Fixing the login");
  await chat.host.patch({ state: { sessionName: "Login" } });
  await pass(500);
  assert.equal(app.spaces[0]!.tabs[0]!.name, "Login");
});

test("a tab that the person named keeps its name", async () => {
  const chat = await openChat({ items: [user("fix the login")] });
  Object.assign(app.spaces[0]!.tabs[0]!, { name: "mine", named: true });
  await chat.host.patch({ state: { sessionName: "Login" } });
  await pass(1_000);
  assert.equal(app.spaces[0]!.tabs[0]!.name, "mine");
});

test("a closed chat leaves its host alone, and links to it no more", async () => {
  const chat = await openChat();
  chat.view.close(cx);
  await pass(5_000);
  assert.equal(chat.host.connections, 1);
  assert.deepEqual(ran("terminal.kill"), []);
});
