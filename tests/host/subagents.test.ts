// Opening a subagent's conversation (protocol.md v3.19): the host reads the session file of a subagent that the chat lists,
// and sends each chat view the conversation that it shows.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChatClient } from "../../host/client.ts";
import { idle, sleep, startHost, tempDir, text } from "./harness.ts";

const T = "2026-01-15T12:00:00.000Z";
const line = (entry: object) => `${JSON.stringify({ id: "e", parentId: null, timestamp: T, ...entry })}\n`;
const says = (message: object) => line({ type: "message", message });
const header = (cwd = "/work/tree") => line({ type: "session", version: 3, cwd });
const calls = (id: string, command: string) => ({ role: "assistant", content: [{ type: "toolCall", id, name: "bash", arguments: { command } }], timestamp: 1, stopReason: "toolUse" });
const result = (id: string, output: string) => ({ role: "toolResult", toolCallId: id, toolName: "bash", content: [{ type: "text", text: output }], isError: false, timestamp: 1 });

type Listed = { id: string; running?: boolean; sessionFile?: string };

/** A chat that lists these subagents after the message "list <name>", for each name in `lists`. */
async function chat(t: TestContext, lists: Record<string, Listed[]>) {
  const status = (list: Listed[]) => (list.length
    ? { statusText: JSON.stringify(list.map(({ id, running = true, sessionFile }) => ({ id, name: `Explore · ${id}`, line: `Explore · ${id}`, running, sessionFile }))) } : {});
  const prompts = Object.entries(lists).map(([name, list]) => ({
    match: `^list ${name}$`, once: false, steps: [{ ui: { method: "setStatus", statusKey: "pi-chat-subagents", ...status(list) } }, { assistant: { text: "ok" } }],
  }));
  const h = await startHost({ name: "subagents", scenario: { prompts } });
  t.after(() => h.stop());
  await h.client.waitFor(idle);
  const list = async (name: string) => {
    await h.client.req("send", { text: `list ${name}` });
    await h.client.waitFor((c) => idle(c) && c.items.filter((i: any) => i.kind === "user").at(-1)?.text === `list ${name}`);
    const want = lists[name]!.map((a) => (a.sessionFile ? a.id : null));
    await h.client.waitFor((c: any) => JSON.stringify(c.state.widgets[0]?.opens ?? []) === JSON.stringify(want));
  };
  return { h, list };
}

/** The subagent's conversation as this client has it: its last `subagent` record, with the patches since then. */
function shown(c: ChatClient) {
  const from = c.records.findLastIndex((r) => r.t === "subagent");
  if (from < 0) return null;
  const { subagent, name, state, items, hasOlder } = structuredClone(c.records[from]);
  for (const r of c.records.slice(from + 1).filter((x) => x.t === "subagent_patch" && x.subagent === subagent)) {
    Object.assign(state, r.state);
    for (const it of structuredClone(r.upsert)) {
      const i = items.findIndex((x: any) => x.id === it.id);
      if (i < 0) items.push(it);
      else items[i] = it;
    }
  }
  return { subagent, name, state, items, hasOlder };
}
const texts = (c: ChatClient) => shown(c)?.items.map((i: any) => i.text ?? `${i.title}: ${i.status}`);
const reads = (c: ChatClient, want: string[]) => c.waitFor(() => JSON.stringify(texts(c)) === JSON.stringify(want), 5000, JSON.stringify(want));

