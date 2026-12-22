// The list of turns, and the pages of history around one of them (protocol.md v3.16).
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { startHost, idle, piSession, tempDir, text } from "./harness.ts";
import { Timeline } from "../../host/timeline.ts";

const TURNS = 180;

/** Starts a host on a session of several pages: each turn is a prompt, a tool call and an answer. */
async function longChat(name: string) {
  const dir = tempDir(name);
  const file = join(dir, "long.jsonl");
  piSession(file, dir, "2026-01-01T00:00:00.000Z", Array.from({ length: TURNS }, (_, i) => [
    text("user", `question ${i}`),
    { ...text("assistant", ""), content: [{ type: "toolCall", id: `c${i}`, name: "bash", arguments: { command: "ls" } }], stopReason: "toolUse" },
    { role: "toolResult", toolCallId: `c${i}`, toolName: "bash", content: [{ type: "text", text: "out" }], isError: false, timestamp: 1 },
    { ...text("assistant", `answer ${i}`), stopReason: "stop" },
  ]).flat());
  const h = await startHost({ name, dir, session: file });
  await h.client.waitFor((x) => idle(x) && x.items.length > 0, 10_000, "the history");
  return h;
}

test("turns: all of them are listed, though the snapshot holds only the newest items", async () => {
  const h = await longChat("turns-list");
  try {
    const c = h.client;
    assert.equal(c.items.length, 200);
    const { turns } = await c.req("turns");
    assert.deepEqual(turns.map((t: any) => [t.prompt, t.reply]), Array.from({ length: TURNS }, (_, i) => [`question ${i}`, `answer ${i}`]));
    await c.req("send", { text: "one more" });
    await c.waitFor((x) => idle(x) && x.items.at(-1).kind === "assistant" && !x.items.at(-1).streaming, 10_000, "the answer");
    const now = (await c.req("turns")).turns;
    assert.equal(now.length, TURNS + 1);
    assert.deepEqual([now.at(-1).prompt, now.at(-1).reply], ["one more", "ok: one more"]);
  } finally {
    await h.stop();
  }
});

test("history: a page around the first prompt, and the pages after it lead to the newest item without a gap", async () => {
  const h = await longChat("turns-pages");
  try {
    const c = h.client;
    const { turns } = await c.req("turns");
    let page = await c.req("history", { around: turns[0].id, limit: 100 });
    assert.equal(page.items[0].id, turns[0].id);
    assert.equal(page.hasOlder, false);
    const all = [...page.items];
    while (page.items.length) {
      page = await c.req("history", { after: all.at(-1).id, limit: 100 });
      assert.ok(page.items.length <= 100);
      all.push(...page.items);
    }
    assert.equal(new Set(all.map((x) => x.id)).size, all.length);
    assert.deepEqual(all.filter((x) => x.kind === "user").map((x) => x.id), turns.map((t: any) => t.id));
    assert.deepEqual(all.slice(-200).map((x) => x.id), c.items.map((x) => x.id));

    const middle = await c.req("history", { around: turns[90].id, limit: 100 });
    assert.equal(middle.items.length, 100);
    assert.equal(middle.hasOlder, true);
    assert.ok(middle.items.some((x: any) => x.id === turns[90].id));
    await assert.rejects(c.req("history", { around: "u-gone" }), /no longer in this conversation/);
  } finally {
    await h.stop();
  }
});

test("a turn's previews: one line of at most 160 characters, images named, and only a finished answer", () => {
  const t = new Timeline("/work");
  const answer = (words: string, stopReason: "stop" | "aborted" | "toolUse" = "stop") => {
    t.apply({ type: "assistant_start" });
    t.apply({ type: "assistant_end", content: [{ type: "text", text: words }], stopReason });
  };
  t.addNotice("info", "host", "before any turn");
  t.addUser(`  two\n\nlines ${"😀".repeat(300)}`, 0, "composer");
  answer("first", "toolUse");
  answer("last");
  t.addUser("", 2, "composer");
  answer("half an ans", "aborted");
  t.addUser("", 0, "composer", undefined, 1, [], [{ command: "skill:review", name: "review" } as any]);
  t.apply({ type: "assistant_start" });
  t.apply({ type: "assistant_block_start", index: 0, kind: "text" });
  t.apply({ type: "assistant_delta", index: 0, kind: "text", delta: "still wri" });
  const [long, images, skill] = t.turns();
  assert.match(long!.prompt, /^two lines 😀+…$/u);
  assert.equal([...long!.prompt].length, 160);
  assert.equal(long!.reply, "last");
  assert.deepEqual([images!.prompt, "reply" in images!], ["2 images", false]);
  assert.deepEqual([skill!.prompt, "reply" in skill!], ["/skill:review", false]);
});

test("the preview of a reply is plain text", () => {
  const t = new Timeline("/work");
  const replies = {
    "## Summary\n\n**Done.** See `a.ts` and [the docs](https://example.com/a_(b)).": "Summary Done. See a.ts and the docs.",
    "- *one*\n- [ ] two\n> three\n\n1. four": "one [ ] two three 1. four",
    "```js\nconst x = 2 * 3 * 4;\n```": "const x = 2 * 3 * 4;",
    "The `**kwargs` of snake_case_name, 2 * 3 * 4.": "The **kwargs of snake_case_name, 2 * 3 * 4.",
    "**Use `npm test` now**": "Use npm test now",
  };
  for (const md of Object.keys(replies)) {
    t.addUser("go", 0, "composer");
    t.apply({ type: "assistant_start" });
    t.apply({ type: "assistant_end", content: [{ type: "text", text: md }], stopReason: "stop" });
  }
  assert.deepEqual(t.turns().map((x) => x.reply), Object.values(replies));
});
