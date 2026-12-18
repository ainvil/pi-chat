// The user's prompt is on the timeline as soon as it is sent. Pi echoes a prompt
// only once its run starts, and an extension's handler can hold the run back for
// seconds. A chat that waited for the echo would show the prompt late. The echo
// confirms the same item; it never adds a second one.
import { test } from "node:test";
import assert from "node:assert/strict";
import { idle, startHost } from "./harness.ts";

test("pi: a prompt that an extension holds back shows at once; its echo confirms it", async () => {
  const h = await startHost({ name: "echo-pi-slow", speed: 1, scenario: { startDelayMs: 1000, default: [{ assistant: { text: "done" } }] } });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000, "started");
    const t0 = Date.now();
    const sent = c.req("send", { text: "first" });
    // A host that waited for Pi's echo would show the message after 1000 ms.
    // An 800 ms window fails that host and leaves room for a busy runner.
    await c.waitFor((x) => x.items.some((i) => i.kind === "user"), 800, "the prompt on the timeline before the echo");
    const shown = c.items.find((i) => i.kind === "user");
    assert.equal(shown.text, "first");
    assert.equal(shown.source, "composer");
    assert.deepEqual(c.items.filter((i) => i.kind !== "notice").map((i) => i.kind), ["user"], `nothing of the answer yet (${Date.now() - t0} ms)`);
    await sent;
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.kind === "assistant" && i.text === "done"), 15_000, "answered");
    const users = c.items.filter((i) => i.kind === "user");
    assert.deepEqual(users.map((u) => [u.id, u.text]), [[shown.id, "first"]], "the echo confirmed the shown item");
    h.artifact("echo-pi-slow");
  } finally {
    await h.stop();
  }
});

test("pi: an expanded prompt template's echo updates the shown item; a prompt Pi rejects leaves the timeline", async () => {
  const expanded = "Review this diff carefully:\n\nsrc/x.ts";
  const h = await startHost({
    name: "echo-pi", speed: 1,
    scenario: { expandPrompts: { "^/review (.*)$": expanded.replace("src/x.ts", "$1") }, rejectPrompts: "^nope", default: [{ assistant: { text: "done" } }] },
  });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000, "started");
    await c.req("send", { text: "/review src/x.ts" });
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.kind === "assistant" && i.text === "done"), 10_000, "answered");
    const users = c.items.filter((i) => i.kind === "user");
    assert.deepEqual(users.map((u) => [u.text, u.source]), [[expanded, "composer"]], "one item, with the text Pi expanded");

    const before = c.items.map((i) => i.id);
    await assert.rejects(c.req("send", { text: "nope, not this" }), /Rejected: nope/);
    await c.waitFor((x) => x.items.some((i) => i.kind === "notice" && /rejected the message/.test(i.text)), 3000, "the error notice");
    assert.deepEqual(c.items.filter((i) => i.kind !== "notice").map((i) => i.id), before, "the rejected prompt's item is gone");
    assert.equal(c.state.phase, "idle");
    assert.equal(c.state.editorText, null, "fast rejection errors send directly, without also setting editorText");
  } finally {
    await h.stop();
  }
});

test("pi: a rejection after send returned pending restores a composer draft via editorText, not external sends, and doesn't duplicate drained follow-ups", async () => {
  const h = await startHost({
    name: "echo-pi-late-reject", speed: 1,
    scenario: {
      rejectPrompts: "^nope",
      rejectDelayMs: 1700,
      prompts: [
        {
          match: "^work",
          once: false,
          steps: [
            { assistant: { text: "Working.", tools: [{ name: "bash", args: { command: "sleep 1" } }] } },
            { tool: { name: "bash", duration: 600, output: "ok\n" } },
            { assistant: { text: "Worked." } },
          ],
        },
      ],
    },
  });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000, "started");

    // 1. Composer send that rejects after SEND_REPLY_WAIT_MS: send returns pending, so the host restores via editorText.
    const res = await c.req("send", { text: "nope later" });
    assert.equal(res.disposition, "pending");
    await c.waitFor((x) => x.state.editorText === "nope later", 3000, "late rejection restores draft via editorText");
    await c.waitFor((x) => x.items.some((i) => i.kind === "notice" && /Rejected: nope later/.test(i.text)), 2000, "the error notice");
    assert.equal(c.items.filter((i) => i.kind === "user").length, 0, "the rejected prompt's item is gone");
    assert.equal(c.state.phase, "idle");
    await c.req("ack_editor_text");
    await c.waitFor((x) => x.state.editorText === null, 2000);

    // 2. External send (e.g. hc send) that rejects late must not land in the user's composer.
    const ext = await c.req("send", { text: "nope external", source: "external", from: "reviewer" });
    assert.equal(ext.disposition, "pending");
    await c.waitFor((x) => x.items.some((i) => i.kind === "notice" && /Rejected: nope external/.test(i.text)), 3000, "external error notice");
    assert.equal(c.state.editorText, null, "external send never populates editorText");

    // 3. A held follow-up drained by the host that rejects late is returned via editorText once (not duplicated).
    await c.req("send", { text: "work first" });
    await c.waitFor((x) => x.items.some((i) => i.kind === "tool" && i.status === "running"), 5000, "tool running");
    assert.equal((await c.req("send", { text: "nope followup", mode: "followUp" })).disposition, "queued");
    await c.waitFor((x) => x.items.some((i) => i.kind === "notice" && /Rejected: nope followup/.test(i.text)), 8000, "follow-up rejected");
    await c.waitFor((x) => x.state.editorText === "nope followup", 2000, "follow-up restored");
    await c.waitFor(idle, 5000, "the run settled");
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(c.state.editorText, "nope followup", "returned once, not twice");
  } finally {
    await h.stop();
  }
});

test("pi: after /new, an extension's command that still waits for an answer doesn't take the next message's echo", async () => {
  // Pi never echoes an extension's command. If the adapter kept it past /new, the echo of "hello" would confirm it,
  // and the chat would show "hello" twice.
  const h = await startHost({ name: "echo-pi-new-session", speed: 1, scenario: {
    extensionCommands: { ask: [{ dialog: { method: "confirm", title: "Delete the branch?" } }] },
    default: [{ assistant: { text: "done" } }],
  } });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000, "started");
    await c.req("send", { text: "/ask" });
    await c.waitFor((x) => x.state.dialog?.title === "Delete the branch?", 5000, "the command's question");
    await c.req("new_session");
    await c.req("send", { text: "hello" });
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.kind === "assistant" && i.text === "done"), 10_000, "answered");
    assert.deepEqual(c.items.filter((i) => i.kind === "user").map((u) => [u.text, u.source]), [["hello", "composer"]]);
  } finally {
    await h.stop();
  }
});
