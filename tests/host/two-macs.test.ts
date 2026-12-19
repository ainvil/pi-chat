// Two Macs show one chat: what one of them does shows on the other, and one that is gone doesn't hold the chat up.
// Text that the host hands back is in editortext.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { ChatClient } from "../../host/client.ts";
import { idle, twoMacs } from "./harness.ts";

const say = (text: string) => [{ assistant: { text } }];
const ASK = [
  { dialog: { method: "select", title: "Which folder?", options: ["build", "dist"] }, then: { build: say("build it is."), dist: say("dist it is.") } },
  { dialog: { method: "confirm", title: "Delete it?" }, then: { true: say("Deleted."), false: say("Kept.") } },
];

const answersOf = (x: ChatClient) => x.items.filter((i) => i.kind === "assistant").map((i) => i.text);
const asks = (method: string) => (x: ChatClient) => x.state.dialog?.method === method;

test("both Macs answer a dialog: the first answer counts, the second is refused, and the dialog closes on both", async () => {
  await twoMacs({ name: "two-macs-dialog", scenario: { default: ASK } }, async (h, a, b) => {
    const expected: string[] = [];
    // In the last rounds both answers are on their way at once, so either one can be first.
    for (const order of ["a first", "b first", "at once", "at once", "at once"]) {
      const before = answersOf(a).length;
      await a.req("send", { text: "clean up" });
      await Promise.all([a, b].map((x) => x.waitFor(asks("select"), 5000, "the select")));
      const { id, options } = a.state.dialog;
      assert.equal(b.state.dialog.id, id, "both show the same dialog");
      const answer = (x: ChatClient) => x.req("dialog_answer", { dialog: id, option: options[x === a ? 0 : 1].id });
      const [first, second] = order === "b first" ? [b, a] : [a, b];
      const one = answer(first);
      if (order !== "at once") await one;
      const results = await Promise.allSettled([one, answer(second)]);
      const refused = results.filter((r) => r.status === "rejected");
      assert.equal(refused.length, 1, `${order}: one answer is refused`);
      assert.match(String(refused[0]!.reason), /no longer open/);
      const winner = results[0]!.status === "fulfilled" ? first : second;
      if (order !== "at once") assert.equal(winner, first, order);
      const picked = winner === a ? "build" : "dist";

      await Promise.all([a, b].map((x) => x.waitFor(asks("confirm"), 5000, "the confirm")));
      await second.req("dialog_answer", { dialog: second.state.dialog.id, confirmed: false });
      await Promise.all([a, b].map((x) => x.waitFor((c) => idle(c) && c.state.dialog === null && answersOf(c).length === before + 2, 5000, "the end of the run")));
      assert.deepEqual(answersOf(b).slice(before), [`${picked} it is.`, "Kept."], order);
      assert.deepEqual(b.items, a.items);
      expected.push(picked, "false");
    }
    const sent = h.piCommands().filter((x) => x.type === "extension_ui_response");
    assert.deepEqual(sent.map((x) => String(x.value ?? x.confirmed)), expected, "Pi gets one answer to each dialog");
  });
});

test("one Mac switches the model or the thinking level: the other one shows it", async () => {
  await twoMacs({ name: "two-macs-model" }, async (_h, a, b) => {
    for (const [from, to, modelId, level] of [[a, b, "claude-sonnet-5", "high"], [b, a, "claude-haiku-4-5", "low"]] as const) {
      await from.req("set_model", { provider: "anthropic", modelId });
      await to.waitFor((x) => x.state.model.id === modelId, 2000, modelId);
      await from.req("set_thinking", { level });
      await to.waitFor((x) => x.state.thinking === level, 2000, level);
      assert.deepEqual([to.state.model, to.state.thinkingLevels], [from.state.model, from.state.thinkingLevels]);
    }
  });
});

test("one Mac loses its network during a run: the other one goes on, and the first catches up when it is back", async () => {
  await twoMacs({ name: "two-macs-network", scenario: { default: ASK } }, async (h, a, b) => {
    await a.req("send", { text: "clean up" });
    await a.waitFor(asks("select"), 5000, "the select");
    // No network: nothing arrives at this Mac any more, and the host isn't told.
    a.socket.pause();
    const seen = a.records.length;
    await b.waitFor(asks("select"), 5000, "the select");
    await b.req("dialog_answer", { dialog: b.state.dialog.id, option: b.state.dialog.options[0].id });
    await b.waitFor(asks("confirm"), 5000, "the confirm");
    assert.equal(a.records.length, seen, "the first Mac got nothing");
    const stale = a.state.dialog;

    // It comes back with a new connection, while the run still goes on.
    a.socket.destroy();
    const again = await h.connect("test", { view: "mac-a" });
    assert.equal(again.state.dialog.method, "confirm", "it shows the question that is open now");
    await assert.rejects(again.req("dialog_answer", { dialog: stale.id, option: stale.options[1].id }), /no longer open/);
    await again.req("dialog_answer", { dialog: again.state.dialog.id, confirmed: true });
    await Promise.all([again, b].map((x) => x.waitFor((c) => idle(c) && answersOf(c).length === 2, 5000, "the end of the run")));
    assert.deepEqual(answersOf(b), ["build it is.", "Deleted."]);
    assert.deepEqual(again.items, b.items);
    assert.deepEqual(again.state, b.state);
    assert.deepEqual(again.seqErrors, []);
  });
});
