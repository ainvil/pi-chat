// The lists of subagents, workflows and processes that a chat shows, with the real pi and the real extensions
// that the lists come from: pi-subagents and pi-processes.
// The tests in subagents-processes-extension.test.ts use stand-ins for both, so they still pass if a new version of
// one of them sends other events or answers the request for its list differently. These tests fail then.
// CI installs the versions that tests/real-pi/package.json names. To use a newer version, raise it there.
// The tests look for the two packages where `npm install --global` puts them, or in the folders that the variables
// PI_SUBAGENTS and PI_PROCESSES name. The tests start pi as real-pi.ts describes.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { idle, sleep } from "./harness.ts";
import { extension, PI_ARGS, piMissing, start } from "./real-pi.ts";

const globalRoot = () => spawnSync("npm", ["root", "--global"], { encoding: "utf8" }).stdout?.trim() ?? "";
const SUBAGENTS = process.env.PI_SUBAGENTS ?? join(globalRoot(), "@tintinweb", "pi-subagents");
const PROCESSES = process.env.PI_PROCESSES ?? join(globalRoot(), "@aliou", "pi-processes");

// A machine without pi or without one of the packages skips these tests. In CI, they fail then.
const missing = [SUBAGENTS, PROCESSES].find((dir) => !existsSync(join(dir, "package.json")));
const opts = { skip: piMissing() || (!process.env.CI && missing ? `no package at ${missing}` : false), timeout: 120_000 };

type Call = { tool: string; args: object };
/** A message that has the scripted model make these tool calls, one in each answer. */
const run = (...calls: Call[]) => calls.map((c) => `${c.tool} ${JSON.stringify(c.args)}`).join("\nthen {}\n");
const bash = (command: string): Call => ({ tool: "bash", args: { command } });
const startProcess = (name: string, command: string): Call => ({ tool: "process", args: { action: "start", name, command } });
const agent = (type: string, description: string, calls: Call[], more = {}): Call =>
  ({ tool: "Agent", args: { subagent_type: type, description, prompt: run(...calls), run_in_background: true, ...more } });
const workflow = (name: string, description: string, ...prompts: string[]): Call =>
  ({ tool: "SubagentWorkflow", args: { script: `export const meta = ${JSON.stringify({ name, description })}\n${prompts.map((p) => `await agent(${JSON.stringify(p)})`).join("\n")}` } });

/** A chat whose pi has our extension and these packages. */
async function chat(t: TestContext, packages = [SUBAGENTS, PROCESSES], files: Record<string, string> = {}) {
  const h = await start("extensions", { "settings.json": JSON.stringify({ packages }), ...files }, {
    piArgs: [...PI_ARGS, ...extension("extension", "pi-chat-subagents-processes.ts"), "--thinking", "off"],
  });
  t.after(() => h.stop());
  const c = h.client;
  const settled = () => c.waitFor(idle, 60_000, "idle");
  await settled();
  const lists = (state: any) => JSON.stringify(Object.fromEntries(state.widgets.map((w: any) => [w.key, w.lines.map((l: any[]) => l.map((s) => s.text).join(""))])));
  return {
    c, settled,
    send: (...calls: Call[]) => c.req("send", { text: run(...calls) }),
    /** Waits until the chat shows these lists, and nothing else. */
    shows: (want: object) => c.waitFor((x: any) => lists(x.state) === JSON.stringify(want), 30_000, JSON.stringify(want)),
  };
}

test("a subagent and a process: each line goes when its subagent or process ends", opts, async (t) => {
  const { send, shows } = await chat(t);
  await send(agent("Explore", "Find the lock", [bash("sleep 3")]), startProcess("demo", "sleep 6"));
  await shows({ subagents: ["Explore · Find the lock"], processes: ["demo · running"] });
  await shows({ processes: ["demo · running"] });
  await shows({});
});

test("a subagent opens while it runs: the chat gets its conversation, and what it does next", opts, async (t) => {
  const { c, send, shows } = await chat(t, [SUBAGENTS]);
  await send(agent("Explore", "Find the lock", [bash("sleep 3; echo first"), bash("echo second")]));
  await shows({ subagents: ["Explore · Find the lock"] });
  await c.waitFor((x: any) => x.state.widgets[0]?.opens?.[0], 30_000, "a subagent that can be opened");
  await c.req("open_subagent", { subagent: (c.state.widgets[0] as any).opens[0] });
  const items = () => c.records.flatMap((r) => (r.t === "subagent" ? r.items : r.t === "subagent_patch" ? r.upsert : []));
  const output = (text: string) => c.waitFor(() => items().some((i: any) => i.kind === "tool" && i.status === "done" && i.output.includes(text)), 30_000, text);
  await c.waitFor(() => items().some((i: any) => i.kind === "tool" && i.status === "pending"), 30_000, "the tool that runs");
  await output("first");
  await output("second");
  await c.waitFor(() => c.records.some((r) => r.t === "subagent_patch" && r.state.phase === "idle"), 30_000, "the end");
});

test("a subagent that waits for a free slot and then fails stays listed until the person sends a message", opts, async (t) => {
  const { send, settled, shows } = await chat(t, [SUBAGENTS], { "subagents.json": JSON.stringify({ maxConcurrent: 1 }) });
  await send(agent("Explore", "Find the lock", [bash("sleep 3")]), agent("Plan", "Plan the fix", [{ tool: "fail", args: { error: "No API key", times: 9 } }]));
  await shows({ subagents: ["Plan · Plan the fix · waiting", "Explore · Find the lock"] });
  await shows({ subagents: ["Plan · Plan the fix · failed: No API key"] });
  await sleep(1500); // its report starts a turn of its own, and that isn't a message from the person
  await settled();
  await shows({ subagents: ["Plan · Plan the fix · failed: No API key"] });
  await send(bash("true"));
  await shows({});
});

