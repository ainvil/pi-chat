// The session lock under contention (host/registry.ts takeLock), with real processes and no host around it.
// The hosts in conflict.test.ts don't start close enough together to race for the lock itself.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs, { mkdtempSync, mkdirSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { basename, dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { ARTIFACTS } from "./harness.ts";
import { lockPath, processStamp, readLock, takeLock } from "../../host/registry.ts";
import type { LockInfo } from "../../host/registry.ts";

const RACER = join(dirname(fileURLToPath(import.meta.url)), "lock-racer.ts");
const CONTENDERS = 8;
const ROUNDS = 25;

/** A contender (lock-racer.ts). Its `ask` sends a line and returns the answer: who has the lock, null if it's this one. */
function racer(session: string) {
  const proc = spawn(process.execPath, [RACER, session], { stdio: ["pipe", "pipe", "inherit"] });
  const answers = createInterface({ input: proc.stdout })[Symbol.asyncIterator]();
  const ask = async (line: string | number): Promise<number | null> => {
    proc.stdin.write(`${line}\n`);
    const answer = await answers.next();
    if (answer.done) throw new Error("a contender ended");
    return JSON.parse(answer.value);
  };
  return { pid: proc.pid!, ask, kill: () => proc.kill("SIGKILL") };
}

test("session lock: of contenders at the same instant, exactly one gets it, whatever an earlier process left", { timeout: 60_000 }, async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pich-lock-")));
  const session = join(dir, "chat.jsonl");
  const lock = lockPath(session);
  const from = (pid: number) => JSON.stringify({ pid, chat: "c-dead", terminal: null, startedAt: 0, stamp: "Thu Jan  1 00:00:00 1970" }) + "\n";
  const dead = from(spawnSync("true").pid);
  const left: Record<string, () => void> = {
    "nothing": () => {},
    "the lock of a dead process": () => writeFileSync(lock, dead),
    "the lock of a dead process whose pid another one has now": () => writeFileSync(lock, from(process.pid)),
    "an empty lock": () => writeFileSync(lock, ""), // the server lost power
    "a dead process's lock, and that of one that died while it replaced it": () => [lock, `${lock}.next`].forEach((p) => writeFileSync(p, dead)),
  };
  const racers = Array.from({ length: CONTENDERS }, () => racer(session));
  const log: unknown[] = [];
  try {
    await Promise.all(racers.map((r) => r.ask("release"))); // they have started
    for (let i = 0; i < ROUNDS; i++) {
      const [what, leave] = Object.entries(left)[i % 5]!;
      const round = `round ${i} (${what})`;
      leave();
      const at = Date.now() + 10;
      const holders = await Promise.all(racers.map((r) => r.ask(at)));
      log.push({ left: what, holders });
      const winners = racers.filter((_, n) => holders[n] === null);
      assert.equal(winners.length, 1, `${round}: exactly one gets the lock: ${JSON.stringify(holders)}`);
      const winner = winners[0]!;
      assert.equal(readLock(session)?.pid, winner.pid, `${round}: the lock names it`);
      // A live process's lock is never taken.
      const late = racers.find((r) => r !== winner)!;
      assert.equal(await late.ask(0), winner.pid, `${round}: a late one learns who has it`);
      assert.deepEqual(readdirSync(dir), [basename(lock)], `${round}: the lock is the only file`);
      await winner.ask("release");
      assert.deepEqual(readdirSync(dir), [], `${round}: and is gone once it's released`);
    }
  } finally {
    mkdirSync(ARTIFACTS, { recursive: true });
    writeFileSync(join(ARTIFACTS, "lock-race.json"), JSON.stringify({ test: "lock-race", contenders: racers.map((r) => r.pid), rounds: log }, null, 2) + "\n");
    for (const r of racers) r.kill();
  }
});

test("session lock: on a file system without hard links, a free lock and a dead process's are taken, and a live one's stays", () => {
  const session = join(realpathSync(mkdtempSync(join(tmpdir(), "pich-lock-nolinks-"))), "chat.jsonl");
  const mine = { chat: "c-mine", terminal: process.env.HC_TERMINAL_ID ?? null, pid: process.pid, stamp: processStamp(process.pid) };
  const lockWithoutTime = () => {
    const { startedAt, ...lock } = readLock(session)!;
    return lock;
  };
  const living = spawn("sleep", ["60"]);
  const link = mock.method(fs, "linkSync", () => {
    throw Object.assign(new Error("EPERM: operation not permitted, link"), { code: "EPERM" });
  });
  syncBuiltinESMExports(); // registry.ts imports it by name
  try {
    assert.equal(takeLock(session, "c-mine"), null);
    assert.deepEqual(lockWithoutTime(), mine, "a free lock");
    writeFileSync(lockPath(session), JSON.stringify({ ...mine, pid: spawnSync("true").pid, chat: "c-dead" }));
    assert.equal(takeLock(session, "c-mine"), null);
    assert.deepEqual(lockWithoutTime(), mine, "a dead process's lock");
    const other: LockInfo = { pid: living.pid!, chat: "c-other", terminal: "t9", startedAt: 1 };
    writeFileSync(lockPath(session), JSON.stringify(other));
    assert.deepEqual(takeLock(session, "c-mine"), other);
    assert.deepEqual(readLock(session), other, "a live process's lock");
    assert.equal(link.mock.callCount(), 3, "each time, a hard link was tried first");
  } finally {
    link.mock.restore();
    syncBuiltinESMExports();
    living.kill("SIGKILL");
  }
});
