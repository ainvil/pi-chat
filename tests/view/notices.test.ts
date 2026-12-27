// The notices in the conversation: one with a summary opens to it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { answer, notice, openChat, user } from "./harness.ts";

const compacted = (more = {}) => notice("Compacted the conversation: 150k → 20k tokens.", { level: "info", source: "compaction", ...more });

test("a click on a compaction's notice opens its summary, and another click closes it", async () => {
  const chat = await openChat({ items: [user("go"), answer("Done."), compacted({ summary: "## Goal\n\nFix the parser." })] });
  assert.doesNotMatch(chat.text, /Fix the parser/, "closed at first");
  await chat.click("Compacted the conversation: 150k → 20k tokens.");
  assert.match(chat.text, /20k tokens\. ## Goal Fix the parser\./);
  await chat.click("Compacted the conversation: 150k → 20k tokens.");
  assert.doesNotMatch(chat.text, /Fix the parser/);
});

test("a notice without a summary has nothing to click", async () => {
  const cancelled = compacted({ text: "Compaction cancelled." });
  const chat = await openChat({ items: [user("go"), cancelled] });
  assert.match(chat.text, /Compaction cancelled\./);
  assert.equal(chat.marks("chevron-right"), 0);
  assert.equal(chat.screen.all((el) => el.props.id === `notice-${cancelled.id}`).length, 0);
});
