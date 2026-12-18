// How the chat finds its pane and its host's pane in the layout documents of this computer and of a server
// (herdr-app/mods/chat/place.js, hostpane.js, machine.js). On this computer, a server's ids have the server's name as
// a prefix, and the server's own document leaves it out. The Herdr app and herdr-core are stand-ins.
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

type Doc = { spaces: { id: string; tabs: { id: string; root: any }[] }[] };

/** The layout documents that `hc connect` serves, by machine ("" for this computer), and the writes it took. */
const docs = new Map<string, { value: Doc; version: number } | Error>();
const writes: { on: string | null; value: Doc }[] = [];
let app = { spaces: [] as { id: string; tabs: { id: string }[] }[], panes: [] as { pane: string }[] };
let listed: { name: string | null; layout: string }[] = [];

/** Runs `{ printf …; } | hc connect` as hostpane.js sends it: answers the request in it. */
async function exec(_command: string, args: string[]) {
  const sent = [...args[1]!.matchAll(/'(\{.*?\})'/g)].map((m) => JSON.parse(m[1]!.replace(/'\\''/g, "'")));
  const req = sent.find((r) => r.id === 2)!;
  const on = req.params.on ?? null;
  const doc = docs.get(on ?? "");
  const reply = (body: object) => ({ code: 0, stdout: JSON.stringify({ jsonrpc: "2.0", id: 2, ...body }) + "\n", stderr: "" });
  if (doc === undefined) return reply({ error: { message: `unknown machine "${on}"`, data: { kind: "machine_unknown" } } });
  if (doc instanceof Error) return reply({ error: { message: doc.message, data: { kind: "unavailable" } } });
  if (req.method === "doc.get") return reply({ result: { value: structuredClone(doc.value), version: doc.version } });
  writes.push({ on, value: req.params.value });
  doc.value = req.params.value;
  return reply({ result: { version: ++doc.version } });
}

Object.assign(globalThis, {
  standIns: { exec, machines: () => listed, spaces: () => app.spaces, panes: () => app.panes },
});
registerHooks({
  resolve: (specifier, context, next) =>
    specifier === "herdr"
      ? { url: "data:text/javascript,export const { exec, machines, spaces, panes } = globalThis.standIns;", shortCircuit: true }
      : next(specifier, context),
});
const { modPanes, readDocs } = await import("../../herdr-app/mods/chat/place.js");
const { hideHost, inStep, locate } = await import("../../herdr-app/mods/chat/hostpane.js");
const { bare, machineOf, qualify } = await import("../../herdr-app/mods/chat/machine.js");

/** A document with one space and one tab, whose panes are a chat (its props) and, if given, a host's terminal. */
function doc(space: string, tab: string, chat: string, terminal?: string): Doc {
  const children: any[] = [{ id: `${tab}-chat`, type: "block", content: { mod: "pi-chat", props: { chat } } }];
  if (terminal) children.push({ id: `${tab}-host`, type: "block", content: { terminal } });
  return { spaces: [{ id: space, tabs: [{ id: tab, root: { id: `${tab}-row`, type: "row", children } }] }] };
}

test("ids: the server's name is added to what the server says, and taken off for what the mod writes there", () => {
  assert.equal(qualify("box", "t7"), "box/t7");
  assert.equal(qualify("box", "box/t7"), "box/t7");
  assert.equal(qualify(null, "t7"), "t7");
  assert.equal(qualify("box", null), null);
  assert.equal(bare("box/t7"), "t7");
  assert.equal(bare("t7"), "t7");
  assert.equal(machineOf("box/t7"), "box");
  assert.equal(machineOf("t7"), null);
});

test("the chat finds its pane in a server's document, with the server's prefix, and skips a server it can't read", async () => {
  docs.clear();
  docs.set("", { value: doc("s1", "tab1", "c-mac"), version: 1 });
  docs.set("box", { value: doc("s1", "tab1", "c-box"), version: 1 });
  docs.set("down", new Error("box is offline"));
  // A server whose document the app hasn't loaded is never asked.
  listed = [{ name: null, layout: "ready" }, { name: "box", layout: "ready" }, { name: "down", layout: "ready" }, { name: "late", layout: "loading" }];
  const { docs: read, errors } = await readDocs();
  assert.deepEqual(read.map((x: any) => x.machine), [null, "box"]);
  assert.deepEqual(errors.map((x: any) => [x.machine, x.error.message]), [["down", "box is offline"]]);
  const found = read.flatMap(({ machine, doc }: any) => modPanes(doc, "pi-chat", machine));
  assert.deepEqual(found.map((x: any) => [x.machine, x.space, x.tab, x.pane, x.props.chat]), [
    [null, "s1", "tab1", "tab1-chat", "c-mac"],
    ["box", "box/s1", "box/tab1", "box/tab1-chat", "c-box"],
  ]);
});

test("the host's pane in a server's document: found by its terminal, hidden there with the server's own ids", async () => {
  docs.clear();
  writes.length = 0;
  docs.set("", { value: doc("s1", "tab1", "c-mac"), version: 1 });
  docs.set("box", { value: doc("s1", "tab1", "c-box", "t3"), version: 4 });
  // The host's terminal box/t3 is the server's t3.
  const at: any = locate((docs.get("box") as any).value, "c-box", "box/t3", "box");
  assert.deepEqual(at.chat, { pane: "box/tab1-chat", tab: "box/tab1", space: "box/s1" });
  assert.equal(at.host.pane, "box/tab1-host");
  assert.equal(at.host.hidden, false);
  // The app shows the same tabs and panes as the server's document, and its own tabs on this computer besides.
  app = {
    spaces: [{ id: "s1", tabs: [{ id: "tab1" }] }, { id: "box/s1", tabs: [{ id: "box/tab1" }] }],
    panes: [{ pane: "tab1-chat" }, { pane: "box/tab1-chat" }, { pane: "box/tab1-host" }],
  };
  assert.equal(inStep((docs.get("box") as any).value, null, "box"), true);
  assert.equal(inStep((docs.get("") as any).value, null, null), true);
  const r = await hideHost("box/tab1", "box/t3", { machine: "box" });
  assert.deepEqual(r, { did: "flagged", pane: "box/tab1-host", tab: "box/tab1" });
  assert.equal(writes.length, 1);
  assert.equal(writes[0]!.on, "box");
  const host = writes[0]!.value.spaces[0]!.tabs[0]!.root.children[1];
  assert.deepEqual([host.id, host.hidden, host.content.terminal], ["tab1-host", true, "t3"]);
  assert.deepEqual(await hideHost("box/tab1", "box/t3", { machine: "box" }), { did: "already", pane: "box/tab1-host", tab: "box/tab1" });
});

test("a host with no pane yet gets a hidden one in the server's tab, once the app shows what the server's document holds", async () => {
  docs.clear();
  writes.length = 0;
  docs.set("box", { value: doc("s1", "tab1", "c-box"), version: 1 });
  // A tab that the app shows on the server, but that isn't in the server's document yet: wait.
  app = { spaces: [{ id: "box/s1", tabs: [{ id: "box/tab1" }, { id: "box/tab2" }] }], panes: [{ pane: "box/tab1-chat" }] };
  assert.equal((await hideHost("box/tab1", "box/t5", { machine: "box" })).did, "waiting");
  assert.equal(writes.length, 0);
  app.spaces[0]!.tabs.pop();
  const r = await hideHost("box/tab1", "box/t5", { machine: "box" });
  assert.equal(r.did, "added");
  assert.match(r.pane, /^box\/p[0-9a-f]{32}$/);
  const added = writes[0]!.value.spaces[0]!.tabs[0]!.root.children[1];
  assert.deepEqual([`box/${added.id}`, added.hidden, added.content.terminal], [r.pane, true, "t5"]);
});
