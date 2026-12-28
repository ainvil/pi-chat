// The pi-chat-subagents-processes extension, as it runs in a chat host's own Pi.
// It lists the running subagents, workflows and processes in the chat, and also the waiting and the failed subagents.
// It runs here with stand-ins for Pi's ExtensionAPI, for pi-subagents 0.27.0 and for pi-processes 0.14.0.
// The stand-ins for pi-subagents and pi-processes send the events that the extension listens to, and answer its requests for their lists.
// Their answers have the fields that the extension reads.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once, type EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeRegistry } from "../../host/registry.ts";
import { loadExtension, type ExtensionEnv } from "./harness.ts";

const EXT = "pi-chat-subagents-processes.ts";

/** Loads the extension as in a chat host's own Pi, and records the widgets that the chat shows. */
async function load(t: TestContext, env: ExtensionEnv = {}) {
  const { handlers, events } = await loadExtension(t, EXT, { HERDR_CHAT_HOST: "1", ...env });
  const widgets: Record<string, string[]> = {};
  // This keeps widgets as the host does: a widget stays until its extension clears it.
  const statuses: Record<string, string> = {};
  const ui = {
    setWidget: (key: string, lines?: string[]) => void (lines ? (widgets[key] = lines) : delete widgets[key]),
    setStatus: (key: string, text?: string) => void (text ? (statuses[key] = text) : delete statuses[key]),
  };
  return {
    events, statuses,
    start: () => handlers.session_start!({ reason: "startup" }, { ui }),
    toolCallEnds: () => handlers.tool_execution_end!({ toolName: "Agent" }, { ui }),
    message: (source: "rpc" | "extension") => handlers.input!({ text: "Go on", source }, { ui }),
    shutdown: () => handlers.session_shutdown!({ reason: "new" }, { ui }),
    /** Checks what the chat shows once every reply has arrived. */
    async shows(want: Record<string, string[]>) {
      await new Promise((resolve) => setImmediate(resolve));
      assert.deepEqual(widgets, want);
    },
  };
}

type Subagent = { id: string; type: string; description?: string; parentAgentId?: string; workflowId?: string; error?: string; sessionFile?: string };
type Workflow = { id: string; name: string; description: string };

/** A stand-in for pi-subagents. */
function fakePiSubagents(events: EventEmitter) {
  let agents: (Subagent & { status: string; completedAt?: number })[] = []; // the one that started last comes first
  const workflows: (Workflow & { status: string })[] = []; // the one that started last comes last
  const answer = (request: string, data: () => object) => events.on(request, async ({ requestId }: { requestId: string }) => {
    const reply = { success: true, data: structuredClone(data()) };
    await null; // Pi-subagents doesn't reply at once, either.
    events.emit(`${request}:reply:${requestId}`, reply);
  });
  answer("subagents:rpc:list", () => ({ agents }));
  answer("subagents:rpc:workflow_list", () => ({ workflows }));
  return {
    /** Sets a subagent's status, and sends an event if one is given. */
    subagent(agent: Subagent, status: string, event?: "created" | "started" | "usage" | "completed" | "failed") {
      const known = agents.find((a) => a.id === agent.id);
      const now = { ...agent, status, completedAt: status === "queued" || status === "running" ? undefined : Date.now() };
      if (known?.status === "running") Object.assign(known, now);
      else agents = [now, ...agents.filter((a) => a !== known)];
      if (event) events.emit(`subagents:${event}`, now);
    },
    /** Drops a subagent's record. Pi-subagents doesn't send an event for this. */
    drop: (id: string) => void (agents = agents.filter((a) => a.id !== id)),
    /** Sets a workflow's status, and sends the event that belongs to it. */
    workflow(run: Workflow, status: "running" | "completed" | "failed" | "killed") {
      const known = workflows.find((w) => w.id === run.id);
      if (known) known.status = status;
      else workflows.push({ ...run, status });
      events.emit(`subagents:workflow_${status === "running" ? "started" : "settled"}`, { ...run, status });
    },
  };
}

