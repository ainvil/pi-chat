// The fake answers a prompt in the same order as the real Pi: when the prompt's
// echo comes against the turn's start and the first answer. The check reads a
// real recording in tests/fixtures and a live run of the fake, so a fake that
// drifts from the recording fails here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { FIXTURES, FAKE_PI } from "./harness.ts";

type Rec = Record<string, any>;
/** A record with when it arrived, ms after the prompt. */
type Timed = { t: number; rec: Rec };

/** Runs a fake on stdio: `send` writes one JSON line; `until` collects what it printed after the last send until `done`. */
function run(cmd: string, args: string[], env: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "pich-fidelity-"));
  const p = spawn(process.execPath, [cmd, ...args], { cwd: dir, env: { ...process.env, ...env, HOME: dir }, stdio: ["pipe", "pipe", "inherit"] });
  let buf = "";
  let t0 = Date.now();
  const recs: Timed[] = [];
  let wake: (() => void) | null = null;
  p.stdout!.on("data", (d) => {
    buf += d.toString("utf8");
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      try {
        recs.push({ t: Date.now() - t0, rec: JSON.parse(line) });
      } catch {}
      wake?.();
    }
  });
  return {
    dir,
    send(rec: Rec) {
      t0 = Date.now();
      recs.length = 0;
      p.stdin!.write(JSON.stringify(rec) + "\n");
    },
    async until(done: (r: Rec) => boolean, ms = 10_000): Promise<Timed[]> {
      const end = Date.now() + ms;
      while (!recs.some((x) => done(x.rec))) {
        if (Date.now() > end) throw new Error(`fake ${cmd}: timed out; got ${recs.map((x) => x.rec.type ?? x.rec.method).join(",")}`);
        await new Promise<void>((r) => {
          wake = r;
          setTimeout(r, 50);
        });
      }
      return [...recs];
    },
    stop: () => p.kill("SIGKILL"),
  };
}

const lines = (file: string): Rec[] => readFileSync(join(FIXTURES, file), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));

/** The records after the first prompt sent in a recording, with times relative to it. */
function afterPrompt(recs: Rec[], isPrompt: (r: Rec) => boolean, out: (r: Rec) => Rec | null): Timed[] {
  const i = recs.findIndex(isPrompt);
  assert.ok(i >= 0, "the recording has a prompt");
  const t0 = recs[i]!.t;
  return recs.slice(i + 1).flatMap((r) => {
    const rec = out(r);
    return rec ? [{ t: r.t - t0, rec }] : [];
  });
}

/** The order of the prompt's reply, agent_start, the user echo and the answer's message_start. */
function piShape(recs: Timed[]): string[] {
  const order: string[] = [];
  for (const { rec } of recs) {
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
  const real = piShape(afterPrompt(lines("text-only.jsonl"), (r) => r.dir === "in" && r.rec.type === "prompt", (r) => (r.dir === "out" ? r.rec : null)));
  assert.deepEqual(real, ["reply", "agent_start", "echo", "answer"], "the recording");
  const f = run(FAKE_PI, ["--mode", "rpc", "--session-dir", join(tmpdir(), "pich-fidelity-pi")], {});
  try {
    f.send({ id: "p1", type: "prompt", message: "hello" });
    assert.deepEqual(piShape(await f.until((r) => r.type === "agent_end")), real, "the fake");
  } finally {
    f.stop();
  }
});
