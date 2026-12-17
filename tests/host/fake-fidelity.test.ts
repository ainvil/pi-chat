// The fake answers a prompt in the same order as the real Pi: when the prompt's
// echo comes against the turn's start and the first answer. The check reads a
// real recording in tests/fixtures and a live run of the fake, so a fake that
// drifts from the recording fails here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { tmpdir } from "node:os";
import { FIXTURES, FAKE_PI } from "./harness.ts";

type Rec = Record<string, any>;

/** The order of the prompt's reply, agent_start, the user echo and the answer's message_start. */
function shape(recs: Rec[]): string[] {
  const order: string[] = [];
  for (const rec of recs) {
    const k = rec.type === "response" && rec.command === "prompt" ? "reply"
      : rec.type === "agent_start" ? "agent_start"
      : rec.type === "message_start" && rec.message?.role === "user" ? "echo"
      : rec.type === "message_start" && rec.message?.role === "assistant" ? "answer"
      : null;
    if (k && !order.includes(k)) order.push(k);
  }
  return order;
}

test("fake-pi: the prompt's echo comes at once, before the answer, as in the real Pi (text-only.jsonl)", async () => {
  const recording: { dir: "in" | "out"; rec: Rec }[] = readFileSync(join(FIXTURES, "text-only.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const prompt = recording.findIndex((r) => r.dir === "in" && r.rec.type === "prompt");
  const real = shape(recording.slice(prompt).filter((r) => r.dir === "out").map((r) => r.rec));
  assert.deepEqual(real, ["reply", "agent_start", "echo", "answer"], "the recording");

  const dir = mkdtempSync(join(tmpdir(), "pich-fidelity-"));
  const pi = spawn(process.execPath, [FAKE_PI, "--mode", "rpc", "--session-dir", join(dir, "sessions")], { cwd: dir, env: { ...process.env, HOME: dir }, stdio: ["pipe", "pipe", "inherit"], timeout: 10_000 });
  const recs: Rec[] = [];
  try {
    pi.stdin.write(JSON.stringify({ id: "p1", type: "prompt", message: "hello" }) + "\n");
    for await (const line of createInterface({ input: pi.stdout })) {
      recs.push(JSON.parse(line));
      if (recs.at(-1)!.type === "agent_end") break;
    }
  } finally {
    pi.kill("SIGKILL");
  }
  assert.deepEqual(shape(recs), real, "the fake");
});
