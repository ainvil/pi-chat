import { test } from "node:test";
import assert from "node:assert/strict";
import { startHost, idle, sleep } from "./harness.ts";

test("steer during a tool: queued in the strip, then delivered once as a queued user message", async () => {
  const h = await startHost({ name: "steer", scenario: "steer.json", speed: 2 });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    await c.req("send", { text: "Sleep, then report" });
    await c.waitFor((x) => x.items.some((i) => i.kind === "tool" && i.status === "running"), 5000, "tool running");
    const r = await c.req("send", { text: "Actually, stop sleeping and list files" });
    assert.equal(r.disposition, "queued");
    await c.waitFor((x) => x.state.queue.steering.length === 1, 2000, "queue strip");
    assert.deepEqual(c.state.queue.steering, ["Actually, stop sleeping and list files"]);
    assert.equal(c.items.filter((i) => i.kind === "user").length, 1, "not in the timeline while queued");
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.kind === "assistant" && i.text.startsWith("Slept.")), 10_000, "answer");
    const users = c.items.filter((i) => i.kind === "user");
    assert.deepEqual(users.map((u) => [u.text, u.source]), [
      ["Sleep, then report", "composer"],
      ["Actually, stop sleeping and list files", "queued"],
    ]);
    // The steer lands after the tool, before the next model call.
    const kinds = c.items.map((i) => i.kind);
    assert.deepEqual(kinds, ["user", "assistant", "tool", "user", "assistant"]);
    assert.deepEqual(c.state.queue, { steering: [], followUp: [] });
    const sent = h.piCommands().filter((x) => x.type === "prompt");
    assert.equal(sent[1].streamingBehavior, "steer");
    h.artifact("steer-during-tool");
  } finally {
    await h.stop();
  }
});

test("abort mid-tool with a queue: clear_queue then abort, the steer then the held follow-up restored, nothing runs after", async () => {
  const h = await startHost({ name: "abort", scenario: "abort.json", speed: 1 });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    await c.req("send", { text: "Build it" });
    await c.waitFor((x) => x.items.some((i) => i.kind === "tool" && i.status === "running" && i.output.includes("unit 2")), 5000, "tool ticking");
    await c.req("send", { text: "quick: then run the tests", mode: "followUp" });
    await c.req("send", { text: "quick: and use verbose output" });
    await c.waitFor((x) => x.state.queue.followUp.length === 1 && x.state.queue.steering.length === 1, 2000, "two queued");
    const { restored } = await c.req("abort");
    assert.deepEqual(restored, ["quick: and use verbose output", "quick: then run the tests"], "Pi's steers first, then the host's held follow-up");
    await c.waitFor(idle, 5000, "idle after abort");
    await sleep(400); // Would a queued message start a new run?
    assert.equal(c.state.phase, "idle");
    const tool = c.items.find((i) => i.kind === "tool");
    assert.equal(tool.status, "error");
    assert.match(tool.output, /compiling unit 2[\s\S]*Command aborted/);
    assert.ok(!c.items.some((i) => i.kind === "assistant" && i.text === "Quick answer."), "no queued run after the abort");
    assert.equal(c.items.filter((i) => i.kind === "user").length, 1, "queued texts never became timeline items");
    assert.deepEqual(c.state.queue, { steering: [], followUp: [] });
    const types = h.piCommands().map((x) => x.type);
    const ci = types.indexOf("clear_queue");
    assert.ok(!h.piCommands().some((x) => x.type === "prompt" && x.message === "quick: then run the tests"), "the held follow-up never reached Pi");
    assert.ok(ci >= 0 && types.indexOf("abort") > ci, `clear_queue before abort: ${types.join(",")}`);
    await h.waitStatus(/^idle$/);
    await h.waitTranscript(/^· \$ make build ✗$/m);
    h.artifact("abort-mid-tool-with-queue");
  } finally {
    await h.stop();
  }
});

test("/new during a run: the run stops first, and the new session starts empty", async () => {
  const h = await startHost({ name: "new-mid-run", scenario: "abort.json" });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    await c.req("send", { text: "Build it" });
    await c.waitFor((x) => x.items.some((i) => i.kind === "tool" && i.status === "running"), 5000, "tool running");
    const old = c.state.sessionFile;
    await c.req("send", { text: "/new" });
    await c.waitFor((x) => idle(x) && x.state.sessionFile !== old, 5000, "a new session");
    assert.equal(c.items.length, 0);
    assert.deepEqual(h.piCommands().map((x) => x.type).filter((t) => t === "abort" || t === "new_session"), ["abort", "new_session"]);
    await c.req("send", { text: "a quick one" });
    await c.waitFor((x) => idle(x) && x.items.at(-1)?.text === "Quick answer.", 5000, "answered");
    assert.deepEqual(c.items.map((i) => i.text), ["a quick one", "Quick answer."], "nothing of the old run");
    h.artifact("new-mid-run");
  } finally {
    await h.stop();
  }
});

