// The host with the real pi, so that a change to pi's RPC messages fails a test before it breaks a chat.
// The other tests can't show that, because their fake pi stays the same.
// The tests start pi as real-pi.ts describes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { FIXTURES, Host, idle, ROOT } from "./harness.ts";
import { agentDir, extension, PI, PI_ARGS, piEnv, piMissing, start } from "./real-pi.ts";
import { PiProcess, type PiRecord } from "../../host/providers/pi/rpc.ts";
import { piSkillBlock } from "../../host/providers/pi/skill.ts";

// A machine where pi doesn't run skips these tests. In CI, they fail then.
const real = { skip: piMissing(), timeout: 120_000 };
/** The folder that the install registers with `pi install`. */
const ASK_USER = join(ROOT, "extension", "ask-user");
const THINKING = { piArgs: [...PI_ARGS, "--thinking", "low"] };

/** What `promise` gives, or an error after 30 s. */
const limited = <T>(promise: Promise<T>, what: string): Promise<T> =>
  Promise.race([promise, delay(30_000, null, { ref: false }).then(() => Promise.reject(new Error(`timed out waiting for ${what}`)))]);

/** A line of a message that tells the scripted model what to do. */
const step = (name: string, args: object) => `${name} ${JSON.stringify(args)}`;

/** Sends a message and waits for the end of its run. */
async function ask(h: Host, text: string, images: string[] = []): Promise<void> {
  await h.client.waitFor(idle, 20_000, "the end of the run before");
  await h.client.req("send", { text, images });
  await h.client.waitFor(idle, 20_000, `the answer to ${text}`);
}

/** The user messages that pi sent to the model: the scripted model's answer is this list. */
const sentToModel = (h: Host): string[] => JSON.parse(h.items("assistant").at(-1).text);

/** The host adds this notice if the machine is busy, so the tests leave it out. */
const isSlowStart = (i: any) => i.kind === "notice" && i.text === "Pi is taking a long time to start.";
const notices = (h: Host): any[] => h.items("notice").filter((i) => !isSlowStart(i));
const shown = (items: any[]) => items.filter((i) => !isSlowStart(i)).map((i) => [i.kind, i.text]);

test("real pi: a new chat shows pi's version, model and commands, and an answer its thinking, model and usage", real, async () => {
  const h = await start("start", {}, THINKING);
  try {
    const c = h.client;
    await ask(h, "hello");
    await c.waitFor((x) => x.state.agentVersion && x.state.usage?.contextTokens, 10_000, "the version and the usage");
    assert.match(c.state.agentVersion, /^\d+\.\d+\.\d+/);
    assert.deepEqual(c.state.model, { provider: "fake", id: "scripted", name: "Scripted", reasoning: true, contextWindow: 100_000, input: ["text", "image"] });
    assert.equal(c.state.thinking, "low");
    assert.deepEqual(c.state.commands.find((x: any) => x.name === "crash"), { name: "crash", description: "Throws an error", source: "extension", handler: "host" });
    assert.deepEqual(c.state.usage, { contextTokens: 12_045, contextWindow: 100_000, percent: 12.045, cost: 0.002 });

    assert.deepEqual(shown(c.items), [["user", "hello"], ["thinking", "Thinking at low."], ["assistant", '["hello"]']]);
    const [answer] = h.items("assistant");
    assert.equal(answer.stopReason, "stop");
    assert.equal(answer.model, "fake/scripted");
    assert.deepEqual(answer.usage, { input: 12_000, output: 34, cacheRead: 5, cacheWrite: 6, cost: 0.002 });
    await h.waitStatus(/^done$/);
    const log = readFileSync(join(h.stateDir, "logs", `${h.chat}.log`), "utf8");
    assert.doesNotMatch(log, /settled by get_state probe/, "pi says itself that the run is over");
    h.artifact("real-start");
  } finally {
    await h.stop();
  }
});

test("real pi: a tool call becomes a card with its output, exit code and diff; a command's output shows while it runs", real, async () => {
  const h = await start("tools");
  try {
    const c = h.client;
    const tools = () => h.items("tool");
    await ask(h, step("write", { path: "notes.md", content: "one\ntwo\n" }));
    await ask(h, step("edit", { path: "notes.md", edits: [{ oldText: "two", newText: "three" }] }));
    await ask(h, [step("read", { path: "notes.md" }), step("bash", { command: "echo broken; exit 3" })].join("\n")); // two calls in one answer
    const command = "echo first; until [ -e go ]; do sleep 0.05; done; echo second";
    await c.req("send", { text: step("bash", { command }) });
    await c.waitFor(() => tools()[4]?.status === "running" && tools()[4].output === "first\n", 10_000, "the output so far");
    writeFileSync(join(h.cwd, "go"), "");
    await c.waitFor(idle, 10_000, "the command's end");

    assert.deepEqual(tools().map((t) => [t.title, t.status]), [
      ["Write notes.md", "done"], ["Edit notes.md", "done"], ["Read notes.md", "done"], ["$ echo broken; exit 3", "error"], [`$ ${command}`, "done"],
    ]);
    const [, edit, read, failed, slow] = tools();
    assert.match(edit.detail.diff, /^@@ -1,2 \+1,2 @@\n one\n-two\n\+three$/m, "pi's own diff: one made from the call has no line numbers");
    assert.equal(read.output, "one\nthree\n");
    assert.match(failed.output, /^broken\n/);
    assert.equal(failed.detail.exitCode, 3);
    assert.equal(slow.output, "first\nsecond\n");
    assert.equal(slow.detail.exitCode, 0);
    h.artifact("real-tools");
  } finally {
    await h.stop();
  }
});

