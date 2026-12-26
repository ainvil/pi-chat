import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { startHost, idle, Host, SCENARIOS, tempDir, text } from "./harness.ts";
import { lockPath } from "../../host/registry.ts";

/** What a user sees of an item, without ids, timestamps and live-only timing. */
function seen(items: any[]): any[] {
  return items
    .filter((i) => i.kind !== "notice")
    .map((i) => {
      const { id, ts, startedAt, durationMs, source, ...rest } = i;
      void id, ts, startedAt, source;
      if (i.kind === "tool") return { ...rest, ran: durationMs !== undefined };
      return rest;
    });
}

test("resume from history: a restarted host on the same session shows the same timeline as live", async () => {
  const live = await startHost({ name: "resume-live", scenario: "tools.json", speed: 5 });
  let liveItems: any[];
  let file: string;
  try {
    const c = live.client;
    await c.waitFor(idle, 10_000);
    await c.req("send", { text: "Look around the repo" });
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.kind === "assistant" && i.text.startsWith("Done.")), 15_000);
    await c.req("send", { text: "And a second prompt" });
    await c.waitFor((x) => idle(x) && x.items.filter((i) => i.kind === "user").length === 2 && x.items.at(-1).kind === "assistant" && !x.items.at(-1).streaming, 5000);
    liveItems = structuredClone(c.items);
    file = c.state.sessionFile;
    live.artifact("resume-live");
  } finally {
    await live.stop();
  }
  // A clean exit keeps the session in the registry, clears pid/port, releases the lock.
  const reg = live.registry!;
  assert.equal(reg.pid, null);
  assert.equal(reg.port, null);
  assert.equal(reg.sessionFile, file);
  assert.ok(!existsSync(lockPath(file)));

  // Same state dir and chat, no --session: the host reopens the registry's session.
  const again = await new Host({ name: "resume-again", scenario: "tools.json", speed: 5, dir: live.dir }).start();
  try {
    const c = again.client;
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.kind === "tool"), 10_000, "history loaded");
    assert.equal(c.state.sessionFile, file);
    assert.ok(existsSync(lockPath(file)), "lock retaken");
    assert.deepEqual(seen(c.items), seen(liveItems));
    // Thinking timing is live-only; everything else matches, including tool durations.
    assert.ok(c.items.filter((i) => i.kind === "tool").every((t) => typeof t.durationMs === "number"));
    again.artifact("resume-from-history", { liveItems: seen(liveItems) });
  } finally {
    await again.stop();
  }
});

/** A session file with these entries. Each follows the one before it, unless it names its own `parentId`. */
function sessionOf(entries: Record<string, unknown>[]): { dir: string; session: string } {
  const dir = realpathSync(tempDir("pich-entries-"));
  const session = join(dir, "sessions", "entries.jsonl");
  mkdirSync(dirname(session), { recursive: true });
  const timestamp = "2026-01-01T00:00:00.000Z";
  const lines = entries.map((e, i) => ({ id: `e${i}`, parentId: i ? (entries[i - 1]!.id ?? `e${i - 1}`) : null, timestamp, ...e }));
  writeFileSync(session, [{ type: "session", version: 3, id: "entries", timestamp, cwd: join(dir, "cwd") }, ...lines].map((e) => JSON.stringify(e)).join("\n") + "\n");
  return { dir, session };
}
const message = (role: string, t: string) => ({ type: "message", message: text(role, t) });

