// The pi-chat-subagents-processes extension, as it runs in a chat host's own Pi.
// It lists the running subagents and processes in the chat.
// It runs here with stand-ins for Pi's ExtensionAPI, for pi-subagents 0.27.0 and for pi-processes 0.14.0.
// The stand-ins for pi-subagents and pi-processes send the events that the extension listens to, and answer its requests for their lists.
// Their answers have the fields that the extension reads.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { EventEmitter } from "node:events";
import { loadExtension, sleep } from "./harness.ts";

const EXT = "pi-chat-subagents-processes.ts";

/** Loads the extension as in a chat host's own Pi, and records the widgets that the chat shows. */
async function load(t: TestContext) {
  const { handlers, events } = await loadExtension(t, EXT, { HERDR_CHAT_HOST: "1" });
  const widgets: Record<string, string[]> = {};
  // As the host keeps them: a widget stays until its extension clears it.
  const ui = { setWidget: (key: string, lines?: string[]) => void (lines ? (widgets[key] = lines) : delete widgets[key]) };
  return {
    events,
    start: () => handlers.session_start!({ reason: "startup" }, { ui }),
    toolCallEnds: () => handlers.tool_execution_end!({ toolName: "Agent" }, { ui }),
    shutdown: () => handlers.session_shutdown!({ reason: "new" }, { ui }),
    /** Checks what the chat shows once every reply has arrived. */
    async shows(want: Record<string, string[]>) {
      await sleep(0);
      assert.deepEqual(widgets, want);
    },
  };
}

type Subagent = { id: string; type: string; description?: string; parentAgentId?: string; workflowId?: string };

/** A stand-in for pi-subagents. It returns a function that sets a subagent's status, and sends an event if one is given. */
function fakePiSubagents(events: EventEmitter) {
  let list: (Subagent & { status: string })[] = []; // the one that started last comes first
  events.on("subagents:rpc:list", async ({ requestId }: { requestId: string }) => {
    const agents = list.map((a) => ({ ...a }));
    await null; // pi-subagents doesn't reply at once, either
    events.emit(`subagents:rpc:list:reply:${requestId}`, { success: true, data: { agents } });
  });
  return (agent: Subagent, status: string, event?: "started" | "usage" | "completed" | "failed") => {
    const known = list.find((a) => a.id === agent.id);
    if (known?.status === "running") known.status = status;
    else list = [{ ...agent, status }, ...list.filter((a) => a !== known)];
    if (event) events.emit(`subagents:${event}`, { ...agent, status });
  };
}

/** A stand-in for pi-processes. It returns a function that sets a process's status, and says that the list has changed. */
function fakePiProcesses(events: EventEmitter) {
  const list: { name: string; status: string }[] = [];
  events.on("processes:request:list", (request: { reply: (all: unknown[]) => void }) => request.reply(list.map((p) => ({ ...p }))));
  return (name: string, status: string) => {
    const known = list.find((p) => p.name === name);
    if (known) known.status = status;
    else list.push({ name, status });
    const ended = status === "exited" || status === "killed";
    events.emit("processes:changed", { reason: ended ? "ended" : known ? "updated" : "started" });
  };
}

const explore = { id: "a1", type: "Explore", description: "Find the session lock" };
const plan = { id: "a2", type: "Plan", description: "Plan the fix" };

test("subagents-processes extension: the chat lists each running subagent, and drops it when it completes, fails or is stopped", async (t) => {
  const { events, start, shows } = await load(t);
  const subagent = fakePiSubagents(events);
  start();
  await shows({});
  subagent(explore, "running", "started");
  subagent(plan, "running", "started");
  await shows({ subagents: ["Plan · Plan the fix", "Explore · Find the session lock"] });
  subagent(explore, "completed", "completed");
  await shows({ subagents: ["Plan · Plan the fix"] });
  subagent(explore, "running", "started"); // resumed in the background
  subagent(plan, "stopped", "failed");
  await shows({ subagents: ["Explore · Find the session lock"] });
  subagent(explore, "error", "failed");
  await shows({});
});

test("subagents-processes extension: the chat lists a subagent that is resumed in the foreground, from its first new message until the tool call that resumed it ends", async (t) => {
  const { events, start, toolCallEnds, shows } = await load(t);
  const subagent = fakePiSubagents(events);
  start();
  subagent(explore, "running"); // without an event, as pi-subagents does it
  subagent(explore, "running", "usage");
  await shows({ subagents: ["Explore · Find the session lock"] });
  subagent(explore, "completed"); // without an event, too
  toolCallEnds();
  await shows({});
});

test("subagents-processes extension: it leaves out the subagents that another subagent or a workflow started", async (t) => {
  const { events, start, shows } = await load(t);
  const subagent = fakePiSubagents(events);
  start();
  const nested = { ...plan, id: "a3", parentAgentId: "a1" }, step = { ...plan, id: "a4", workflowId: "wf_1" };
  for (const a of [explore, nested, step]) subagent(a, "running", "started");
  await shows({ subagents: ["Explore · Find the session lock"] });
});

test("subagents-processes extension: the chat shows only the type of a subagent that another extension started without a description", async (t) => {
  const { events, start, shows } = await load(t);
  const subagent = fakePiSubagents(events);
  start();
  subagent({ id: "a1", type: "Explore" }, "running", "started");
  await shows({ subagents: ["Explore"] });
});

test("subagents-processes extension: the chat lists each running process, also while it is being stopped, and drops it when it ends", async (t) => {
  const { events, start, shows } = await load(t);
  const proc = fakePiProcesses(events);
  start();
  await shows({});
  proc("dev-server", "running");
  proc("tests", "running");
  await shows({ processes: ["dev-server · running", "tests · running"] });
  proc("tests", "exited");
  proc("dev-server", "terminating");
  await shows({ processes: ["dev-server · stopping"] });
  proc("dev-server", "terminate_timeout");
  await shows({ processes: ["dev-server · did not stop in time"] });
  proc("dev-server", "killed");
  await shows({});
});

test("subagents-processes extension: subagents and processes have a widget each, and the chat also lists those that were already running when the session opened", async (t) => {
  const { events, start, shows } = await load(t);
  const subagent = fakePiSubagents(events), proc = fakePiProcesses(events);
  subagent(explore, "running", "started");
  proc("dev-server", "running");
  await shows({}); // there is no chat to show them in yet
  start();
  await shows({ subagents: ["Explore · Find the session lock"], processes: ["dev-server · running"] });
});

test("subagents-processes extension: both lists go when the session ends, whatever the two extensions still send", async (t) => {
  const { events, start, shutdown, shows } = await load(t);
  const subagent = fakePiSubagents(events), proc = fakePiProcesses(events);
  start();
  subagent(explore, "running", "started");
  for (const name of ["dev-server", "tests"]) proc(name, "running");
  await shows({ subagents: ["Explore · Find the session lock"], processes: ["dev-server · running", "tests · running"] });
  subagent(plan, "running", "started"); // the reply with this one arrives after the session's end
  shutdown();
  await shows({});
  subagent(explore, "stopped", "failed");
  proc("tests", "killed");
  await shows({});
});

test("subagents-processes extension: it shows nothing if neither of the two extensions is installed", async (t) => {
  const { start, toolCallEnds, shutdown, shows } = await load(t);
  for (const step of [start, toolCallEnds, shutdown]) step();
  await shows({});
});

test("subagents-processes extension: it stays out of Pi's TUI, where the two extensions have panels of their own", async (t) => {
  const { handlers, events } = await loadExtension(t, EXT);
  assert.deepEqual(handlers, {});
  assert.deepEqual(events.eventNames(), []);
});