test("real pi: thinking, an answer and a tool call show while the model writes them; a stop ends them, and a running command", real, async () => {
  const h = await start("stop", {}, THINKING);
  try {
    const c = h.client;
    const stop = async () => {
      await c.req("abort");
      await c.waitFor(idle, 10_000, "the end of the run");
    };
    // Each answer starts with "Thinking at low.", so what stalls is the second part of the message.
    const thinking = () => h.items("thinking").at(-1);
    await c.req("send", { text: step("stall", { thinking: "Let me see" }) });
    await c.waitFor(() => thinking()?.text === "Let me see", 10_000, "the thinking so far");
    assert.equal(thinking().streaming, true);
    await stop();
    assert.equal(thinking().streaming, false);

    const answer = () => h.items("assistant").at(-1);
    await c.req("send", { text: step("stall", { text: "Once upon a time" }) });
    await c.waitFor(() => answer()?.text === "Once upon a time", 10_000, "the text so far");
    assert.equal(answer().streaming, true);
    await stop();
    assert.deepEqual([answer().text, answer().streaming, answer().stopReason], ["Once upon a time", false, "aborted"]);

    await c.req("send", { text: step("stall", { tool: "write", args: '{"path":"story.md"' }) });
    // Only the start: the chat doesn't show the rest until the call is complete (ainvil/pi-chat#60).
    await c.waitFor(() => h.items("tool")[0]?.args.startsWith('{"path"'), 10_000, "the call so far");
    assert.deepEqual([h.items("tool")[0].name, h.items("tool")[0].status], ["write", "pending"]);
    await stop();
    assert.equal(h.items("tool")[0].status, "error");

    await c.req("send", { text: step("bash", { command: "echo started; sleep 60" }) });
    await c.waitFor(() => h.items("tool")[1]?.output === "started\n", 10_000, "the command's output");
    await stop();
    assert.equal(h.items("tool")[1].status, "error");
    assert.match(h.items("tool")[1].output, /^started\n/);

    await ask(h, "go on");
    assert.equal(sentToModel(h).at(-1), "go on");
    h.artifact("real-stop");
  } finally {
    await h.stop();
  }
});

test("real pi: messages sent during a run wait in the queue, can be taken back, and reach the model in order", real, async () => {
  const h = await start("queue");
  const busy = step("bash", { command: "until [ -e go ]; do sleep 0.05; done; rm go" });
  try {
    const c = h.client;
    const run = async (n: number) => {
      await c.req("send", { text: busy });
      await c.waitFor(() => h.items("tool")[n]?.status === "running", 10_000, "the command");
    };
    await run(0);
    for (const text of ["first", "second", "third"]) await c.req("send", { text, mode: "steer" });
    await c.req("send", { text: "last", mode: "followUp" });
    await c.waitFor((x) => x.state.queue.steering.length === 3, 10_000, "the queue");
    assert.deepEqual(c.state.queue.steering, ["first", "second", "third"]);
    const [first, , third] = c.state.queue.steeringIds;
    await c.req("queue_remove", { message: first });
    assert.deepEqual(await c.req("queue_edit", { message: third }), { text: "third", images: [] });
    await c.req("send", { text: "/say from an extension" });
    await c.waitFor((x) => x.state.queue.followUp.length === 2, 10_000, "the extension's message in the queue");
    assert.deepEqual([c.state.queue.steering, c.state.queue.followUp], [["second"], ["from an extension", "last"]]);

    writeFileSync(join(h.cwd, "go"), "");
    await c.waitFor((x) => idle(x) && h.items("user").length === 4, 20_000, "the answers");
    const messages = [busy, "second", "from an extension", "last"];
    assert.deepEqual(h.items("user").map((i) => i.text), messages);
    assert.deepEqual(sentToModel(h), messages);

    await run(1);
    await c.req("send", { text: "never mind", mode: "steer" });
    await c.req("send", { text: "/say from an extension" });
    await c.waitFor((x) => x.state.queue.followUp.length === 1, 10_000, "the extension's second message in the queue");
    assert.deepEqual(await c.req("abort"), { restored: ["never mind", "from an extension"] });
    await ask(h, "go on");
    assert.deepEqual(sentToModel(h), [...messages, busy, "go on"]);
    h.artifact("real-queue");
  } finally {
    await h.stop();
  }
});

/**
 * The conversation, without what differs once the chat starts again: ids, times and image files.
 * Notices, and who started a run, are gone then.
 */
const conversation = (items: any[]) =>
  items.filter((i) => i.kind !== "notice").map(({ id, ts, startedAt, autonomous, imagePaths, images, ...i }) => (i.kind === "thinking" ? { ...i, durationMs: null } : i));

test("real pi: a chat that starts again on its session shows the same conversation, and pi still has it", real, async () => {
  const live = await start("resume", {}, THINKING);
  const image = join(FIXTURES, "images", "progressive.jpg");
  let before: any[], file: string;
  try {
    const c = live.client;
    await ask(live, [step("read", { path: image }), step("write", { path: "notes.md", content: "one\n" })].join("\n"));
    await ask(live, [step("edit", { path: "notes.md", edits: [{ oldText: "one", newText: "two" }] }), step("bash", { command: "echo broken; exit 3" })].join("\n"));
    await c.req("send", { text: "/remind" });
    await c.waitFor((x) => idle(x) && live.items("assistant").length === 3, 15_000, "the answer to the extension's message");
    await ask(live, "what is this?", [image]);
    before = conversation(live.items());
    await c.req("set_name", { name: "Notes" });
    file = c.state.sessionFile;
  } finally {
    await live.stop();
  }
  const again = await start("resume-again", {}, { ...THINKING, dir: live.dir });
  try {
    const c = again.client;
    await c.waitFor((x) => idle(x) && again.items("assistant").length === 4, 30_000, "the history");
    assert.equal(c.state.sessionFile, file);
    assert.equal(c.state.sessionName, "Notes");
    assert.deepEqual(conversation(c.items).slice(0, before.length), before);
    assert.deepEqual(again.items("user").at(-1).imageSizes, [{ w: 48, h: 260 }]);
    await ask(again, "go on");
    assert.equal(sentToModel(again).length, 5);
    assert.deepEqual(sentToModel(again).slice(-2), ["what is this?\n[image/jpeg]", "go on"]);
    again.artifact("real-resume");
  } finally {
    await again.stop();
  }
});

