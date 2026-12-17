// The pi-chat-running extension, as it runs in a chat host's own Pi.
// It lists the running subagents and processes in the chat.
// It runs here with a stand-in for Pi's ExtensionAPI.
// The test sends the events that pi-subagents 0.27.0 and pi-processes 0.14.0 send.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { join } from "node:path";
import { ROOT } from "./harness.ts";

// A variable path: tsc doesn't resolve the extension's Pi type imports (Pi isn't a dependency here).
const EXT = join(ROOT, "extension", "pi-chat-running.ts");

type Handler = (event: unknown, ctx: unknown) => unknown;

/** The extension in a chat host's own Pi, or in a Pi of its own: Pi's event bus, and the widgets that the chat shows. */
async function load(t: TestContext, { inHost } = { inHost: true }) {
  const was = process.env.HERDR_CHAT_HOST;
  const set = (v: string | undefined) => void (v === undefined ? delete process.env.HERDR_CHAT_HOST : (process.env.HERDR_CHAT_HOST = v));
  set(inHost ? "1" : undefined);
  t.after(() => set(was));
  const handlers: Record<string, Handler> = {};
  const bus = new EventEmitter();
  const widgets: Record<string, string[]> = {};
  // As the host keeps them: a widget stays until its extension clears it.
  const ui = { setWidget: (key: string, lines?: string[]) => void (lines ? (widgets[key] = lines) : delete widgets[key]) };
  const mod = await import(EXT);
  mod.default({ on: (name: string, fn: Handler) => (handlers[name] = fn), events: bus });
  return {
    handlers, bus, widgets,
    start: () => handlers.session_start!({ reason: "startup" }, { ui }),
    shutdown: () => handlers.session_shutdown!({ reason: "new" }, { ui }),
  };
}

/** A stand-in for pi-processes: it answers with its list, and says when the list has changed. */
function processes(bus: EventEmitter) {
  const list: { name: string; status: string }[] = [];
  bus.on("processes:request:list", (request: { reply: (all: unknown[]) => void }) => request.reply([...list]));
  return (name: string, status: string) => {
    const known = list.find((p) => p.name === name);
    if (known) known.status = status;
    else list.push({ name, status });
    bus.emit("processes:changed", { reason: "updated" });
  };
}

const explore = { id: "a1", type: "Explore", description: "Find the session lock" };
const plan = { id: "a2", type: "Plan", description: "Plan the fix" };

test("running extension: the chat lists each running subagent, and drops it when it completes, fails or is stopped", async (t) => {
  const { bus, widgets, start } = await load(t);
  start();
  assert.deepEqual(widgets, {});
  bus.emit("subagents:started", explore);
  bus.emit("subagents:started", plan);
  assert.deepEqual(widgets, { subagents: ["Explore · Find the session lock", "Plan · Plan the fix"] });
  bus.emit("subagents:completed", explore);
  assert.deepEqual(widgets, { subagents: ["Plan · Plan the fix"] });
  bus.emit("subagents:started", explore); // resumed
  bus.emit("subagents:failed", { ...plan, status: "stopped" });
  assert.deepEqual(widgets, { subagents: ["Explore · Find the session lock"] });
  bus.emit("subagents:failed", { ...explore, status: "error" });
  assert.deepEqual(widgets, {});
});

test("running extension: it leaves out the subagents that another subagent or a workflow started", async (t) => {
  const { bus, widgets, start } = await load(t);
  start();
  const nested = { ...plan, id: "a3", parentAgentId: "a1" }, step = { ...plan, id: "a4", workflowId: "wf_1" };
  for (const a of [explore, nested, step]) bus.emit("subagents:started", a);
  assert.deepEqual(widgets, { subagents: ["Explore · Find the session lock"] });
  for (const a of [nested, step]) bus.emit("subagents:completed", a);
  assert.deepEqual(widgets, { subagents: ["Explore · Find the session lock"] });
});

test("running extension: the chat lists each running process, also while it is being stopped, and drops it when it ends", async (t) => {
  const { bus, widgets, start } = await load(t);
  const change = processes(bus);
  start();
  assert.deepEqual(widgets, {});
  change("dev-server", "running");
  change("tests", "running");
  assert.deepEqual(widgets, { processes: ["dev-server · running", "tests · running"] });
  change("tests", "exited");
  change("dev-server", "terminating");
  assert.deepEqual(widgets, { processes: ["dev-server · terminating"] });
  change("dev-server", "terminate_timeout"); // it ignored the signal, so it still runs
  assert.deepEqual(widgets, { processes: ["dev-server · terminate_timeout"] });
  change("dev-server", "killed");
  assert.deepEqual(widgets, {});
});

test("running extension: subagents and processes have a widget each, and one that started before the session shows once it is open", async (t) => {
  const { bus, widgets, start } = await load(t);
  const change = processes(bus);
  bus.emit("subagents:started", explore);
  change("dev-server", "running");
  assert.deepEqual(widgets, {}, "no chat to show it in yet");
  start();
  assert.deepEqual(widgets, { subagents: ["Explore · Find the session lock"], processes: ["dev-server · running"] });
});

test("running extension: both lists go when the session ends, whatever the two extensions still send", async (t) => {
  const { bus, widgets, start, shutdown } = await load(t);
  const change = processes(bus);
  start();
  for (const a of [explore, plan]) bus.emit("subagents:started", a);
  change("dev-server", "running");
  change("tests", "running");
  shutdown();
  assert.deepEqual(widgets, {});
  bus.emit("subagents:failed", { ...explore, status: "stopped" });
  change("tests", "exited");
  assert.deepEqual(widgets, {});
});

test("running extension: a new Pi clears the lists that a crashed one left in the chat", async (t) => {
  const { widgets, start } = await load(t);
  Object.assign(widgets, { subagents: ["Explore · Find the session lock"], processes: ["dev-server · running"], todo: ["1. compile"] });
  start();
  assert.deepEqual(widgets, { todo: ["1. compile"] });
});

test("running extension: it stays out of Pi's TUI, where the two extensions draw their own panels", async (t) => {
  const { handlers, bus } = await load(t, { inHost: false });
  assert.deepEqual(handlers, {});
  assert.deepEqual(bus.eventNames(), []);
});
