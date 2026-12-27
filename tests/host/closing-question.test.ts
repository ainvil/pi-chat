// The question that the agent ends its work with (extension/ask-closing-question.ts): when the host keeps it and when it goes.
// The fake pi reports the tool's calls here. The test in real-pi.test.ts runs the tool itself.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startHost, idle, text, type Host } from "./harness.ts";
import type { ClosingQuestion } from "../../host/providers/types.ts";

const FILE_IT: ClosingQuestion = { question: "Should I file this issue?", answers: ["File it", "Not now"] };
/** The agent calls the tool, and the tool returns at once. */
const asks = (asked = FILE_IT) => [
  { assistant: { tools: [{ name: "ask_closing_question", args: asked }] } },
  { tool: { output: "ok", details: asked } },
];
const CLOSE: ClosingQuestion = { question: "Close the chat?", answers: ["Close the chat"], closesChat: "Close the chat" };
const says = (words: string) => ({ assistant: { text: words } });
const scenario = {
  prompts: [
    { match: "^work$", once: false, steps: [...asks(), says("Done.")] },
    { match: "^finish$", steps: [...asks(CLOSE), says("Done.")] },
    { match: "^slow$", steps: [...asks(), { wait: 1500 }, says("Done.")] },
    { match: "^fails$", steps: [...asks(), { assistant: { text: "Do", stopReason: "error", errorMessage: "overloaded" } }] },
    { match: "^refused$", steps: [{ assistant: { tools: [{ name: "ask_closing_question", args: FILE_IT }] } }, { tool: { output: "no", details: FILE_IT, isError: true } }, says("Done.")] },
  ],
  default: [says("Filed.")],
  extensionCommands: { wake: [{ run: [{ wait: 300 }, says("A build failed.")] }], hello: [] },
};

async function chat(name: string, run: (h: Host) => Promise<void>, more: object = {}, opts: object = {}): Promise<void> {
  const h = await startHost({ name: `closing-${name}`, scenario: { ...scenario, ...more }, ...opts });
  try {
    await h.client.waitFor(idle, 10_000);
    await run(h);
  } finally {
    await h.stop();
  }
}
const send = async (h: Host, message: string, more: object = {}) => {
  await h.client.req("send", { text: message, ...more });
  await h.client.waitFor(idle, 10_000, `the end of the run for ${message}`);
};
const question = (h: Host) => h.client.state.closingQuestion;

test("closing question: it stays after its run, and a click or a typed message takes it away", async () => {
  await chat("answered", async (h) => {
    for (const answer of ["File it", "wait, explain it first"]) {
      await send(h, "work");
      assert.deepEqual(question(h), FILE_IT);
      await send(h, answer);
      assert.equal(question(h), null);
      assert.equal(h.items("user").at(-1).text, answer);
    }
  });
});

test("closing question: a message that the run took in while it worked takes it away", async () => {
  await chat("steered", async (h) => {
    await h.client.req("send", { text: "slow" });
    await h.client.waitFor(() => h.items("tool").at(-1)?.status === "done", 5000, "the tool's call");
    await send(h, "file it", { mode: "steer" });
    assert.ok(h.items("user").some((i) => i.text === "file it"));
    assert.equal(question(h), null);
  });
});

test("closing question: a stopped or failed run, and a call that failed, leave none", async () => {
  await chat("stopped", async (h) => {
    await h.client.req("send", { text: "slow" });
    await h.client.waitFor(() => h.items("tool").at(-1)?.status === "done", 5000, "the tool's call");
    await h.client.req("abort");
    await h.client.waitFor(idle, 5000, "the stopped run");
    assert.equal(question(h), null);
    await send(h, "fails");
    assert.equal(question(h), null);
    await send(h, "refused");
    assert.equal(question(h), null);
  });
});

test("closing question: a run that no message started takes it away, but a command without a run doesn't", async () => {
  await chat("autonomous", async (h) => {
    await send(h, "work");
    await send(h, "/hello");
    assert.deepEqual(question(h), FILE_IT);
    await h.client.req("send", { text: "/wake" });
    await h.client.waitFor(() => h.items("assistant").at(-1)?.text === "A build failed.", 5000, "the extension's run");
    assert.equal(question(h), null);
  });
});

test("closing question: another session doesn't show it, and /reload does", async () => {
  await chat("sessions", async (h) => {
    await send(h, "work");
    await h.client.req("send", { text: "/reload" });
    await h.client.waitFor((c) => idle(c) && h.items("assistant").length === 1, 10_000, "the reloaded conversation");
    assert.deepEqual(question(h), FILE_IT);
    await h.client.req("new_session");
    assert.equal(question(h), null);
  });
});

test("closing question: the answer that closes the chat stays marked, also after /reload", async () => {
  await chat("closes", async (h) => {
    await send(h, "finish");
    assert.deepEqual(question(h), CLOSE);
    await h.client.req("send", { text: "/reload" });
    await h.client.waitFor((c) => idle(c) && h.items("assistant").length === 1, 10_000, "the reloaded conversation");
    assert.deepEqual(question(h), CLOSE);
  });
});

// A chat that was closed reads the question from the session's messages.
const user = (t: string) => text("user", t);
const call = { role: "assistant", content: [{ type: "toolCall", id: "t1", name: "ask_closing_question", arguments: FILE_IT }], stopReason: "toolUse", timestamp: 1 };
const result = { role: "toolResult", toolCallId: "t1", toolName: "ask_closing_question", content: [{ type: "text", text: "ok" }], details: FILE_IT, isError: false, timestamp: 1 };
const reply = (t: string, stopReason = "stop") => ({ ...text("assistant", t), stopReason });
const wake = { role: "custom", customType: "build", content: "The build ended.", display: true, timestamp: 1 };
const asked = [user("work"), call, result];
for (const [name, history, open] of [
  ["not answered", [...asked, reply("Done.")], true],
  ["answered", [...asked, reply("Done."), user("File it"), reply("Filed.")], false],
  ["answered during the run", [...asked, user("File it"), reply("Filed.")], false],
  ["followed by a run that no message started", [...asked, reply("Done."), reply("A build failed.")], false],
  ["in a stopped run", [...asked, reply("Do", "aborted")], false],
  ["in a stopped run, before one that no message started", [...asked, reply("Do", "aborted"), wake, reply("A build failed.")], false],
  ["in a failed run, before one that no message started", [...asked, reply("", "error"), wake, reply("A build failed.")], false],
  ["in a run that went on after an error", [...asked, reply("", "error"), reply("Done.")], true],
  ["without a last message", asked, false],
] as const) test(`closing question: a reopened chat, with the question ${name}`, async () => {
  await chat("reopened", async (h) => {
    await h.client.waitFor((c) => c.items.length > 0, 5000, "the history");
    assert.deepEqual(question(h), open ? FILE_IT : null);
  }, { history, historyAlways: true });
});