test("real pi: the session list has the sessions of the folder, and the chat can go back to one", real, async () => {
  const h = await start("sessions");
  try {
    const c = h.client;
    await ask(h, "one");
    await c.req("set_name", { name: "Numbers" });
    const first = c.state.sessionFile;
    await c.req("new_session");
    assert.deepEqual(c.items, []);
    await ask(h, "hello");
    assert.deepEqual(sentToModel(h), ["hello"]);
    const second = c.state.sessionFile;
    const { sessions } = await c.req("sessions", { scope: "cwd", refresh: true });
    assert.deepEqual(sessions.map(({ path, name, firstMessage, messageCount, cwd }: any) => ({ path, name, firstMessage, messageCount, cwd })), [
      { path: second, name: null, firstMessage: "hello", messageCount: 2, cwd: h.cwd },
      { path: first, name: "Numbers", firstMessage: "one", messageCount: 2, cwd: h.cwd },
    ]);
    await c.req("switch_session", { path: first });
    assert.equal(c.state.sessionFile, first);
    assert.equal(c.state.sessionName, "Numbers");
    assert.deepEqual(shown(c.items), [["user", "one"], ["assistant", '["one"]']]);
    await ask(h, "two");
    assert.deepEqual(sentToModel(h), ["one", "two"]);
    h.artifact("real-sessions");
  } finally {
    await h.stop();
  }
});

test("real pi: a fork goes on from before a message, in a session of its own", real, async () => {
  const h = await start("fork");
  try {
    const c = h.client;
    for (const text of ["one", "two", "three"]) await ask(h, text);
    const original = c.state.sessionFile;
    const { points } = await c.req("fork_points");
    assert.deepEqual(points.map((p: any) => p.text), ["three", "two", "one"]);
    assert.deepEqual(await c.req("fork", { point: points[1].id }), { text: "two" });
    assert.notEqual(c.state.sessionFile, original);
    assert.deepEqual(h.items("user").map((i) => i.text), ["one"]);
    await ask(h, "another two");
    assert.deepEqual(sentToModel(h), ["one", "another two"]);
    h.artifact("real-fork");
  } finally {
    await h.stop();
  }
});

test("real pi: the chat lists pi's models, and sets the model and the thinking level", real, async () => {
  const h = await start("models", { "settings.json": JSON.stringify({ enabledModels: ["fake/plain"] }) });
  try {
    const c = h.client;
    const { models } = await c.req("models");
    assert.deepEqual(models.filter((m: any) => m.provider === "fake"), [
      { provider: "fake", id: "scripted", name: "Scripted", reasoning: true, enabled: false },
      { provider: "fake", id: "plain", name: "Plain", reasoning: false, enabled: true },
    ]);
    await c.req("set_thinking", { level: "high" });
    await ask(h, "hello");
    assert.deepEqual(shown(h.items("thinking")), [["thinking", "Thinking at high."]]);
    await c.req("set_model", { provider: "fake", modelId: "plain" });
    assert.equal(c.state.model.id, "plain");
    assert.equal(c.state.thinking, "off", "pi turns thinking off for a model that can't think");
    await ask(h, "hello");
    assert.equal(h.items("assistant")[1].model, "fake/plain");
    h.artifact("real-models");
  } finally {
    await h.stop();
  }
});

test("real pi: a compaction, the user's or pi's own, shows while it runs, replaces the older messages with a summary for the model, and leaves them in the chat that starts again", real, async () => {
  const h = await start("compact", { "settings.json": JSON.stringify({ compaction: { keepRecentTokens: 1 } }) });
  let live: any[], summaries: string[];
  const turns = (x: Host) => shown(x.items().filter((i) => i.kind !== "notice"));
  const summariesOf = (x: Host) => notices(x).flatMap((n) => n.summary ?? []);
  try {
    const c = h.client;
    for (const text of ["one", "two"]) await ask(h, text);
    // The test's extension asks before each compaction, so the compaction waits here for the answer.
    const compaction = async (text: string, notice: string, confirmed: boolean) => {
      await c.req("send", { text });
      await c.waitFor((x) => x.state.dialog, 10_000, "the extension's question");
      const { id, message } = c.state.dialog;
      assert.deepEqual([c.state.phase, notices(h).at(-1).text], ["compacting", notice]);
      await c.req("dialog_answer", { dialog: id, confirmed });
      await c.waitFor(idle, 20_000, "the end of the compaction");
      return message;
    };
    const compact = "/compact keep the numbers";
    assert.equal(await compaction(compact, "Compacting the conversation…", false), "keep the numbers");
    await delay(500); // pi's error answer for the cancelled compaction comes after compaction_end
    assert.deepEqual(notices(h).map((n: any) => n.text), ["Compaction cancelled."]);
    assert.deepEqual(summariesOf(h), []);
    assert.deepEqual(c.toasts.filter((t: any) => /Compaction/.test(t.text)), []);
    await ask(h, "three");
    assert.deepEqual(sentToModel(h), ["one", "two", "three"]);
    await compaction(compact, "Compacting the conversation…", true);
    assert.match(notices(h).at(-1).text, /^Compacted the conversation: 12k → [1-9]\d*k tokens\.$/);
    await ask(h, "go on");
    const [summary, ...rest] = sentToModel(h);
    assert.match(summary!, /keep the numbers/);
    assert.ok(!rest.includes("one") && rest.at(-1) === "go on", JSON.stringify(rest));

    // If the model says that the conversation is too long, pi compacts it and asks the model again.
    const tooLong = step("fail", { error: "prompt is too long: 213462 tokens > 200000 maximum", times: 1 });
    await compaction(tooLong, "Context overflow: compacting the conversation…", true);
    assert.match(notices(h).at(-1).text, /^Compacted the conversation: /);
    assert.equal(h.items("assistant").at(-1).stopReason, "stop");
    live = turns(h);
    summaries = summariesOf(h);
    assert.equal(summaries.length, 2, "each compaction's notice has its summary");
  } finally {
    await h.stop();
  }
  const again = await start("compact-again", {}, { dir: h.dir });
  try {
    const c = again.client;
    await c.waitFor((x) => idle(x) && again.items("assistant").length, 30_000, "the history");
    assert.deepEqual(turns(again), live, "the turns from before the compactions are still there");
    assert.deepEqual(summariesOf(again), summaries);
    const at = (text: string) => c.items.findIndex((i) => i.kind === "user" && i.text === text);
    const compactions = c.items.flatMap((i, n) => (/^Compacted the conversation \([1-9]\d*k tokens before\)\.$/.test(i.text) ? [n] : []));
    assert.equal(compactions.length, 2);
    assert.equal(compactions[0], at("go on") - 1, "each compaction shows where it happened");
    assert.ok(compactions[1]! > at("go on") + 1);

    await c.req("send", { text: "/back go on" });
    await ask(again, "another way");
    assert.ok(!sentToModel(again).includes("go on"));
    // Pi loads the session anew, and only the current branch shows.
    await c.req("switch_session", { path: c.state.sessionFile });
    await c.waitFor(idle, 20_000, "the session");
    assert.deepEqual(again.items("user").map((i) => i.text), ["one", "two", "three", "another way"]);
    again.artifact("real-compact");
  } finally {
    await again.stop();
  }
});