/** A stand-in for pi-processes. For each process in its list, it starts a real one in a process group of its own. */
function fakePiProcesses(t: TestContext, events: EventEmitter) {
  const list: { name: string; status: string; child: ChildProcess }[] = [];
  t.after(() => list.forEach((p) => p.child.kill("SIGKILL")));
  events.on("processes:request:list", (request: { reply: (all: unknown[]) => void }) =>
    request.reply(list.map(({ name, status, child }) => ({ name, status, pid: child.pid }))));
  return {
    /** Sets a process's status, and says that the list has changed. */
    proc(name: string, status: string) {
      const known = list.find((p) => p.name === name);
      if (known) known.status = status;
      else list.push({ name, status, child: spawn("sleep", ["60"], { detached: true, stdio: "ignore" }) });
      const ended = status === "exited" || status === "killed";
      events.emit("processes:changed", { reason: ended ? "ended" : known ? "updated" : "started" });
    },
    /** Ends a process that did not stop in time. Pi-processes doesn't notice that, so the list stays as it is. */
    async endsLate(name: string) {
      const { child } = list.find((p) => p.name === name)!;
      child.kill("SIGKILL");
      await once(child, "exit");
    },
  };
}

const explore = { id: "a1", type: "Explore", description: "Find the session lock" };
const plan = { id: "a2", type: "Plan", description: "Plan the fix" };
const review = { id: "wf_1", name: "review-changes", description: "Review the changed files" };

test("subagents-processes extension: the chat lists each running subagent, and drops it when it completes or is stopped", async (t) => {
  const { events, start, shows } = await load(t);
  const { subagent } = fakePiSubagents(events);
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
  subagent(explore, "steered", "completed"); // it reached its turn limit, but still gave its answer
  await shows({});
});

test("subagents-processes extension: the chat lists a subagent that waits for a free slot, and drops it when it is stopped, although pi-subagents doesn't send an event for that", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { events, start, shows } = await load(t);
  const { subagent } = fakePiSubagents(events);
  start();
  subagent(explore, "queued", "created");
  subagent(plan, "queued", "created");
  await shows({ subagents: ["Plan · Plan the fix · waiting", "Explore · Find the session lock · waiting"] });
  subagent(explore, "running", "started");
  await shows({ subagents: ["Explore · Find the session lock", "Plan · Plan the fix · waiting"] });
  subagent(plan, "stopped");
  t.mock.timers.tick(30_000);
  await shows({ subagents: ["Explore · Find the session lock"] });
});

/** The registry of a chat, in which its host notes when the person sent a message. */
function registryOf(t: TestContext) {
  const stateDir = mkdtempSync(join(tmpdir(), "pi-chat-registry-"));
  t.after(() => rmSync(stateDir, { recursive: true }));
  const personSentAt = (lastMessageAt: number) => writeRegistry(stateDir, {
    v: 1, chat: "c-a", pid: null, port: null, wsPort: null, token: "", cwd: stateDir, sessionFile: null, terminal: null, agentVersion: null, lastMessageAt,
  });
  return { env: { PI_CHAT_ID: "c-a", PI_CHAT_STATE_DIR: stateDir }, personSentAt };
}

test("subagents-processes extension: the chat lists failed subagents first, with the reason, until the person sends a message", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
  const { env, personSentAt } = registryOf(t);
  const { events, start, message, shows } = await load(t, env);
  const { subagent } = fakePiSubagents(events);
  start();
  const failed = { ...explore, error: "\n429 Too many requests\nretry-after: 60" };
  subagent(failed, "running", "started");
  subagent(plan, "running", "started");
  subagent(failed, "error", "failed");
  await shows({ subagents: ["Explore · Find the session lock · failed: 429 Too many requests", "Plan · Plan the fix"] });
  subagent(plan, "aborted", "failed"); // pi-subagents gives no error for this
  await shows({ subagents: ["Plan · Plan the fix · failed: reached its turn limit", "Explore · Find the session lock · failed: 429 Too many requests"] });
  message("extension");
  await shows({ subagents: ["Plan · Plan the fix · failed: reached its turn limit", "Explore · Find the session lock · failed: 429 Too many requests"] });
  t.mock.timers.tick(1);
  personSentAt(Date.now());
  message("rpc");
  await shows({});
  // The same subagent is resumed, and fails again.
  subagent(explore, "running", "started");
  await shows({ subagents: ["Explore · Find the session lock"] });
  t.mock.timers.tick(1);
  subagent(explore, "error", "failed"); // with no error
  await shows({ subagents: ["Explore · Find the session lock · failed"] });
});

test("subagents-processes extension: a failed subagent stays in the list while Pi gets a message, until the host says that the person sent one", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
  const { env, personSentAt } = registryOf(t);
  const { events, start, message, shows } = await load(t, env);
  const { subagent } = fakePiSubagents(events);
  start();
  personSentAt(900); // a follow-up, which the host holds
  subagent(explore, "error", "failed");
  t.mock.timers.tick(100);
  message("rpc"); // the host sends the follow-up
  await shows({ subagents: ["Explore · Find the session lock · failed"] });
  personSentAt(1200); // another follow-up, which the host holds too
  t.mock.timers.tick(30_000);
  await shows({});
});

