// The messages that wait while Pi works, over the composer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { openChat } from "./harness.ts";
import type { Queue } from "../../host/chat.ts";

const QUEUE: Queue = {
  steering: ["use tabs"], steeringIds: ["m1"], steeringRemovable: [true],
  followUp: ["run the tests", "  the review is done  "], followUpIds: ["m2", null], followUpRemovable: [true, false], followUpFrom: [null, "t7 review"],
};
const opened = (answers = {}) => openChat({ state: { phase: "working", queue: structuredClone(QUEUE) }, answers });

test("waiting messages: two lanes, and who sent the ones from elsewhere", async () => {
  const chat = await opened();
  assert.match(chat.text, /Steer: next turn use tabs Follow-up: after this run · 2 run the tests Report from t7 review the review is done/);
});

test("waiting messages: only one that the host can take back has buttons, to remove it or change its lane", async () => {
  const chat = await opened();
  await chat.click("Move to the follow-ups (after this run)");
  assert.match(chat.text, /Moved to the follow-ups: it goes after this run/);
  await chat.click("Steer with it now (next turn)");
  await chat.click("#queued-remove-steer-0");
  assert.deepEqual(chat.host.requests("queue_move"), [{ message: "m1", to: "followUp" }, { message: "m2", to: "steer" }]);
  assert.deepEqual(chat.host.requests("queue_remove"), [{ message: "m1" }]);
  assert.equal(chat.host.requests("queue_edit").length, 0, "a click on a button doesn't open the row");
  assert.throws(() => chat.screen.click("#queued-remove-followUp-1"));
});

test("waiting messages: one taken back for editing goes to its lane again", async () => {
  const chat = await opened({ queue_edit: { text: "run the tests", images: ["/pics/a.png"] } });
  await chat.type("a draft");
  await chat.click("#queued-followUp-0");
  assert.equal(chat.typed, "a draft\n\nrun the tests");
  assert.match(chat.text, /Editing a follow-up: Enter queues it again/);
  await chat.press("enter");
  assert.deepEqual(chat.host.requests("send"), [{ text: "a draft\n\nrun the tests", images: ["/pics/a.png"], mode: "followUp" }]);
  await chat.type("next");
  await chat.press("enter");
  assert.equal(chat.host.requests("send")[1]!.mode, "auto", "the lane was for that message only");
});