test("resume a session that holds more than prompts and answers: compactions, another branch, a command run in Pi, an extension's messages", async () => {
  const { dir, session } = sessionOf([
    { ...message("user", "fix the parser"), id: "first" },
    { ...message("assistant", "Fixed."), id: "fixed" },
    message("user", "try a regex"), // a branch that the person left
    { type: "compaction", summary: "In the other branch.", firstKeptEntryId: "first", tokensBefore: 99_000 },
    { type: "branch_summary", parentId: "fixed", summary: "Tried a regex.", fromId: "first" },
    { type: "model_change", provider: "anthropic", modelId: "claude-haiku-4-5" },
    { ...message("user", "now the lexer"), id: "kept" },
    { type: "compaction", summary: "The parser is fixed.\n\n<read-files>\nsrc/a.ts\nsrc/b.ts\n</read-files>\n\n<modified-files>\nsrc/c.ts\n</modified-files>", firstKeptEntryId: "kept", tokensBefore: 151_234 },
    { type: "message", message: { role: "bashExecution", command: "npm test", output: "2 failed", exitCode: 1, cancelled: false, truncated: false, timestamp: 1 } },
    { type: "custom_message", customType: "ci", content: "Build 12 is red", display: true },
    { type: "custom_message", customType: "ci", content: "for the model only", display: false },
    { type: "compaction", summary: "The lexer too.", firstKeptEntryId: "kept", tokensBefore: 120_000 },
    message("user", "go on"),
    { type: "session_info", name: "Parser" },
  ]);
  const h = await startHost({ name: "resume-other", dir, session, scenario: {} });
  try {
    const c = h.client;
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.kind === "user"), 10_000, "history loaded");
    const items = () => c.items.map((i) => [i.kind, i.kind === "tool" ? `${i.title}: ${i.status}: ${i.output}` : i.text]);
    const history = [
      ["user", "fix the parser"],
      ["assistant", "Fixed."],
      ["notice", "Continued from another branch."],
      ["user", "now the lexer"],
      ["notice", "Compacted the conversation (151k tokens before)."],
      ["tool", "$ npm test: error: 2 failed"],
      ["custom", "Build 12 is red"],
      ["notice", "Compacted the conversation (120k tokens before)."],
      ["user", "go on"],
    ];
    assert.deepEqual(items(), history);
    assert.equal(c.items[4].ts, Date.parse("2026-01-01T00:00:00.000Z"));
    const summaries = () => c.items.filter((i) => i.kind === "notice").map((i) => i.summary);
    assert.deepEqual(summaries(), ["Tried a regex.", "The parser is fixed.\n\nFiles read:\n\n- `src/a.ts`\n- `src/b.ts`\n\nFiles changed:\n\n- `src/c.ts`", "The lexer too."]);
    // The chat keeps its notices over a /reload, but not a second time those that the history has.
    await c.req("send", { text: "/compact" });
    await c.waitFor((x) => idle(x) && /^Compacted the conversation: /.test(x.items.at(-1).text), 10_000, "compacted");
    assert.equal(summaries().at(-1), "Summary.");
    for (let i = 0; i < 2; i++) {
      await c.req("send", { text: "/reload" });
      await c.waitFor(idle, 10_000, "reloaded");
      assert.deepEqual(items(), [...history, ["notice", "Compacted the conversation (1k tokens before)."]]);
      assert.equal(summaries().at(-1), "Summary.", "the same summary as before");
    }
    h.artifact("resume-other");
  } finally {
    await h.stop();
  }
});

test("resume a session that Pi can't send in one reply: the chat shows what the model still sees, and says so", async () => {
  const { dir, session } = sessionOf([message("user", "hello"), message("assistant", "Hi.")]);
  const h = await startHost({ name: "resume-too-large", dir, session, scenario: { startupBlocksStdin: true, startup: [{ failNext: "get_entries" }] } });
  try {
    const c = h.client;
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.kind === "user"), 10_000, "history loaded");
    assert.deepEqual(c.items.map((i) => [i.kind, i.text]), [
      ["notice", "The turns from before a compaction may be missing here: Failed: get_entries"],
      ["user", "hello"],
      ["assistant", "Hi."],
    ]);
    h.artifact("resume-too-large");
  } finally {
    await h.stop();
  }
});