test("real pi: open_chat needs a view and sends the skill once through the new host", real, async (t) => {
  const h = await start("open-chat", {
    "skills/haiku/SKILL.md": "---\nname: haiku\ndescription: Writes a haiku\n---\n\nWrite a haiku.\n",
    "skills/rhyme/SKILL.md": "---\nname: rhyme\ndescription: Rhymes\n---\n\nUse rhymes.\n",
  });
  t.after(() => h.stop());
  const cwd = join(h.dir, "home");
  const call = step("open_chat", { folder: cwd, message: "/skill:haiku /skill:rhyme about lakes" });
  await ask(h, call);
  assert.equal(h.items("tool")[0].status, "error");
  assert.match(h.items("tool")[0].output, /no chat view is connected/i);

  const a = await h.connect("mod", { openChat: true });
  const b = await h.connect("mod", { openChat: true });
  const result = ask(h, call);
  const requests = () => [...a.records, ...b.records].filter((r) => r.t === "open_chat");
  await a.waitFor(() => requests().length, 10_000, "the new tab");
  const [tab] = requests();
  assert.equal(tab.cwd, cwd);
  assert.notEqual(tab.chat, h.chat);
  const child = await start("child", {}, { dir: h.dir, chat: tab.chat, cwd });
  t.after(() => child.stop());
  await result;
  assert.equal(h.items("tool")[1].status, "done", h.items("tool")[1].output);
  await child.client.waitFor((c) => idle(c) && child.items("assistant").length, 20_000);
  assert.equal(requests().length, 1);
  assert.equal(child.items("user").length, 1);
  assert.match(sentToModel(child)[0]!, /Write a haiku\.[\s\S]*Use rhymes\.[\s\S]*about lakes/);
});

