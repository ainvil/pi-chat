// /resume's list: two chats in two folders. Pi keeps each folder's sessions in a
// folder of their own, or all of them in one (--session-dir). The op `sessions`
// lists this folder's; with `{scope: "all"}` it lists both, each with its folder
// and whether it's this chat's (`here`: the client switches to it in place, else
// it opens a chat in that folder). A query searches words in the name, first
// message, folder and the text of the messages.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join, dirname, basename } from "node:path";
import { realpathSync, rmSync } from "node:fs";
import { startHost, idle, piSession, text, Host, tempDir } from "./harness.ts";
import { SessionCatalog } from "../../host/sessions.ts";
import { describeSession } from "../../host/providers/pi/sessions.ts";
import type { ChatClient } from "../../host/client.ts";

const answered = (c: ChatClient) => idle(c) && c.items.some((i) => i.kind === "assistant" && !i.streaming);

/** The whole list, as the picker gets it: asked again while the host is still reading. */
async function list(c: ChatClient, args: Record<string, unknown> = {}): Promise<{ sessions: any[]; polls: number }> {
  for (let polls = 1; ; polls++) {
    const d = await c.req("sessions", args);
    if (!d.loading) return { sessions: d.sessions, polls };
    assert.ok(d.loading.done <= d.loading.total || d.loading.total === 0, `progress ${JSON.stringify(d.loading)}`);
    args = { ...args, refresh: false };
    await new Promise((r) => setTimeout(r, 100));
  }
}

// What /resume shows of a session, its path aside.
const row = (s: any) => ({ first: s.firstMessage, messages: s.messageCount, cwd: s.cwd, here: s.here });

for (const own of [true, false]) test(`pi: two folders' sessions ${own ? "in Pi's own folders" : "in one --session-dir"}; this folder's, then all; a \`pi @brief.md\` session reads as typed`, async () => {
  // `pi @brief.md go` sends the file inline; the list shows what was typed.
  const brief = '<file name="/tmp/review/brief.task.md">\nRead the diff.\nReport back.\n</file>\ngo';
  const name = own ? "sessions-pi-own" : "sessions-pi";
  const dir = realpathSync(tempDir(`pich-${name}-`));
  const o = { name, dir, speed: 5, ...(own ? { piArgs: [], env: { PI_CODING_AGENT_DIR: join(dir, "agent") } } : {}) };
  const a = await startHost(o);
  const other = join(a.dir, "other");
  let b: Host | null = null;
  try {
    await a.client.waitFor(idle, 10_000);
    await a.client.req("send", { text: "plan the release" });
    await a.client.waitFor(answered, 10_000);
    b = await startHost({ ...o, cwd: other, chat: "c-other" });
    await b.client.waitFor(idle, 10_000);
    await b.client.req("send", { text: brief });
    await b.client.waitFor(answered, 10_000);
    const here = (await list(a.client, { refresh: true })).sessions;
    const all = (await list(a.client, { scope: "all", refresh: true })).sessions;
    const fromB = (await list(b.client, { refresh: true })).sessions;
    // A search finds a session if each word is in its name or first message, or (in the list of every folder) in its folder.
    const search = async (query: string, scope = "all") => (await list(a.client, { scope, query })).sessions.map((s: any) => s.firstMessage);
    const found = { release: await search("RELEASE"), both: await search("plan release"), folder: await search("other"), none: await search("plan flaky"), ownFolder: await search(basename(a.cwd), "cwd") };
    a.artifact(`${name}-a`, { here, all, found });
    b.artifact(`${name}-b`, { fromB });
    assert.equal(dirname(a.client.state.sessionFile) === dirname(b.client.state.sessionFile), !own);
    assert.deepEqual(here.map((s: any) => s.path), [a.client.state.sessionFile], "this folder's only");
    assert.deepEqual(all.map(row), [
      { first: "@/tmp/review/brief.task.md go", messages: 2, cwd: other, here: false },
      { first: "plan the release", messages: 2, cwd: a.cwd, here: true },
    ]);
    assert.deepEqual(fromB.map((s: any) => s.path), [b.client.state.sessionFile]);
    assert.deepEqual(found, { release: ["plan the release"], both: ["plan the release"], folder: ["@/tmp/review/brief.task.md go"], none: [], ownFolder: [] });
  } finally {
    await b?.stop();
    await a.stop();
  }
});