test("a subagent opens with its conversation so far, and what it writes from then on arrives, each message once its line is whole", async (t) => {
  const file = join(tempDir("pich-sub-"), "a.jsonl");
  writeFileSync(file, header() + says(text("user", "Find the lock")));
  const { h, list } = await chat(t, { one: [{ id: "a", sessionFile: file }] });
  const c = h.client;
  await list("one");
  await c.req("open_subagent", { subagent: "a" });
  assert.deepEqual(texts(c), ["Find the lock"], "the conversation comes before the answer to the request");
  const { name, state, items, hasOlder } = shown(c)!;
  assert.deepEqual({ name, state, hasOlder }, { name: "Explore · a", state: { phase: "working", cwd: "/work/tree" }, hasOlder: false });
  assert.equal(items[0].from, "the main agent");

  const next = says(text("assistant", "It is in lock.ts · ✓"));
  const bytes = Buffer.from(next);
  const half = bytes.indexOf(Buffer.from("✓")) + 1; // inside a character
  appendFileSync(file, bytes.subarray(0, half));
  await sleep(700);
  assert.deepEqual(texts(c), ["Find the lock"]);
  appendFileSync(file, bytes.subarray(half));
  await reads(c, ["Find the lock", "It is in lock.ts · ✓"]);
  assert.equal(c.items.some((i: any) => /lock\.ts/.test(i.text ?? "")), false, "the chat's own timeline stays as it is");
});

test("a compaction leaves what came before it, and shows as a notice", async (t) => {
  const file = join(tempDir("pich-sub-"), "a.jsonl");
  writeFileSync(file, header() + says(text("user", "one")) + says(text("assistant", "two")));
  const { h, list } = await chat(t, { one: [{ id: "a", sessionFile: file }] });
  await list("one");
  await h.client.req("open_subagent", { subagent: "a" });
  appendFileSync(file, line({ type: "compaction", summary: "s", firstKeptEntryId: "x", tokensBefore: 120_000 }) + says(text("assistant", "three")));
  await h.client.waitFor((c) => shown(c)!.items.length === 4);
  const { items } = shown(h.client)!;
  assert.deepEqual(items.map((i: any) => i.kind), ["user", "assistant", "notice", "assistant"]);
  assert.match(items[2].text, /ompact/);
});

test("a tool call without a result runs while the subagent does, and is closed once the subagent has ended", async (t) => {
  const file = join(tempDir("pich-sub-"), "a.jsonl");
  writeFileSync(file, header() + says(calls("c1", "sleep 1")) + says(calls("c2", "sleep 9")));
  const { h, list } = await chat(t, { one: [{ id: "a", sessionFile: file }], none: [] });
  const c = h.client;
  const tools = () => shown(c)!.items.map((i: any) => i.status);
  await list("one");
  await c.req("open_subagent", { subagent: "a" });
  assert.deepEqual(tools(), ["pending", "pending"]);
  appendFileSync(file, says(result("c1", "done")));
  await c.waitFor(() => tools().join() === "done,pending");
  await list("none");
  await c.waitFor(() => tools().join() === "done,error");
  assert.equal(shown(c)!.state.phase, "idle");
  // A late write still arrives, as the view stays open.
  appendFileSync(file, says(result("c2", "late")) + says(text("assistant", "The end")));
  await c.waitFor(() => shown(c)!.items.at(-1).text === "The end");
  assert.deepEqual(tools().slice(0, 2), ["done", "done"]);
});

test("each client shows the conversation that it opened, and gets no other", async (t) => {
  const dir = tempDir("pich-sub-");
  const files = ["a", "b"].map((id) => join(dir, `${id}.jsonl`));
  files.forEach((f, i) => writeFileSync(f, header() + says(text("user", `task ${i}`))));
  const { h, list } = await chat(t, { two: [{ id: "a", sessionFile: files[0] }, { id: "b", sessionFile: files[1] }] });
  await list("two");
  const other = await h.connect("test");
  await h.client.req("open_subagent", { subagent: "a" });
  await other.req("open_subagent", { subagent: "b" });
  const third = await h.connect("test");
  files.forEach((f, i) => appendFileSync(f, says(text("assistant", `answer ${i}`))));
  await reads(h.client, ["task 0", "answer 0"]);
  await reads(other, ["task 1", "answer 1"]);
  await third.req("open_subagent", { subagent: "a" }); // shared with the first client
  assert.deepEqual(texts(third), ["task 0", "answer 0"]);
  // The first client goes back: the third one still gets what is new.
  await h.client.req("close_subagent");
  const got = h.client.records.length;
  appendFileSync(files[0]!, says(text("assistant", "more")));
  await reads(third, ["task 0", "answer 0", "more"]);
  assert.deepEqual(h.client.records.slice(got).filter((r) => r.t === "subagent_patch"), []);
});

