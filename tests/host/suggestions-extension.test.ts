// The pi-chat-suggestions extension, as it runs in a chat host's own Pi.
// After a run that ends with a reply, it asks a model for the next prompt, and sends it to the chat as a status.
// It runs here with a stand-in for Pi's ExtensionAPI, whose model registry answers as the test says.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { loadExtension, type ExtensionEnv } from "./harness.ts";

const EXT = "pi-chat-suggestions.ts";
const KEY = "pi-chat-suggestion";
const MODEL = "openai/gpt-6.1-terra";
/** What the stand-in's model says about the call it answered. */
const CALL = { provider: "openai", model: "gpt-6.1-terra", usage: { input: 120, output: 6, cost: { total: 0.0001 } } };

type Entry = { id: string; type: string; message?: { role: string; content: unknown; stopReason?: string; toolName?: string } };
type Request = { model: unknown; context: { systemPrompt?: string; messages: { content: { text: string }[] }[] }; signal: AbortSignal; answer(text: string, stopReason?: string): void };

/** Loads the extension as in a chat host's own Pi, with a session whose entries the test adds. */
async function load(t: TestContext, env: ExtensionEnv = { HERDR_CHAT_HOST: "1", PI_CHAT_SUGGESTIONS: MODEL }, models = [MODEL]) {
  const { handlers, usage } = await loadExtension(t, EXT, env);
  const branch: Entry[] = [];
  const statuses: [string, string | undefined][] = [];
  const notices: string[] = [];
  const requests: Request[] = [];
  let n = 0;
  const ctx = {
    ui: { setStatus: (key: string, text?: string) => statuses.push([key, text]), notify: (text: string) => notices.push(text) },
    sessionManager: { getBranch: () => branch, getLeafId: () => branch.at(-1)?.id ?? null },
    modelRegistry: {
      find: (provider: string, id: string) => (models.includes(`${provider}/${id}`) ? { provider, id } : undefined),
      complete: (model: unknown, context: Request["context"], { signal }: { signal: AbortSignal }) => new Promise((resolve, reject) => {
        signal.addEventListener("abort", () => reject(new Error("aborted")));
        requests.push({ model, context, signal, answer: (text, stopReason = "stop") => resolve({ content: [{ type: "text", text }], stopReason, ...CALL }) });
      }),
    },
  };
  const add = (role: string, content: unknown, stopReason?: string, toolName?: string) => branch.push({ id: `e${++n}`, type: "message", message: { role, content, stopReason, toolName } });
  return {
    handlers, statuses, notices, requests, usage,
    /** A run: the person's message, then the entries that the run adds, then the run settles. */
    async run(user: string | null, replies: [role: string, content: unknown, stopReason?: string, toolName?: string][], aborted = false) {
      await handlers.agent_start?.({}, ctx);
      if (user !== null) add("user", [{ type: "text", text: user }]);
      for (const r of replies) add(...r);
      await handlers.agent_settled?.({ aborted }, ctx);
    },
    start: () => handlers.agent_start?.({}, ctx),
    shutdown: () => handlers.session_shutdown?.({}, ctx),
  };
}

const text = (s: string) => [{ type: "text", text: s }];
const settle = () => new Promise((resolve) => setImmediate(resolve));

test("suggestions: after a run with a reply, the model gets the message and the reply, and its answer goes to the chat", async (t) => {
  const x = await load(t);
  await x.run("Fix the bug", [["assistant", text("Fixed it. Shall I run the tests?")]]);
  // The handler doesn't wait for the model, because Pi waits for the handler before it tells the chat that the run has ended.
  assert.equal(x.requests.length, 1);
  assert.deepEqual(x.requests[0]!.model, { provider: "openai", id: "gpt-6.1-terra" });
  const prompt = x.requests[0]!.context.messages[0]!.content[0]!.text;
  assert.match(prompt, /Fix the bug/);
  assert.match(prompt, /Shall I run the tests\?/);
  x.requests[0]!.answer("\"yes, run the tests\"\nmore");
  await settle();
  assert.deepEqual(x.statuses, [[KEY, "yes, run the tests"]]);
  assert.deepEqual(x.usage, [{ kind: "suggestion", ...CALL }], "the session's cost counts the call");
});