test("Esc while a dialog is open cancels the dialog and stops the run", async () => {
  const h = await startHost({ name: "abort-dialog", scenario: "dialogs.json", speed: 1 });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    await c.req("send", { text: "Delete the build folder" });
    await c.waitFor((x) => x.state.dialog?.method === "select", 5000, "select open");
    await c.req("abort");
    await c.waitFor((x) => idle(x) && x.state.dialog === null, 5000, "idle, no dialog");
    const answered = h.piCommands().filter((x) => x.type === "extension_ui_response");
    assert.ok(answered.length >= 1 && answered.every((x) => x.cancelled === true), "every open dialog cancelled");
    assert.equal(answered[0].id, "dlg-1", "the select first");
    h.artifact("abort-cancels-dialog");
  } finally {
    await h.stop();
  }
});

test("a subagent report (hc send) mid-run is queued with its sender, then lands as a user item from it", async () => {
  const h = await startHost({ name: "steer-report", scenario: "steer.json", speed: 2 });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    await c.req("send", { text: "Sleep, then report" });
    await c.waitFor((x) => x.items.some((i) => i.kind === "tool" && i.status === "running"), 5000, "tool running");
    h.writeStdin('\u001b[200~<hc from="t7 review">Two bugs in x.rs</hc>\u001b[201~\r');
    await c.waitFor((x) => x.state.queue.steering.length === 1, 2000, "queue strip");
    const q = c.state.queue;
    assert.deepEqual([q.steering, q.steeringFrom, q.followUp, q.followUpFrom], [["Two bugs in x.rs"], ["t7 review"], [], []]);
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.kind === "assistant" && i.text.startsWith("Slept.")), 10_000, "answer");
    const report = c.items.find((i) => i.kind === "user" && i.text === "Two bugs in x.rs");
    assert.deepEqual([report.source, report.from], ["queued", "t7 review"]);
    assert.deepEqual(c.state.queue, { steering: [], followUp: [] });
    h.artifact("steer-report");
  } finally {
    await h.stop();
  }
});

test("abort with an hc envelope in Pi's queue: the text goes back to the composer without its envelope, as its lane showed it", async () => {
  const h = await startHost({ name: "abort-report", scenario: "abort.json", speed: 1 });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    await c.req("send", { text: "Build it" });
    await c.waitFor((x) => x.items.some((i) => i.kind === "tool" && i.status === "running"), 5000, "tool running");
    // Pi's queue holds the text in its envelope, as when an extension queues an `hc send`; the lane shows it without.
    await c.req("send", { text: '<hc from="t7 review">Two bugs in x.rs</hc>', mode: "steer" });
    await c.waitFor((x) => x.state.queue.steering.length === 1, 2000, "queue strip");
    assert.deepEqual([c.state.queue.steering, c.state.queue.steeringFrom], [["Two bugs in x.rs"], ["t7 review"]]);
    const { restored } = await c.req("abort");
    assert.deepEqual(restored, ["Two bugs in x.rs"]);
    await c.waitFor(idle, 5000, "idle after abort");
    assert.deepEqual(c.state.queue, { steering: [], followUp: [] });
    h.artifact("abort-report");
  } finally {
    await h.stop();
  }
});

test("abort before Pi echoes a held follow-up it was sent: the echo confirms the follow-up's item, no second one", async () => {
  const scenario = {
    // Pi starts each prompt's run 1 s after it gets it, as when an extension's handler is slow.
    startDelayMs: 1000,
    prompts: [
      {
        match: "^work",
        once: false,
        steps: [
          { assistant: { text: "Working.", tools: [{ name: "bash", args: { command: "sleep 1" } }] } },
          { tool: { name: "bash", duration: 1000, output: "slept\n" } },
          { assistant: { text: "Worked." } },
        ],
      },
    ],
    default: [{ assistant: { text: "Followed up." } }],
  };
  const h = await startHost({ name: "abort-held-sent", scenario, speed: 1 });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    await c.req("send", { text: "work for a while" });
    await c.waitFor((x) => x.items.some((i) => i.kind === "tool" && i.status === "running"), 5000, "tool running");
    await c.req("send", { text: "fu after", mode: "followUp" });
    // The run settles and the host sends the follow-up as a prompt: on the timeline at once, not yet echoed.
    await c.waitFor((x) => x.items.some((i) => i.kind === "user" && i.text === "fu after"), 10_000, "the follow-up sent");
    assert.deepEqual(await c.req("abort"), { restored: [] });
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.kind === "assistant" && i.text === "Followed up." && !i.streaming), 10_000, "Pi echoed and answered it");
    const users = c.items.filter((i) => i.kind === "user").map((i) => `${i.source}:${i.text}`);
    assert.deepEqual(users, ["composer:work for a while", "queued:fu after"]);
    h.artifact("abort-held-sent");
  } finally {
    await h.stop();
  }
});
