// Streaming deltas (host/delta.ts): what a client rebuilds from them equals the item the host holds.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeDelta, applyDelta } from "../../host/delta.ts";
import { applyDelta as modApply } from "../../herdr-app/mods/chat/delta.js";
import type { ChatClient } from "../../host/client.ts";
import { idle } from "./harness.ts";
import { startClaude } from "../fake-claude/host.ts";

const item = (text: string, blocks: any, extra = {}) => ({ id: "a1", kind: "assistant", ts: 1, text, streaming: true, blocks, ...extra });
const md = (text: string) => ({ type: "markdown", text });

test("delta: the host's and the mod's applyDelta rebuild the next item from the previous one", () => {
  const prev = item("one\n\n```js\nlet a", [md("one"), { type: "code", lang: "js", code: "let a", open: true }], { error: "x" });
  for (const next of [
    item("one\n\n```js\nlet a = 1;\n```\n\ntwo", [md("one"), { type: "code", lang: "js", code: "let a = 1;", open: false }, md("two")]), // a fence closes
    { ...prev, streaming: false, usage: { input: 1 } }, // finishing
    item("ZZZ", [md("ZZZ")]), // not a prefix
    item("one", []), // blocks removed
    { ...prev }, // no change
  ]) {
    const d = makeDelta(prev, next);
    assert.deepEqual(applyDelta(prev, d), next);
    assert.deepEqual(modApply(prev, d), next, "the mod's applyDelta agrees with the host's");
  }
  // Growing prose at the end, a fence opening after it, and blocks the client never had.
  const prose = item("p1\n\np2", [md("p1\n\np2")]);
  for (const [a, b] of [
    [prose, item("p1\n\np2 and more\n\np3", [md("p1\n\np2 and more\n\np3")])],
    [prose, item("p1\n\np2\n\n```ts\nx", [md("p1\n\np2"), { type: "code", lang: "ts", code: "x", open: true }])],
    [item("p1", undefined), item("p1 p2", [md("p1 p2")])],
  ] as const) {
    const d = makeDelta(a, b);
    assert.deepEqual(applyDelta(a, d), b);
    assert.deepEqual(modApply(a, d), b);
  }
});

// The answer streams as thinking, then prose with fences; one client takes deltas from the start, one
// joins mid-stream (a snapshot, then deltas), one never does. All end with the same items.
test("delta: clients with deltas, from the start and joining mid-stream, end with the same items as one without", async () => {
  const text = Array.from({ length: 40 }, (_, i) => `Paragraph ${i} with **bold** words.\n\n${i % 5 === 2 ? "```ts\nconst x = " + i + ";\n```\n\n" : ""}`).join("");
  const thinking = Array.from({ length: 20 }, (_, i) => `Step ${i} of the plan.`).join(" ");
  const h = await startClaude({ name: "delta", speed: 1, scenario: { turns: [{ match: "go", steps: [{ thinking }, { text }] }] }, args: ["--model", "haiku"] });
  try {
    const full = h.client;
    await full.waitFor(idle, 15_000, "started");
    const lean = await h.connect("test", { deltas: true });
    await full.req("send", { text: "go" });
    await full.waitFor((c: any) => c.items.some((i: any) => i.kind === "assistant" && i.streaming && i.text.length > text.length / 3), 60_000, "mid-stream");
    const late = await h.connect("test", { deltas: true });
    const done = (c: any) => c.state.phase === "idle" && c.items.some((i: any) => i.kind === "assistant" && !i.streaming);
    for (const c of [full, lean, late]) await c.waitFor(done, 60_000, "done");
    assert.ok(full.items.some((i: any) => i.kind === "thinking"), "the answer had a thinking item");
    assert.deepEqual(lean.items, full.items);
    assert.deepEqual(late.items, full.items);
    assert.deepEqual([...lean.seqErrors, ...late.seqErrors], []);
    const bytes = (c: ChatClient) => c.records.filter((r: any) => r.t === "patch").reduce((a: number, r: any) => a + JSON.stringify(r).length, 0);
    assert.ok(bytes(lean) < bytes(full) / 2, `${bytes(lean)} vs ${bytes(full)}`);
  } finally {
    await h.stop();
  }
});