// Pi's store as it grows: hundreds of sessions (the list used to stop at the 100 newest),
// one with lines bigger than a read (a 1.5 MiB brief inlined in the first message, 3 MB
// of tool output), a rename, a deleted file, a new one. The host remembers what it read;
// `refresh` notices what changed on disk.
test("pi: every session (not the newest 100), long lines, renamed, deleted and new ones on refresh", async () => {
  const h = await startHost({ name: "sessions-pi-many", speed: 5 });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    await c.req("send", { text: "plan the release" });
    await c.waitFor(answered, 10_000);
    const dir = dirname(c.state.sessionFile);
    const seeded: string[] = [];
    for (let i = 0; i < 400; i++) {
      const p = join(dir, `2025-01-01T00-00-${String(i).padStart(3, "0")}Z_old-${i}.jsonl`);
      piSession(p, h.cwd, new Date(Date.UTC(2025, 0, 1, 0, 0, i)).toISOString(), [text("user", `old task ${i}`), text("assistant", "lorem ipsum ".repeat(400))]);
      seeded.push(p);
    }
    // Multi-byte text, so characters straddle the reads' boundaries too.
    const brief = "zażółć gęślą jaźń ".repeat(70_000);
    const big = join(dir, "2025-01-02T00-00-000Z_big.jsonl");
    piSession(big, h.cwd, "2025-01-02T00:00:00.000Z", [
      text("user", `<file name="/tmp/big.md">\n${brief}\n</file>\nsummarise it`),
      { role: "toolResult", toolCallId: "t1", content: [{ type: "text", text: "x".repeat(3_000_000) }], timestamp: 2 },
      text("assistant", "summarised"),
      text("user", "thanks"),
    ]);
    const first = await list(c, { refresh: true });
    const old = await list(c, { query: "old task 399" });
    const long = await list(c, { query: "summarise" });

    await c.req("set_name", { name: "Release checklist" });
    await c.waitFor((x) => x.state.sessionName === "Release checklist", 3000);
    rmSync(seeded[0]!);
    piSession(join(dir, "2026-01-01T00-00-000Z_new.jsonl"), h.cwd, new Date().toISOString(), [text("user", "a new one")]);
    const stale = await list(c, { query: "checklist" });
    const again = await list(c, { refresh: true });
    h.artifact("sessions-pi-many", { first: first.sessions.slice(0, 5), firstCount: first.sessions.length, long: long.sessions, again: again.sessions.slice(0, 5), againCount: again.sessions.length });

    assert.equal(first.sessions.length, 402, "every session, not the newest 100");
    assert.deepEqual(first.sessions.slice(0, 3).map((s: any) => s.firstMessage), ["plan the release", "@/tmp/big.md summarise it", "old task 399"], "newest first");
    assert.deepEqual(old.sessions.map((s: any) => s.firstMessage), ["old task 399"], "an old one is searchable");
    assert.deepEqual(long.sessions.map((s: any) => [s.firstMessage, s.messageCount]), [["@/tmp/big.md summarise it", 3]], "long lines: the inlined brief as typed; 3 messages (tool output isn't one)");
    assert.deepEqual(stale.sessions, [], "without refresh: what was read before");
    assert.equal(again.sessions.length, 402, "one deleted, one new");
    // (Written in the same moment: which sorts first isn't the point.)
    assert.deepEqual(again.sessions.slice(0, 2).map((s: any) => s.name ?? s.firstMessage).sort(), ["Release checklist", "a new one"], "the renamed one and the new one, newest");
    assert.ok(!again.sessions.some((s: any) => s.path === seeded[0]), "the deleted file is gone");
  } finally {
    await h.stop();
  }
});