test("subagents-processes extension: the chat drops a failed subagent once pi-subagents has dropped its record", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { events, start, shutdown, shows } = await load(t);
  const { subagent, drop } = fakePiSubagents(events);
  start();
  for (const a of [explore, plan]) subagent({ ...a, error: "No API key" }, "error", "failed");
  t.mock.timers.tick(30_000);
  await shows({ subagents: ["Plan · Plan the fix · failed: No API key", "Explore · Find the session lock · failed: No API key"] });
  drop("a2");
  t.mock.timers.tick(30_000);
  await shows({ subagents: ["Explore · Find the session lock · failed: No API key"] });
  // Once the session has ended, the extension stops asking.
  shutdown();
  let asked = 0;
  events.on("subagents:rpc:list", () => asked++);
  t.mock.timers.tick(120_000);
  assert.equal(asked, 0);
});

test("subagents-processes extension: the chat lists a subagent that is resumed in the foreground, from its first new message until the tool call that resumed it ends", async (t) => {
  const { events, start, toolCallEnds, shows } = await load(t);
  const { subagent } = fakePiSubagents(events);
  start();
  subagent(explore, "running"); // Pi-subagents doesn't send an event for this.
  subagent(explore, "running", "usage");
  await shows({ subagents: ["Explore · Find the session lock"] });
  subagent(explore, "completed"); // Pi-subagents doesn't send an event for this, either.
  toolCallEnds();
  await shows({});
});

test("subagents-processes extension: the chat lists each running workflow, and drops it when it completes, fails or is stopped", async (t) => {
  const { events, start, shows } = await load(t);
  const { workflow } = fakePiSubagents(events);
  start();
  await shows({});
  const tests = { id: "wf_2", name: "fix-tests", description: "Fix the failing tests" };
  for (const run of [review, tests]) workflow(run, "running");
  await shows({ workflows: ["review-changes · Review the changed files", "fix-tests · Fix the failing tests"] });
  workflow(review, "completed");
  await shows({ workflows: ["fix-tests · Fix the failing tests"] });
  workflow(tests, "failed");
  await shows({});
  workflow({ ...review, id: "wf_3" }, "running");
  await shows({ workflows: ["review-changes · Review the changed files"] });
  workflow({ ...review, id: "wf_3" }, "killed");
  await shows({});
});

test("subagents-processes extension: it leaves out the subagents that another subagent or a workflow started", async (t) => {
  const { events, start, shows } = await load(t);
  const { subagent, workflow } = fakePiSubagents(events);
  start();
  workflow(review, "running");
  const nested = { ...plan, id: "a3", parentAgentId: "a1" }, step = { ...plan, id: "a4", workflowId: "wf_1" };
  for (const a of [explore, nested, step]) subagent(a, "running", "started");
  await shows({ subagents: ["Explore · Find the session lock"], workflows: ["review-changes · Review the changed files"] });
  for (const a of [nested, step]) subagent(a, "error", "failed");
  await shows({ subagents: ["Explore · Find the session lock"], workflows: ["review-changes · Review the changed files"] });
});

test("subagents-processes extension: the chat shows only the type of a subagent that another extension started without a description", async (t) => {
  const { events, start, shows } = await load(t);
  const { subagent } = fakePiSubagents(events);
  start();
  subagent({ id: "a1", type: "Explore" }, "running", "started");
  await shows({ subagents: ["Explore"] });
});

test("subagents-processes extension: the chat lists each running process, even while it is being stopped, and drops it when it ends", async (t) => {
  const { events, start, shows } = await load(t);
  const { proc } = fakePiProcesses(t, events);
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

test("subagents-processes extension: if a process did not stop in time and ends later, the chat drops it, although pi-processes doesn't notice", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { events, start, shows } = await load(t);
  const { proc, endsLate } = fakePiProcesses(t, events);
  start();
  for (const name of ["dev-server", "tests"]) proc(name, "terminate_timeout");
  t.mock.timers.tick(5000);
  await shows({ processes: ["dev-server · did not stop in time", "tests · did not stop in time"] }); // both still run
  await endsLate("dev-server");
  t.mock.timers.tick(5000);
  await shows({ processes: ["tests · did not stop in time"] });
  proc("tests", "terminating"); // somebody kills it with /ps:kill, a command of pi-processes
  t.mock.timers.tick(5000);
  await shows({ processes: ["tests · stopping"] });
  await endsLate("tests");
  t.mock.timers.tick(5000);
  await shows({});
});

test("subagents-processes extension: it no longer checks a process once the process or the session has ended", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { events, start, shutdown, shows } = await load(t);
  const { proc } = fakePiProcesses(t, events);
  start();
  proc("dev-server", "terminate_timeout");
  proc("dev-server", "killed");
  proc("new-dev-server", "running"); // the extension didn't know this one when it planned its next check
  t.mock.timers.tick(5000);
  await shows({ processes: ["new-dev-server · running"] });
  proc("new-dev-server", "terminate_timeout");
  shutdown();
  t.mock.timers.tick(5000);
  const checks = t.mock.method(process, "kill").mock;
  t.mock.timers.tick(5000);
  assert.equal(checks.callCount(), 0);
});