test("real pi: propose_chat puts up a card at once, with the whole first message, and checks the folder and the message", real, async (t) => {
  const h = await start("propose-chat");
  t.after(() => h.stop());
  const message = `/skill:fix 167 ${"x".repeat(5_000)}`;
  const args = { title: "Fix 167", reason: "It is filed.", folder: h.cwd, message };
  await ask(h, [step("propose_chat", args), step("propose_chat", { ...args, folder: "here" }), step("propose_chat", { ...args, message: " " })].join("\n"));
  const [made, folder, empty] = h.items("tool");
  const { id, ...detail } = made.detail;
  assert.match(id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(detail, { type: "proposal", state: "open", ...args });
  assert.deepEqual([made.status, folder.status, empty.status], ["done", "error", "error"]);
  assert.match(folder.output, /absolute folder path/);
  assert.match(empty.output, /needs a first message/);
});

test("real pi: skills reach the model with their text, also two in one message, and the chat shows their names", real, async () => {
  const names = ["haiku", "limerick"];
  const h = await start("skills", Object.fromEntries(names.map((name) => [`skills/${name}/SKILL.md`, `---\nname: ${name}\ndescription: Writes a ${name}\n---\n\nWrite a ${name}.\n`])));
  const path = (name: string) => join(agentDir(h.dir), "skills", name, "SKILL.md");
  try {
    const c = h.client;
    const commands = () => c.state.commands.filter((k: any) => names.includes(k.name.replace("skill:", "")));
    await c.waitFor(() => commands().length === 2, 30_000, "the skills");
    assert.deepEqual(commands().map((k: any) => [k.name, k.source, k.description]), [["skill:haiku", "skill", "Writes a haiku"], ["skill:limerick", "skill", "Writes a limerick"]]);
    await ask(h, "/skill:haiku /skill:limerick about lakes");
    const [message] = h.items("user");
    assert.equal(message.text, "about lakes");
    assert.deepEqual(message.skills, names.map((name) => ({ name, command: `skill:${name}`, path: path(name), body: `Write a ${name}.` })));
    // Pi writes the first skill's text into the message, and the host writes the second's in the same form.
    assert.deepEqual(sentToModel(h), [[...names.map((name) => piSkillBlock(name, path(name))), "about lakes"].join("\n\n")]);
    h.artifact("real-skills");
  } finally {
    await h.stop();
  }
});

test("real pi: an image reaches the model, and the card shows an image that the model reads", real, async () => {
  const h = await start("images");
  const image = join(FIXTURES, "images", "progressive.jpg");
  try {
    await ask(h, "what is this?", [image]);
    assert.deepEqual(sentToModel(h), ["what is this?\n[image/jpeg]"]);
    assert.deepEqual(h.items("user")[0].imageSizes, [{ w: 48, h: 260 }]);
    await ask(h, step("read", { path: image }));
    const [read] = h.items("tool");
    assert.deepEqual(read.imageSizes, [{ w: 48, h: 260 }]);
    assert.ok(existsSync(read.images[0]), "the image is saved for the chat");
    h.artifact("real-images");
  } finally {
    await h.stop();
  }
});

test("real pi: the host loads the extension that suggests the next prompt", real, async () => {
  const h = await start("suggestion", {}, { env: { PI_CHAT_SUGGESTIONS: "fake/scripted" } });
  try {
    await h.client.req("send", { text: "hi" });
    // The scripted model answers with the messages that it got, so its suggestion holds the message and the reply.
    await h.client.waitFor((x) => /<message>.*hi.*<reply>/.test(x.state.suggestion ?? ""), 10_000, "the suggestion");
  } finally {
    await h.stop();
  }
});

test("real pi: ask_user is gone once `pi config` has turned it off", real, async () => {
  // This is what `pi config` writes.
  const packages = [{ source: ASK_USER, extensions: ["-pi-chat-ask-user.ts"] }];
  const h = await start("ask-user-off", { "settings.json": JSON.stringify({ packages }) });
  try {
    await ask(h, step("ask_user", { question: "Which branch?", options: [{ label: "main" }, { label: "stable" }] }));
    assert.match(h.items("tool").at(-1).output, /ask_user not found/);
  } finally {
    await h.stop();
  }
});

test("real pi: ask_user returns the label, a typed answer or no answer, and the model continues", real, async () => {
  const h = await start("ask-user", { "settings.json": JSON.stringify({ packages: [ASK_USER] }) }, { piArgs: PI_ARGS });
  let sessionFile: string, before: unknown[];
  try {
    const c = h.client;
    const question = "Which branch should I build?";
    const options = [{ label: "main", description: "Latest changes" }, { label: "stable" }];
    const text = step("ask_user", { question, options });
    for (const [option, value, expected] of [
      ["0", undefined, "main"], ["2", "release", "release"], [undefined, undefined, null], ["2", undefined, null],
    ] as const) {
      await c.req("send", { text });
      await c.waitFor((x) => x.state.dialog?.method === "select", 10_000, "the choices");
      assert.equal(c.state.dialog.title, `Choose an option\n${question}`);
      assert.deepEqual(c.state.dialog.options.map((o: any) => o.text), ["main — Latest changes", "stable", "Other…"]);
      await c.req("dialog_answer", { dialog: c.state.dialog.id, ...(option ? { option } : { cancelled: true }) });
      if (option === "2") {
        await c.waitFor((x) => x.state.dialog?.method === "input", 10_000, "a free answer");
        await c.req("dialog_answer", { dialog: c.state.dialog.id, ...(value ? { value } : { cancelled: true }) });
      }
      await c.waitFor(idle, 10_000, "the rest of the run");
      const tool = h.items("tool").at(-1);
      if (expected === null) assert.match(tool.output, /No answer/);
      else assert.equal(tool.output, expected);
      assert.equal(tool.status, "done");
      assert.deepEqual(tool.detail, { type: "question", question, answer: expected });
      assert.equal(h.items("assistant").at(-1).text, "Done.");
    }
    const next = step("ask_user", { question: "Which branch should I test?", options });
    await c.req("send", { text: `${text}\n${next}` });
    await c.waitFor((x) => x.state.dialog?.method === "select", 10_000, "the first question");
    await c.req("dialog_answer", { dialog: c.state.dialog.id, option: "2" });
    await c.waitFor((x) => x.state.dialog?.method === "input", 10_000, "the first question's input before the second question");
    await c.req("dialog_answer", { dialog: c.state.dialog.id, value: "dev" });
    await c.waitFor((x) => x.state.dialog?.title.includes("should I test?"), 10_000, "the second question");
    await c.req("dialog_answer", { dialog: c.state.dialog.id, option: "1" });
    await c.waitFor(idle, 10_000, "both answers");
    assert.deepEqual(h.items("tool").slice(-2).map((t) => t.output), ["dev", "stable"]);

    for (const [label, error] of [
      ["main", /distinct/], ["Other…", /Other…/], [" ", /blank/], ["\x1b[1mOther…\x1b[0m", /control characters/],
      ["main — Latest changes", /same text/],
    ] as const) {
      await ask(h, step("ask_user", { question, options: [options[0], { label }] }));
      assert.match(h.items("tool").at(-1).output, error);
      assert.equal(h.items("tool").at(-1).status, "error");
    }

    await c.req("send", { text });
    await c.waitFor((x) => x.state.dialog?.method === "select", 10_000, "a question to stop at");
    await c.req("abort");
    await c.waitFor(idle, 10_000, "the end of the stopped run");
    assert.equal(h.items("tool").at(-1).status, "error", "a stopped run is not a skipped question");
    sessionFile = c.state.sessionFile;
    before = h.items("tool").map((t) => [t.status, t.detail]);
  } finally {
    await h.stop();
  }
  const again = await start("ask-user-again", {}, { dir: h.dir, session: sessionFile });
  try {
    assert.deepEqual(again.items("tool").map((t) => [t.status, t.detail]), before, "a chat that reopens the session shows the same");
  } finally {
    await again.stop();
  }
});

test("real pi: ask_closing_question doesn't stop the run, and a chat that reopens the session still has the question", real, async () => {
  const h = await start("closing-question");
  const asked = { question: "Should I file this issue?", answers: ["File it", "Not now"] };
  let sessionFile: string;
  try {
    const c = h.client;
    for (const [answers, error, closesChat] of [[["Yes", " Yes "], /distinct/], [["Yes", " "], /blank/], [["Yes"], /at least two answers/], [["Yes", "No"], /closesChat/, "Close"]] as const) {
      await ask(h, step("ask_closing_question", { ...asked, answers, closesChat }));
      assert.match(h.items("tool").at(-1).output, error);
      assert.equal(c.state.closingQuestion, null);
    }
    await ask(h, step("ask_closing_question", { question: "Should I file\n this issue?", answers: asked.answers }));
    assert.equal(h.items("assistant").at(-1).text, "Done.");
    assert.equal(c.state.dialog, null);
    assert.deepEqual(c.state.closingQuestion, asked);
    sessionFile = c.state.sessionFile;
  } finally {
    await h.stop();
  }
  const again = await start("closing-question-again", {}, { dir: h.dir, session: sessionFile });
  try {
    assert.deepEqual(again.client.state.closingQuestion, asked);
    await ask(again, "File it");
    assert.equal(again.client.state.closingQuestion, null);
    assert.equal(sentToModel(again).at(-1), "File it");
    await ask(again, step("ask_closing_question", { question: "Close the chat?", answers: ["Close the chat"], closesChat: " Close the\n chat" }));
  } finally {
    await again.stop();
  }
  const closing = await start("closing-question-closes", {}, { dir: h.dir, session: sessionFile });
  try {
    assert.deepEqual(closing.client.state.closingQuestion, { question: "Close the chat?", answers: ["Close the chat"], closesChat: "Close the chat" });
  } finally {
    await closing.stop();
  }
});

test("real pi: an extension's dialogs open in the chat, and the extension gets the answers", real, async () => {
  const h = await start("dialogs");
  try {
    const c = h.client;
    const dialogs = { select: { option: "1" }, confirm: { confirmed: true }, input: { value: "2.0" }, editor: { value: "- new\n- fast" } };
    const seen: any[] = [];
    for (const cancel of [false, true]) {
      const sent = c.req("send", { text: "/ask" });
      for (const [method, answer] of Object.entries(dialogs)) {
        await c.waitFor((x) => x.state.dialog?.method === method, 10_000, `the ${method} dialog`);
        seen.push(c.state.dialog);
        await c.req("dialog_answer", { dialog: c.state.dialog.id, ...(cancel ? { cancelled: true } : answer) });
      }
      assert.deepEqual(await sent, { disposition: "handled" });
    }
    const left = seen[0].timeoutAt - Date.now();
    assert.ok(left > 0 && left <= 50_000, `${left} ms left`);
    assert.deepEqual(seen.slice(0, 4).map(({ id, timeoutAt, ...d }) => d), [
      { method: "select", title: "Which branch?", options: [{ id: "0", text: "main" }, { id: "1", text: "next" }] },
      { method: "confirm", title: "Deploy?", message: "This restarts the server." },
      { method: "input", title: "Which version?", placeholder: "1.2.3" },
      { method: "editor", title: "Release notes", prefill: "- fixed a bug" },
    ]);
    assert.deepEqual(notices(h).map((i) => [i.level, i.source, JSON.parse(i.text)]), [
      ["warning", "notify", { branch: "next", deploy: true, version: "2.0", notes: "- new\n- fast" }],
      ["warning", "notify", { deploy: false }],
    ]);
    h.artifact("real-dialogs");
  } finally {
    await h.stop();
  }
});

test("real pi: what an extension sets shows in the chat, and so does its error", real, async () => {
  const h = await start("extension");
  try {
    const c = h.client;
    await c.req("send", { text: "/decorate" });
    await c.waitFor((x) => x.state.editorText && x.state.thinking === "high", 10_000, "the composer's text and the thinking level");
    assert.equal(c.state.editorText, "/deploy now");
    assert.deepEqual(c.state.statuses, [{ key: "ci", spans: [{ text: "CI is green" }] }]);
    assert.deepEqual(c.state.widgets, [{ key: "todo", placement: "belowEditor", lines: [[{ text: "2 open" }], [{ text: "1 done" }]] }]);
    assert.equal(c.state.title, "Release 1.2.3");
    assert.equal(c.state.sessionName, "Release day");
    await c.req("send", { text: "/undecorate" });
    await c.waitFor((x) => !x.state.statuses.length && !x.state.widgets.length, 10_000, "neither status nor widget");

    await c.req("send", { text: "/crash" });
    await c.waitFor(() => notices(h).length, 10_000, "the error");
    const [error] = notices(h);
    assert.deepEqual([error.level, error.source, error.text], ["error", "extension_error", "Extension error in command:crash (command): no such server"]);
    h.artifact("real-extension");
  } finally {
    await h.stop();
  }
});

test("real pi: after /new, /resume and /fork, the chat shows only what the new session's extensions set", real, async () => {
  // The old session's extension sets the title as it ends, and the new one's sets the status as it starts. Pi answers the host after both.
  const h = await start("extension-sessions", { "extensions/branch.ts": `export default (pi) => {
    pi.on("session_start", (_event, { ui }) => ui.setStatus("branch", "main"));
    pi.on("session_shutdown", (_event, { ui }) => ui.setTitle("Bye"));
  };` });
  try {
    const c = h.client;
    await ask(h, "one");
    const first = c.state.sessionFile;
    const changes: [string, () => Promise<unknown>][] = [
      ["/new", () => c.req("new_session")],
      ["/resume", () => c.req("switch_session", { path: first })],
      ["/fork", async () => c.req("fork", { point: (await c.req("fork_points")).points[0].id })],
    ];
    for (const [how, change] of changes) {
      await c.req("send", { text: "/decorate" });
      await c.waitFor((x) => x.state.editorText, 10_000, `the composer's text before ${how}`);
      assert.deepEqual([c.state.statuses.length, c.state.widgets.length, c.state.title], [2, 1, "Release 1.2.3"], `before ${how}`);
      await change();
      const { statuses, widgets, title } = c.state;
      assert.deepEqual({ statuses, widgets, title }, { statuses: [{ key: "branch", spans: [{ text: "main" }] }], widgets: [], title: null }, `after ${how}`);
    }
    h.artifact("real-extension-sessions");
  } finally {
    await h.stop();
  }
});

test("real pi: an extension's command that starts a new session moves the chat there, and /reload keeps it there", real, async () => {
  // The /handoff command is the one in pi's docs (extensions.md, "Session replacement lifecycle and footguns"); /fresh only starts the session.
  const h = await start("extension-new-session", { "extensions/handoff.ts": `export default (pi) => {
    pi.registerCommand("fresh", { handler: async (_args, ctx) => { await ctx.newSession(); } });
    pi.registerCommand("handoff", { handler: async (_args, ctx) => {
      await ctx.newSession({ withSession: async (ctx) => { await ctx.sendUserMessage("Continue from the replacement session"); } });
    } });
  };` });
  try {
    const c = h.client;
    await ask(h, "first message");
    const first = c.state.sessionFile;
    await c.req("send", { text: "/fresh" });
    await c.waitFor((x) => idle(x) && x.state.sessionFile !== first && !x.items.length, 10_000, "/fresh: the new session");
    const second = c.state.sessionFile;
    await ask(h, "second message");
    await c.req("send", { text: "/reload" });
    await c.waitFor((x) => idle(x) && x.items.length === 2, 20_000, "reloaded");
    assert.equal(c.state.sessionFile, second);
    assert.deepEqual(shown(c.items), [["user", "second message"], ["assistant", '["second message"]']]);

    await c.req("send", { text: "/handoff" });
    await c.waitFor((x) => idle(x) && x.state.sessionFile !== second && x.items.length === 2, 20_000, "/handoff: the new session");
    const third = c.state.sessionFile;
    await c.req("send", { text: "/reload" });
    await c.waitFor((x) => idle(x) && x.items.length === 2, 20_000, "reloaded");
    assert.equal(c.state.sessionFile, third);
    assert.deepEqual(shown(c.items), [["user", "Continue from the replacement session"], ["assistant", '["Continue from the replacement session"]']]);
  } finally {
    await h.stop();
  }
});

test("real pi: an extension's command that starts a run in its new session without waiting for it: the chat shows the run until it ends", real, async () => {
  // As /handoff in pi's docs, but the command doesn't wait for the message it sends. The run lasts while `sleep 2` runs.
  const h = await start("extension-unawaited-run", { "extensions/later.ts": `export default (pi) => {
    pi.registerCommand("later", { handler: async (_args, ctx) => {
      await ctx.newSession({ withSession: async (ctx) => { void ctx.sendUserMessage('bash {"command":"sleep 2"}'); } });
    } });
  };` });
  try {
    const c = h.client;
    await ask(h, "first message");
    const first = c.state.sessionFile;
    await c.req("send", { text: "/later" });
    await c.waitFor((x) => x.state.sessionFile !== first, 10_000, "the new session");
    assert.equal(c.state.phase, "working");
    await c.waitFor((x) => idle(x) && x.items.some((i: any) => i.kind === "assistant" && i.text === "Done."), 20_000, "the run's end");
  } finally {
    await h.stop();
  }
});

test("real pi: after /new, /resume and /fork, the chat shows the notice and the error of an extension that starts", real, async () => {
  // As in pi's example claude-rules.ts, the extension shows a notice as a session starts. Then it fails.
  // The old session's extension shows a notice as it ends. The chat drops that notice after the change.
  const h = await start("extension-notices", { "extensions/rules.ts": `export default (pi) => {
    pi.on("session_start", (_event, { ui }) => {
      ui.notify("Found 3 rules", "info");
      ui.setEditorText("draft");
      throw new Error("no rules folder");
    });
    pi.on("session_shutdown", (_event, { ui }) => ui.notify("Saved the notes", "info"));
  };` });
  const expected = ["Found 3 rules", "Extension error in rules.ts (session_start): no rules folder"];
  const texts = () => notices(h).filter((n) => n.source !== "host").map((n) => n.text);
  try {
    const c = h.client;
    await c.waitFor(() => texts().length === 2, 10_000, "the notice and the error as the chat starts");
    assert.deepEqual(texts(), expected);
    await ask(h, "one");
    const first = c.state.sessionFile;
    const changes: [string, () => Promise<unknown>][] = [
      ["/new", () => c.req("new_session")],
      ["/resume", () => c.req("switch_session", { path: first })],
      ["/fork", async () => c.req("fork", { point: (await c.req("fork_points")).points[0].id })],
    ];
    for (const [how, change] of changes) {
      await c.req("ack_editor_text");
      await change();
      assert.deepEqual(texts().slice(-2), expected, `after ${how}`);
      assert.ok(!texts().includes("Saved the notes"), `${how}: the old session's notice goes with it`);
      assert.equal(c.state.editorText, "draft", `${how}: the composer text`);
    }
    h.artifact("real-extension-notices");
  } finally {
    await h.stop();
  }
});

test("real pi: after /new, the old session's open question goes, the new session's question stays, and the next message shows once", real, async () => {
  // The command waits for its answer. Each session's extension asks as it starts, without waiting.
  const h = await start("extension-ask-session", { "extensions/ask.ts": `export default (pi) => {
    pi.registerCommand("delete-branch", { description: "Asks before it deletes the branch", handler: async (_args, ctx) => { await ctx.ui.confirm("Delete the branch?", "It has no upstream."); } });
    pi.on("session_start", (_event, { ui }) => { void ui.confirm("Trust this folder?", "It is new."); });
  };` });
  try {
    const c = h.client;
    await c.waitFor((x) => x.state.dialog?.title === "Trust this folder?", 30_000, "the first session's question");
    await c.req("dialog_answer", { dialog: c.state.dialog.id, confirmed: true });
    await c.req("send", { text: "/delete-branch" });
    await c.waitFor((x) => x.state.dialog?.title === "Delete the branch?", 10_000, "the command's question");
    await c.req("new_session");
    assert.deepEqual([c.state.dialogsPending, c.state.dialog?.title], [1, "Trust this folder?"]);
    // Pi never echoes the command, so the echo of the next message must not confirm it.
    await ask(h, "hello");
    assert.deepEqual(h.items("user").map((u) => u.text), ["hello"]);
  } finally {
    await h.stop();
  }
});

test("real pi: a run that an extension starts shows who started it", real, async () => {
  const h = await start("extension-run");
  try {
    const c = h.client;
    for (const [n, text] of ["/remind", "/say hello"].entries()) {
      await c.req("send", { text });
      await c.waitFor((x) => idle(x) && h.items("assistant").length === n + 1, 15_000, `the answer after ${text}`);
    }
    assert.deepEqual(shown(c.items), [
      ["notice", "Started by reminder."], ["custom", "The build is red."], ["assistant", '["The build is red."]'],
      ["notice", "Started by an extension message."], ["user", "hello"], ["assistant", '["The build is red.","hello"]'],
    ]);
    assert.equal(h.items("user")[0].from, "an extension");
    h.artifact("real-extension-run");
  } finally {
    await h.stop();
  }
});

test("real pi: the chat says that pi tries again after an overload, and how that ends", real, async () => {
  const h = await start("retry", { "settings.json": JSON.stringify({ retry: { baseDelayMs: 2000, maxRetries: 1 } }) });
  try {
    const c = h.client;
    for (const [n, end] of ["Retry succeeded (attempt 1).", "Retry failed: 503 overloaded"].entries()) {
      await c.req("send", { text: step("fail", { error: "503 overloaded", times: n + 1 }) });
      await c.waitFor(() => notices(h)[n], 10_000, "the notice");
      assert.equal(notices(h)[n].text, "Retrying (attempt 1/1) in 2 s: 503 overloaded");
      await c.waitFor(idle, 15_000, "the end of the run");
      assert.equal(notices(h)[n].text, end);
    }
    const last = h.items("assistant").at(-1);
    assert.deepEqual([last.stopReason, last.error], ["error", "503 overloaded"]);
    await h.waitStatus(/^error\(503 overloaded\)$/);
    h.artifact("real-retry");
  } finally {
    await h.stop();
  }
});

test("real pi: a second chat can't open a session that a chat has open, until it takes over", real, async () => {
  const h = await start("lock");
  let other: Host | undefined;
  try {
    await ask(h, "hello");
    other = await start("lock-other", {}, { dir: h.dir, chat: "c-other", session: h.client.state.sessionFile });
    const c = other.client;
    assert.deepEqual([c.state.phase, c.state.conflict?.pid], ["conflict", h.proc.pid]);
    await c.req("take_over");
    assert.equal(await limited(h.exited, "the first host's exit"), 0);
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.kind === "user"), 30_000, "the history");
    await ask(other, "go on");
    assert.deepEqual(sentToModel(other), ["hello", "go on"]);
    other.artifact("real-lock");
  } finally {
    await other?.stop();
    await h.stop();
  }
});