test("resume a session whose history is over 8 MiB: every turn comes back, no warning", async () => {
  // A long working session as Pi writes it: 60 turns, each a bash call with ~190 KiB of output,
  // so Pi's get_entries reply is ~11 MiB on one line (a real chat's was 11,149,836 bytes).
  const dir = realpathSync(tempDir("pich-big-history-"));
  const file = join(dir, "sessions", "big.jsonl");
  mkdirSync(dirname(file), { recursive: true });
  const lines = [JSON.stringify({ type: "session", version: 3, id: "big-session", timestamp: new Date().toISOString(), cwd: join(dir, "cwd") })];
  let parent: string | null = null;
  const entry = (message: object) => {
    const id = `e${lines.length}`;
    lines.push(JSON.stringify({ type: "message", id, parentId: parent, timestamp: new Date().toISOString(), message }));
    parent = id;
  };
  const TURNS = 60;
  const output = (n: number) => `turn ${n}\n` + `log line of turn ${n} `.repeat(9000);
  for (let n = 1; n <= TURNS; n++) {
    entry({ role: "user", content: [{ type: "text", text: `Run step ${n}` }], timestamp: Date.now() });
    entry({ role: "assistant", content: [{ type: "toolCall", id: `call_${n}`, name: "bash", arguments: { command: `./step ${n}` } }], stopReason: "toolUse", timestamp: Date.now() });
    entry({ role: "toolResult", toolCallId: `call_${n}`, toolName: "bash", content: [{ type: "text", text: output(n) }], isError: false, timestamp: Date.now() });
    entry({ role: "assistant", content: [{ type: "text", text: `Step ${n} done.` }], stopReason: "stop", timestamp: Date.now() });
  }
  writeFileSync(file, lines.join("\n") + "\n");
  assert.ok(statSync(file).size > 10 * 1024 * 1024, "the session is over 10 MiB");

  const h = await new Host({ name: "big-history", scenario: { prompts: [] }, dir, session: file }).start();
  try {
    const c = h.client;
    await c.waitFor((x) => idle(x), 30_000, "started");
    const warnings = c.items.filter((i) => i.kind === "notice" && i.level !== "info").map((i) => i.text);
    assert.deepEqual(warnings, [], "no startup warning");
    // Every turn, in order, each with its tool call and answer.
    assert.deepEqual(c.items.filter((i) => i.kind === "user").map((i) => i.text), Array.from({ length: TURNS }, (_, k) => `Run step ${k + 1}`));
    assert.deepEqual(c.items.filter((i) => i.kind === "tool").map((i) => i.title), Array.from({ length: TURNS }, (_, k) => `$ ./step ${k + 1}`));
    assert.equal(c.items.filter((i) => i.kind === "assistant").at(-1)?.text, `Step ${TURNS} done.`);
    h.artifact("resume-big-history", { sessionBytes: statSync(file).size });
  } finally {
    await h.stop();
  }
});

test("a restarted host that is still reading the history says so: the first snapshot without historyPending has it all", async () => {
  // Pi reading a long session takes seconds; a client that connects meanwhile gets an empty
  // timeline and must be able to tell it from an empty conversation.
  const live = await startHost({ name: "pending-live", scenario: "tools.json", speed: 5 });
  let users: string[];
  try {
    const c = live.client;
    await c.waitFor(idle, 10_000);
    await c.req("send", { text: "Look around the repo" });
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.kind === "assistant" && i.text.startsWith("Done.")), 15_000);
    users = c.items.filter((i) => i.kind === "user").map((i) => i.text);
  } finally {
    await live.stop();
  }
  const again = await new Host({ name: "pending-again", scenario: { ...JSON.parse(readFileSync(join(SCENARIOS, "tools.json"), "utf8")), historyDelayMs: 1500 }, dir: live.dir }).start();
  try {
    const c = again.client;
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.kind === "user"), 10_000, "history loaded");
    const snaps = c.records.filter((r) => r.t === "snapshot");
    const pending = snaps.filter((r) => r.state.historyPending);
    assert.ok(pending.length >= 1, "the first snapshot came while the history was pending");
    assert.ok(pending.every((r) => !r.items.some((i: any) => i.kind === "user")), "pending snapshots have no conversation");
    const first = snaps.find((r) => !r.state.historyPending);
    assert.deepEqual(first.items.filter((i: any) => i.kind === "user").map((i: any) => i.text), users, "the first snapshot after it has the whole conversation");
    // No patch ends historyPending ahead of the history.
    const early = c.records.find((r) => r.t === "patch" && r.state?.historyPending === false);
    assert.equal(early, undefined, "historyPending ends with the history's snapshot, not in a patch");
    again.artifact("resume-history-pending", { snapshots: snaps.map((r) => ({ historyPending: r.state.historyPending, phase: r.state.phase, users: r.items.filter((i: any) => i.kind === "user").length })) });
  } finally {
    await again.stop();
  }
});