test("the host stops reading once the last client has gone back or is gone", async (t) => {
  const file = join(tempDir("pich-sub-"), "a.jsonl");
  writeFileSync(file, header() + says(text("user", "one")));
  const { h, list } = await chat(t, { one: [{ id: "a", sessionFile: file }] });
  await list("one");
  const about = { subagent: "a", limit: 5 };
  const other = await h.connect("test");
  await h.client.req("open_subagent", { subagent: "a" });
  await other.req("open_subagent", { subagent: "a" });
  await h.client.req("close_subagent");
  assert.equal((await h.client.req("history", { ...about, around: shown(other)!.items[0].id })).items.length, 1);
  other.close();
  for (const until = Date.now() + 5000; ; await sleep(20)) {
    const open = await h.client.req("turns", about).then(() => true, () => false);
    if (!open) break;
    assert.ok(Date.now() < until, "the host still reads it");
  }
});

test("only a subagent that the chat has listed with a session file opens", async (t) => {
  const dir = tempDir("pich-sub-");
  const file = join(dir, "a.jsonl"), late = join(dir, "late.jsonl");
  writeFileSync(file, header() + says(text("user", "one")));
  const { h, list } = await chat(t, { some: [{ id: "a", sessionFile: file }, { id: "unsaved" }, { id: "late", sessionFile: late }], none: [] });
  const c = h.client;
  await assert.rejects(c.req("open_subagent", { subagent: "a" }), /no conversation/);
  await list("some");
  assert.deepEqual(c.state.widgets[0]!.lines.map((l: any) => l[0].text), ["Explore · a", "Explore · unsaved", "Explore · late"]);
  assert.equal(JSON.stringify(c.records).includes(dir), false, "no path leaves the host");
  for (const id of ["unsaved", "nobody", file]) await assert.rejects(c.req("open_subagent", { subagent: id }), /no conversation/);
  // Pi names the file before it writes it.
  assert.equal(existsSync(late), false);
  await c.req("open_subagent", { subagent: "late" });
  assert.deepEqual(texts(c), []);
  writeFileSync(late, header() + says(text("user", "hello")));
  await reads(c, ["hello"]);
  // After it has left the list, a view that lost its connection can open it again.
  await list("none");
  await c.req("open_subagent", { subagent: "a" });
  assert.deepEqual([texts(c), shown(c)!.state.phase], [["one"], "idle"]);
});

test("a subagent that goes on in a copy of its session starts over in the views that show it", async (t) => {
  const dir = tempDir("pich-sub-");
  const [first, copy] = ["1.jsonl", "2.jsonl"].map((f) => join(dir, f)) as [string, string];
  writeFileSync(first, header() + says(text("user", "one")));
  writeFileSync(copy, header() + says(text("user", "one")) + says(text("user", "go on")));
  const { h, list } = await chat(t, { first: [{ id: "a", sessionFile: first }], copy: [{ id: "a", sessionFile: copy }] });
  await list("first");
  await h.client.req("open_subagent", { subagent: "a" });
  await list("copy");
  await reads(h.client, ["one", "go on"]);
  assert.equal(h.client.records.filter((r) => r.t === "subagent").length, 2);
});

