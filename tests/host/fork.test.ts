// /fork, done with Pi's `fork`: `fork_points` lists the person's messages (newest
// first, as typed), and `fork {point}` moves the chat to a new session holding
// what came before that message, with the message back for the composer.
//
// What could go wrong: the fork keeps the chosen message or drops the one
// before it; the original session changes; the chat stays on the old session
// (its file, lock or timeline); a skill comes back as Pi's expanded text; the
// next prompt goes to the old session.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { idle, startHost } from "./harness.ts";

const users = (c: any) => c.items.filter((i: any) => i.kind === "user").map((i: any) => i.text);
const answers = (c: any) => c.items.filter((i: any) => i.kind === "assistant" && !i.streaming).length;

async function chat(c: any, prompts: string[]): Promise<void> {
  for (const text of prompts) {
    const n = answers(c);
    await c.req("send", { text });
    await c.waitFor((x: any) => idle(x) && answers(x) > n, 15_000, `the answer to "${text}"`);
  }
}

test("pi: fork before the second message: a new session with the first; the message (a skill, as typed) back; the old session kept", async () => {
  const skill = '<skill name="diagnose" location="/skills/diagnose/SKILL.md">\nReproduce first.\n</skill>\n\n$1';
  const h = await startHost({ name: "fork-pi", speed: 4, scenario: { expandPrompts: { "^/skill:diagnose (.*)$": skill }, default: [{ assistant: { text: "ok" } }] } });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000, "started");
    await chat(c, ["first", "/skill:diagnose the crash", "third"]);
    const before = c.state.sessionFile;
    const original = readFileSync(before, "utf8");
    const { points } = await c.req("fork_points", {});
    assert.deepEqual(points.map((p: any) => p.text), ["third", "/skill:diagnose the crash", "first"], "newest first, the skill as typed");

    const r = await c.req("fork", { point: points[1].id });
    assert.equal(r.text, "/skill:diagnose the crash");
    assert.notEqual(c.state.sessionFile, before, "on a new session");
    await c.waitFor((x) => users(x).length === 1, 5000, "the timeline rebuilt");
    assert.deepEqual(users(c), ["first"]);
    assert.equal(readFileSync(before, "utf8"), original, "the original session is untouched");

    await chat(c, ["second, again"]);
    assert.deepEqual(users(c), ["first", "second, again"]);
    assert.match(readFileSync(c.state.sessionFile, "utf8"), /second, again/);
    assert.doesNotMatch(readFileSync(before, "utf8"), /second, again/, "the next prompt went to the fork");
    assert.ok(c.state.commands.some((x: any) => x.name === "fork" && x.handler === "client" && !x.input), "/fork is the chat's own (no terminal)");
    h.artifact("fork-pi");
  } finally {
    await h.stop();
  }
});

test("pi: an extension that cancels the fork leaves the chat where it was", async () => {
  const h = await startHost({ name: "fork-pi-cancel", speed: 4, scenario: { cancelFork: true, default: [{ assistant: { text: "ok" } }] } });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000, "started");
    await chat(c, ["first", "second"]);
    const before = c.state.sessionFile;
    const { points } = await c.req("fork_points", {});
    await assert.rejects(c.req("fork", { point: points[0].id }), /cancelled the fork/);
    assert.equal(c.state.sessionFile, before);
    assert.deepEqual(users(c), ["first", "second"]);
  } finally {
    await h.stop();
  }
});
