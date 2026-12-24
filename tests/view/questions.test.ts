// A question that the model asked with `ask_user`: once it is over, it stays in the conversation with its answer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { answer, openChat, tool, user } from "./harness.ts";

const QUESTION = "Which branch should I build?";
const asked = (more = {}) => tool("", { name: "ask_user", title: `ask_user ${QUESTION}`, args: JSON.stringify({ question: QUESTION }), detail: { type: "generic", tool: "ask_user" }, ...more });

for (const [what, reply, shown] of [
  ["a chosen option", "main", /Ran 2 commands.*Which branch should I build\? main .*Ran 2 commands/],
  ["a typed answer", "the one\nfrom *yesterday*", /Ran 2 commands.*Which branch should I build\? the one\s+from \*yesterday\* .*Ran 2 commands/],
  ["a skipped question", null, /Ran 2 commands.*Which branch should I build\? Skipped .*Ran 2 commands/],
] as const) {
  test(`questions: ${what} stays in view between the tool calls around it`, async () => {
    const call = asked({ detail: { type: "question", question: QUESTION, answer: reply } });
    const chat = await openChat({ items: [user("go"), tool("ls"), tool("pwd"), call, tool("make"), tool("make test"), answer("Done.")] });
    assert.match(chat.text, shown);
    assert.doesNotMatch(chat.text, /ask_user|make test/, "the groups around it are closed, and don't count it");
    assert.equal(chat.marks("x"), 0);
  });
}

test("questions: while one is open, only the dialog shows it", async () => {
  const call = asked({ status: "pending" });
  const chat = await openChat({ items: [user("go"), tool("ls"), call], state: { phase: "working" } });
  assert.doesNotMatch(chat.text, /Which branch/);
  const dialog = { id: "d1", method: "select" as const, title: `Choose an option\n${QUESTION}`, options: [{ id: "0", text: "main" }] };
  await chat.host.patch({ state: { dialog }, upsert: [{ ...call, status: "running" }] });
  assert.equal(chat.text.split(QUESTION).length - 1, 1);
  await chat.host.patch({ state: { dialog: null }, upsert: [{ ...call, status: "done", detail: { type: "question", question: QUESTION, answer: "main" } }] });
  assert.match(chat.text, /Which branch should I build\? main/);
});

test("questions: a call that failed, and another extension's ask_user, keep the card of any tool", async () => {
  const failed = asked({ status: "error", output: "Give each option a distinct label." });
  const chat = await openChat({ items: [user("go"), tool("ls"), failed, answer("Hm."), asked({ output: "42" }), answer("Done.")] });
  assert.match(chat.text, /Ran 1 command · used ask_user.*ask_user Which branch.*Hm\..*ask_user Which branch.*Done\./);
  assert.equal(chat.marks("x"), 2, "the group and the failed call");
});