test("a long conversation arrives in pages, with its turns and the full output of its tools", async (t) => {
  const file = join(tempDir("pich-sub-"), "a.jsonl");
  const long = "x".repeat(100_000);
  writeFileSync(file, header() + says(calls("c1", "cat big")) + says(result("c1", long)) + Array.from({ length: 300 }, (_, i) => says(text("user", `q${i}`))).join(""));
  const { h, list } = await chat(t, { one: [{ id: "a", sessionFile: file }] });
  const c = h.client;
  await list("one");
  await c.req("open_subagent", { subagent: "a" });
  const { items, hasOlder } = shown(c)!;
  assert.deepEqual([items.length, hasOlder, items.at(-1).text], [200, true, "q299"]);
  const older = await c.req("history", { subagent: "a", before: items[0].id, limit: 200 });
  assert.deepEqual([older.items.length, older.hasOlder, older.items[0].kind], [101, false, "tool"]);
  assert.equal((await c.req("tool_output", { subagent: "a", item: older.items[0].id })).text, long);
  assert.equal((await c.req("turns", { subagent: "a" })).turns.length, 300);
  await assert.rejects(c.req("tool_output", { item: older.items[0].id }), /No such tool/, "the chat's own timeline doesn't have it");
});

test("after a lost connection, the items have the same ids as before, and what came meanwhile is there", async (t) => {
  const file = join(tempDir("pich-sub-"), "a.jsonl");
  writeFileSync(file, header() + says(text("user", "one")) + says(text("assistant", "two")));
  const { h, list } = await chat(t, { one: [{ id: "a", sessionFile: file }] });
  await list("one");
  const first = await h.connect("test");
  await first.req("open_subagent", { subagent: "a" });
  const ids = shown(first)!.items.map((i: any) => i.id);
  first.close();
  appendFileSync(file, says(text("assistant", "three")));
  const again = await h.connect("test");
  await again.req("open_subagent", { subagent: "a" });
  assert.deepEqual(texts(again), ["one", "two", "three"]);
  assert.deepEqual(shown(again)!.items.slice(0, 2).map((i: any) => i.id), ids);
});

test("a file that can't be read: opening it fails with the reason, and an open conversation says so", async (t) => {
  const dir = tempDir("pich-sub-");
  const file = join(dir, "a.jsonl");
  writeFileSync(file, header() + says(text("user", "one")));
  const { h, list } = await chat(t, { one: [{ id: "a", sessionFile: file }, { id: "folder", sessionFile: dir }] });
  const c = h.client;
  await list("one");
  await assert.rejects(c.req("open_subagent", { subagent: "folder" }), /EISDIR/);
  await c.req("open_subagent", { subagent: "a" });
  rmSync(file);
  mkdirSync(file);
  await c.waitFor(() => /Couldn't read the rest.*EISDIR/.test(texts(c)!.at(-1)));
  await sleep(700);
  assert.equal(texts(c)!.length, 2, "it says so once");
});

test("a chat that the subagent proposed can be dismissed there, and stays dismissed when its conversation is read anew", async (t) => {
  const file = join(tempDir("pich-sub-"), "a.jsonl");
  const copy = join(tempDir("pich-sub-"), "b.jsonl");
  const proposal = { id: "11111111-1111-4111-8111-111111111111", title: "Fix the lock", reason: "It hangs.", folder: "/tmp", message: "Fix it." };
  const called = { role: "assistant", content: [{ type: "toolCall", id: "p", name: "propose_chat", arguments: {} }], timestamp: 1, stopReason: "toolUse" };
  const lines = header() + says(called) + says({ ...result("p", "Proposed."), toolName: "propose_chat", details: { proposal } });
  writeFileSync(file, lines);
  writeFileSync(copy, lines);
  const { h, list } = await chat(t, { one: [{ id: "a", sessionFile: file }], two: [{ id: "a", sessionFile: copy }] });
  const c = h.client;
  await list("one");
  await c.req("open_subagent", { subagent: "a" });
  const card = () => shown(c)!.items.at(-1);
  assert.deepEqual([card().detail.type, card().detail.state], ["proposal", "open"]);
  await c.req("dismiss_proposal", { item: card().id });
  await c.waitFor(() => card().detail.state === "dismissed");
  const before = card().id;
  await list("two");
  await c.waitFor(() => card().id !== before);
  assert.equal(card().detail.state, "dismissed");
});