test("subagents-processes extension: a process stays in the list as long as one of its children runs", async (t) => {
  const { events, start, shows } = await load(t);
  const shell = spawn("sh", ["-c", "sleep 60 &"], { detached: true, stdio: "ignore" });
  t.after(() => process.kill(-shell.pid!, "SIGKILL"));
  await once(shell, "exit");
  events.on("processes:request:list", ({ reply }) => reply([{ name: "dev-server", pid: shell.pid, status: "running" }]));
  start();
  await shows({ processes: ["dev-server · running"] });
});

test("subagents-processes extension: the chat also lists another user's process, such as one that was started with sudo", async (t) => {
  const { events, start, shows } = await load(t);
  const { proc } = fakePiProcesses(t, events);
  t.mock.method(process, "kill", () => {
    throw Object.assign(new Error("kill EPERM"), { code: "EPERM" });
  });
  start();
  proc("dev-server", "running");
  await shows({ processes: ["dev-server · running"] });
});

test("subagents-processes extension: subagents, workflows and processes have a widget each, and the chat also lists those that were already running when the session opened", async (t) => {
  const { events, start, shows } = await load(t);
  const { subagent, workflow } = fakePiSubagents(events), { proc } = fakePiProcesses(t, events);
  subagent(explore, "running", "started");
  workflow(review, "running");
  proc("dev-server", "running");
  await shows({}); // there is no chat to show them in yet
  start();
  await shows({ subagents: ["Explore · Find the session lock"], workflows: ["review-changes · Review the changed files"], processes: ["dev-server · running"] });
});

test("subagents-processes extension: all three lists go when the session ends, whatever the two extensions still send", async (t) => {
  const { events, start, shutdown, shows } = await load(t);
  const { subagent, workflow } = fakePiSubagents(events), { proc } = fakePiProcesses(t, events);
  start();
  subagent(explore, "running", "started");
  workflow(review, "running");
  for (const name of ["dev-server", "tests"]) proc(name, "running");
  await shows({ subagents: ["Explore · Find the session lock"], workflows: ["review-changes · Review the changed files"], processes: ["dev-server · running", "tests · running"] });
  // The replies that list these two arrive after the session has ended.
  subagent(plan, "running", "started");
  workflow({ ...review, id: "wf_2" }, "running");
  shutdown();
  await shows({});
  subagent(explore, "stopped", "failed");
  workflow(review, "killed");
  proc("tests", "killed");
  await shows({});
});

test("subagents-processes extension: a host that can open a subagent gets the list as data, with each session file", async (t) => {
  const { events, start, shutdown, shows, statuses } = await load(t, { PI_CHAT_SUBAGENTS: "1" });
  const { subagent, workflow } = fakePiSubagents(events);
  const list = () => JSON.parse(statuses["pi-chat-subagents"] ?? "null");
  start();
  workflow(review, "running");
  subagent({ ...explore, sessionFile: "/s/a1.jsonl" }, "running", "started");
  subagent(plan, "queued", "created");
  await shows({ workflows: ["review-changes · Review the changed files"] }); // only the subagents come as data
  assert.deepEqual(list(), [
    { id: "a2", name: "Plan · Plan the fix", line: "Plan · Plan the fix · waiting", running: false },
    { id: "a1", name: "Explore · Find the session lock", line: "Explore · Find the session lock", running: true, sessionFile: "/s/a1.jsonl" },
  ]);
  subagent({ ...explore, sessionFile: "/s/a1.jsonl", error: "No API key" }, "error", "failed");
  subagent(plan, "stopped", "failed");
  await shows({ workflows: ["review-changes · Review the changed files"] });
  assert.deepEqual(list(), [{ id: "a1", name: "Explore · Find the session lock", line: "Explore · Find the session lock · failed: No API key", running: false, sessionFile: "/s/a1.jsonl" }]);
  shutdown();
  assert.deepEqual(statuses, {});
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