test("a failed subagent stays listed when the host sends a follow-up that the person queued before it failed, or another sender's message", opts, async (t) => {
  const { c, send, settled, shows } = await chat(t, [SUBAGENTS]);
  const failed = { subagents: ["Plan · Plan the fix · failed: No API key"] };
  const delivered = (text: string) => c.waitFor((x: any) => x.items.some((i: any) => i.kind === "user" && i.text === text), 30_000, text);
  await send(agent("Plan", "Plan the fix", [bash("sleep 2"), { tool: "fail", args: { error: "No API key", times: 9 } }]), bash("sleep 4"));
  await shows({ subagents: ["Plan · Plan the fix"] });
  const queued = run(bash("sleep 1; true queued"));
  assert.equal((await c.req("send", { text: queued, mode: "followUp" })).disposition, "queued");
  await shows(failed);
  assert.equal(c.state.queue.followUp.length, 1, "the subagent failed while the host held the follow-up");
  await delivered(queued);
  await sleep(500); // Pi has the message, and the list that the extension asked for has come
  await shows(failed);
  await settled();
  const other = run(bash("true other"));
  await c.req("send", { text: other, from: "t7 review" });
  await delivered(other);
  await settled();
  await shows(failed);
  await send(bash("true"));
  await shows({});
});

test("a subagent that another subagent starts isn't listed", opts, async (t) => {
  const { c, send, shows } = await chat(t);
  await send(agent("general-purpose", "Delegate", [agent("Explore", "NESTED", [bash("sleep 2")], { run_in_background: false })]));
  await shows({ subagents: ["general-purpose · Delegate"] });
  await shows({});
  if (JSON.stringify(c.records).includes("Explore · NESTED")) throw new Error("the chat listed it");
});

test("a workflow: it is listed until it ends, and its subagents aren't listed", opts, async (t) => {
  const { c, send, shows } = await chat(t);
  await send(workflow("demo", "Run two subagents", run(bash("sleep 2")), run(bash("sleep 2"))));
  await shows({ workflows: ["demo · Run two subagents"] });
  await shows({});
  if (JSON.stringify(c.records).includes('"key":"subagents"')) throw new Error("the chat listed a subagent of the workflow");
});

test("a foreground subagent that the user stops", opts, async (t) => {
  const { c, send, shows } = await chat(t);
  await send(agent("Explore", "Look around", [bash("sleep 30")], { run_in_background: false }));
  await shows({ subagents: ["Explore · Look around"] });
  await c.req("abort");
  await shows({});
});

test("a subagent that is resumed in the foreground", opts, async (t) => {
  const { send, settled, shows } = await chat(t);
  await send(agent("Explore", "Find the lock", [bash("sleep 1")]));
  await shows({ subagents: ["Explore · Find the lock"] });
  await shows({});
  await sleep(1500); // its report starts a turn of its own
  await settled();
  await send(agent("Explore", "Find the lock", [bash("sleep 3")], { resume: "$AGENT", run_in_background: false }));
  await shows({ subagents: ["Explore · Find the lock"] });
  await shows({});
});

test("a process that ignores its stop signal, until /ps:kill ends it", opts, async (t) => {
  const { c, send, settled, shows } = await chat(t);
  await send(startProcess("stubborn", "trap '' TERM; for i in $(seq 300); do sleep 0.2; done"), bash("sleep 1"), { tool: "process", args: { action: "stop", id: "$PROC" } });
  await shows({ processes: ["stubborn · running"] });
  await shows({ processes: ["stubborn · stopping"] });
  await shows({ processes: ["stubborn · did not stop in time"] });
  await settled();
  await c.req("send", { text: "/ps:kill" });
  await shows({});
});

test("a process that ends after its stop has timed out, which pi-processes doesn't notice (aliou/pi-processes#184)", opts, async (t) => {
  const { send, shows } = await chat(t);
  await send(startProcess("late", "trap '' TERM; sleep 15"), bash("sleep 1"), { tool: "process", args: { action: "stop", id: "$PROC" } });
  await shows({ processes: ["late · running"] });
  await shows({ processes: ["late · stopping"] });
  await shows({ processes: ["late · did not stop in time"] });
  await shows({});
});

test("/new clears both lists, and the new session has its own", opts, async (t) => {
  const { c, send, settled, shows } = await chat(t);
  await send(agent("Explore", "Look around", [bash("sleep 60")]), startProcess("demo", "sleep 60"));
  await shows({ subagents: ["Explore · Look around"], processes: ["demo · running"] });
  await settled();
  await c.req("new_session", {}, 60_000);
  await shows({});
  await send(startProcess("again", "sleep 2"));
  await shows({ processes: ["again · running"] });
  await shows({});
});

test("only one of the two packages is installed", opts, async (t) => {
  const one = await chat(t, [SUBAGENTS]), other = await chat(t, [PROCESSES]);
  await one.send(agent("Explore", "Look around", [bash("sleep 1")]));
  await one.shows({ subagents: ["Explore · Look around"] });
  await one.shows({});
  await other.send(startProcess("demo", "sleep 2"));
  await other.shows({ processes: ["demo · running"] });
  await other.shows({});
});