test("real pi: the lock extension keeps a pi outside the chat away from the chat's session", real, async (t) => {
  const h = await start("lock-extension");
  const pis: PiProcess[] = [];
  t.after(() => Promise.all(pis.map((pi) => pi.stop()))); // also after a timeout: a pi that is left would keep the test run waiting
  /** Starts a pi as the user does outside a chat, with the lock extension. The promise `asked` gives its first dialog or notice. */
  const startPi = (...args: string[]) => {
    const env: NodeJS.ProcessEnv = { ...process.env, ...piEnv(h.dir) };
    for (const k of Object.keys(env)) if (k.startsWith("HERDR_")) delete env[k];
    const pi = new PiProcess({ command: PI, args: ["--mode", "rpc", ...PI_ARGS, ...extension("extension", "herdr-chat-lock.ts"), ...args], cwd: h.cwd, env });
    pis.push(pi);
    const asked = new Promise<PiRecord>((resolve) => (pi.onEvent = (r) => r.type === "extension_ui_request" && resolve(r)));
    return { pi, asked };
  };
  try {
    await ask(h, "hello");
    const sessionPath = h.client.state.sessionFile;

    const resuming = startPi();
    assert.deepEqual(await resuming.pi.request("switch_session", { sessionPath }), { cancelled: true });
    assert.match(String((await limited(resuming.asked, "the notice")).message), /open in a Herdr chat/);

    const opening = startPi("--session", sessionPath);
    const question = await limited(opening.asked, "the question");
    assert.equal(question.method, "confirm");
    assert.match(String(question.title), /^This session is .*open/);
    opening.pi.write({ type: "extension_ui_response", id: question.id, confirmed: true });
    // Pi 1.5.0 stays open here: its RPC mode ignores an extension that wants to quit while pi is idle.
    assert.equal((await limited(opening.pi.waitExit(), "pi's exit")).code, 0, "a yes quits pi");

    await h.stop();
    assert.deepEqual(await resuming.pi.request("switch_session", { sessionPath }), { cancelled: false }, "the chat is closed");
  } finally {
    await h.stop();
  }
});