test("suggestions: the reply's text counts, after its tool calls", async (t) => {
  const x = await load(t);
  await x.run("Look at it", [
    ["assistant", [{ type: "toolCall", name: "bash" }], "toolUse"],
    ["toolResult", text("output")],
    ["assistant", text("Done. Commit it?")],
  ]);
  assert.match(x.requests[0]!.context.messages[0]!.content[0]!.text, /<message>\nLook at it\n<\/message>[^]*Done\. Commit it\?/);
  x.requests[0]!.answer("commit it");
});

test("suggestions: NONE, an empty answer or a failed call shows nothing", async (t) => {
  const x = await load(t);
  for (const [answer, stopReason] of [["NONE", "stop"], ["", "stop"], ["", "error"]] as const) {
    await x.run("Thanks", [["assistant", text("You're welcome.")]]);
    x.requests.at(-1)!.answer(answer, stopReason);
    await settle();
  }
  assert.deepEqual(x.statuses, []);
  assert.equal(x.requests.length, 3);
  assert.equal(x.usage.length, 3, "the session's cost counts each call, also one that suggests nothing");
});

test("suggestions: no call for an aborted run, a failed reply, or a run without a reply of its own", async (t) => {
  const x = await load(t);
  await x.run("Fix it", [["assistant", text("Working on it")]], true);
  await x.run("Fix it", [["assistant", text("Sorry"), "error"]]);
  await x.run("Fix it", [["assistant", [{ type: "toolCall", name: "bash" }], "toolUse"]]);
  // A run that an extension starts without a message, and that adds nothing.
  await x.run(null, []);
  // A run that an extension starts without a message from the person: its reply doesn't answer the person's last message.
  await x.run("Fix it", [["assistant", text("Fixed. Anything else?")]]);
  x.requests[0]!.answer("no");
  await x.run(null, [["assistant", text("The nightly build failed. Shall I look?")]]);
  assert.equal(x.requests.length, 1);
});

test("suggestions: no call for a run that ends with a closing question, whose answers the chat shows", async (t) => {
  const x = await load(t);
  await x.run("Look at it", [
    ["assistant", [{ type: "toolCall", name: "ask_closing_question" }], "toolUse"],
    ["toolResult", text("ok"), undefined, "ask_closing_question"],
    ["assistant", text("Found a bug.")],
  ]);
  assert.equal(x.requests.length, 0);
  await x.run("File it", [["assistant", text("Filed. Fix it?")]]);
  assert.equal(x.requests.length, 1, "the next run gets a suggestion");
  x.requests[0]!.answer("fix it");
});

test("suggestions: a run that starts cancels the request, and its answer doesn't show", async (t) => {
  const x = await load(t);
  await x.run("Fix it", [["assistant", text("Done. Test it?")]]);
  const first = x.requests[0]!;
  await x.start();
  assert.equal(first.signal.aborted, true);
  first.answer("yes");
  await settle();
  assert.deepEqual(x.statuses, []);
  assert.deepEqual(x.usage, []);
});

test("suggestions: a session that ends cancels the request", async (t) => {
  const x = await load(t);
  await x.run("Fix it", [["assistant", text("Done. Test it?")]]);
  await x.shutdown();
  assert.equal(x.requests[0]!.signal.aborted, true);
});

test("suggestions: a model that pi doesn't have gets one warning, and no call", async (t) => {
  const x = await load(t, { HERDR_CHAT_HOST: "1", PI_CHAT_SUGGESTIONS: "openai/nope" });
  await x.run("Fix it", [["assistant", text("Done. Test it?")]]);
  await x.run("Fix it", [["assistant", text("Done. Test it?")]]);
  assert.equal(x.requests.length, 0);
  assert.equal(x.notices.length, 1);
  assert.match(x.notices[0]!, /openai\/nope/);
});

test("suggestions: without the setting, or outside a chat, the extension does nothing", async (t) => {
  for (const env of [{ HERDR_CHAT_HOST: "1" }, { PI_CHAT_SUGGESTIONS: MODEL }]) {
    const x = await load(t, env);
    assert.deepEqual(Object.keys(x.handlers), []);
  }
});
