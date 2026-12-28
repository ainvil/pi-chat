// A question that the model asked with `ask_user` (extension/ask-user/pi-chat-ask-user.ts): what the host makes of its result.
// The results here are made by hand. The test in real-pi.test.ts runs the tool itself.
import { test } from "node:test";
import assert from "node:assert/strict";
import { applyResult, presentTool } from "../../host/tools.ts";

const question = "Which branch?";
const detail = (name: string, details: unknown, isError = false) =>
  applyResult(presentTool(name, { question: "from the arguments" }, "/work").detail, { details }, isError, "text");

test("questions: the result of ask_user gives the question with its answer, or null for a skipped one", () => {
  for (const answer of ["main", null]) assert.deepEqual(detail("ask_user", { question, answer }), { type: "question", question, answer });
});

test("questions: a failed call, another tool, and a result of another shape stay generic", () => {
  const generic = { type: "generic", tool: "ask_user" };
  assert.deepEqual(detail("ask_user", { question, answer: "main" }, true), generic);
  assert.deepEqual(detail("ask_other", { question, answer: "main" }), { type: "generic", tool: "ask_other" });
  for (const details of [undefined, null, {}, { question }, { answer: "main" }, { question, answer: 1 }, { question: 1, answer: null }, "main"]) {
    assert.deepEqual(detail("ask_user", details), generic, JSON.stringify(details));
  }
});