// What was said in a conversation finds it: the person's messages as typed and the agent's
// answers, not what the agent thought, ran or read, nor a skill's or a file's text.
test("pi: a search finds a session by any message, and shows the piece that matches", async () => {
  const h = await startHost({ name: "sessions-pi-messages", speed: 5 });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    await c.req("send", { text: "hello" });
    await c.waitFor(answered, 10_000);
    const dir = dirname(c.state.sessionFile);
    const seed = (name: string, day: number, messages: object[], cwd = h.cwd) => piSession(join(dir, `${name}.jsonl`), cwd, new Date(Date.UTC(2025, 0, day)).toISOString(), messages);
    seed("answer", 1, [
      text("user", "why is CI red"),
      { role: "assistant", content: [{ type: "thinking", thinking: "pondering" }, { type: "toolCall", id: "t1", name: "bash", arguments: { command: "npm run gizmo" } }], timestamp: 1 },
      { role: "toolResult", toolCallId: "t1", content: [{ type: "text", text: "wombat" }], timestamp: 1 },
      text("assistant", `${"All the other tests passed. ".repeat(20)}The retry test is\n\n**FLAKY**: it races the 🦊 server. ${"Nothing else failed. ".repeat(20)}`),
      text("user", "thanks"),
    ]);
    seed("title", 2, [text("user", "fix the flaky build"), text("assistant", "The flaky build is fixed.")]);
    seed("apart", 3, [text("user", "one"), text("assistant", "The retry works."), text("user", "but it is flaky")]);
    seed("skill", 4, [text("user", "two"), text("user", '<skill name="tdd" location="/s/tdd/SKILL.md">\nReferences are relative to /s/tdd.\n\nNever keep a kumquat.\n</skill>\n\nthe parser'), text("user", '<file name="/tmp/brief.md">\nkumquat\n</file>\nread it')]);
    seed("sent", 6, [text("user", '<hc from="t7 kumquat">see the parser</hc>'), text("assistant", "ok")]);
    seed("long", 7, [text("user", `${"some context ".repeat(40)}and the xylophone`), text("assistant", "ok")]);
    seed("later", 8, [text("user", "four"), text("assistant", "a xylophone")]);
    seed("folder", 5, [text("user", "three"), text("assistant", "A walrus.")], "/work/flaky-app");
    await list(c, { scope: "all", refresh: true });
    const search = async (query: string, scope = "all") =>
      (await list(c, { scope, query })).sessions.map((s: any) => [basename(s.path, ".jsonl"), s.match?.map((p: any) => (p.hit ? `[${p.text}]` : p.text)).join("") ?? null]);
    const flaky = await search("flaky");
    h.artifact("sessions-pi-messages", { flaky });

    assert.deepEqual(flaky, [
      ["title", null],
      ["apart", "but it is [flaky]"],
      ["answer", `…The retry test is **[FLAKY]**: it races the 🦊 server. ${"Nothing else failed. ".repeat(20).slice(0, 127)}…`],
      ["folder", null],
    ], "the name or first message, then a message, then the folder");
    const both = await search("retry flaky");
    assert.deepEqual(both.map(([name]) => name), ["answer"], "both words in one message, not in two");
    assert.match(both[0]![1]!, /^…tests passed\. The \[retry\] test is \*\*\[FLAKY\]\*\*/);
    assert.deepEqual(await search("ci thanks"), [["answer", "[thanks]"]], "a word of the first message, one of another");
    assert.deepEqual(await search("flaky-app walrus"), [["folder", "A [walrus]."]], "a word of the folder, one of a message");
    assert.deepEqual(await search("flaky-app walrus", "cwd"), []);
    assert.deepEqual(await search("tdd parser"), [["skill", "/skill:[tdd] the [parser]"]], "a skill as typed");
    assert.deepEqual(await search("xylophone"), [["long", "…some context and the [xylophone]"], ["later", "a [xylophone]"]], "far into the first message still comes first, and shows where");
    assert.deepEqual(await search("see parser"), [["sent", null]], "a message from another agent, without its envelope");
    for (const word of ["pondering", "gizmo", "wombat", "kumquat"]) assert.deepEqual(await search(word), [], word);
    assert.deepEqual(await search("c.*d"), [], "no pattern: the characters themselves");
  } finally {
    await h.stop();
  }
});

test("the host forgets what it read once nobody has asked for the list for 5 minutes", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const file = join(tempDir("pich-sessions-forget-"), "a.jsonl");
  piSession(file, "/work", "2025-01-01T00:00:00.000Z", [text("user", "one")]);
  let reads = 0;
  const catalog = new SessionCatalog({ files: () => [file], describe: (path) => (reads++, describeSession(path)) }, "/work", () => null);
  const open = async () => assert.equal((await catalog.list("all", { refresh: true })).sessions.length, 1);
  await open();
  t.mock.timers.tick(4 * 60_000);
  await open();
  t.mock.timers.tick(4 * 60_000);
  await open();
  assert.equal(reads, 1, "asked again in time: the file is read once");
  t.mock.timers.tick(5 * 60_000);
  await open();
  assert.equal(reads, 2);
});

test("a view's next request ends its search that still runs, and no other view's", async (t) => {
  const dir = tempDir("pich-sessions-replaced-");
  const files = ["a", "b"].map((name) => join(dir, `${name}.jsonl`));
  for (const file of files) piSession(file, "/work", "2025-01-01T00:00:00.000Z", [text("user", "one"), text("assistant", "two three")]);
  const catalog = new SessionCatalog({ files: () => files, describe: describeSession }, "/work", () => null);
  await catalog.list("all");
  let now = Date.now();
  t.mock.method(Date, "now", () => (now += 100)); // each session takes long: the search lets others in
  const found = async (query: string, view: string) => (await catalog.list("all", { query, view })).sessions.length;
  const [old, other, latest] = await Promise.allSettled([found("two", "v-1"), found("two", "v-2"), found("three", "v-1")]);
  assert.equal(old.status, "rejected");
  assert.deepEqual([other, latest].map((r) => r.status === "fulfilled" && r.value), [2, 2]);
});
