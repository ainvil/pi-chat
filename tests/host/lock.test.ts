// The session lock under contention (host/registry.ts takeLock), with real processes and no host around it.
// The hosts in conflict.test.ts seldom get to the lock at the same moment.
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

/** The lock that the process `pid` takes. */
const lockOf = (pid: number): LockInfo => ({ pid, chat: `c-${pid}`, terminal: "t1", startedAt: 1, stamp: processStamp(pid) });
/** The lock that an earlier process left, which had the pid `pid` too. */
const staleLock = (pid: number): LockInfo => ({ ...lockOf(pid), stamp: "Thu Jan  1 00:00:00 1970" });
const write = (path: string, l: LockInfo) => writeFileSync(path, JSON.stringify(l) + "\n");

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
  const dead = staleLock(spawnSync("true").pid);
  const left: Record<string, () => void> = {
    "nothing": () => {},
    "the lock of a dead process": () => write(lock, dead),
    "the lock of a dead process whose pid another one has now": () => write(lock, staleLock(process.pid)),
    "an empty lock": () => writeFileSync(lock, ""), // the server lost power
    "a dead process's lock, and that of one that died while it replaced it": () => [lock, `${lock}.next`].forEach((p) => write(p, dead)),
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
      assert.deepEqual(holders, racers.map((r) => (r === winner ? null : winner.pid)), `${round}: the others learn who has it`);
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

test("session lock: a process that is stuck while it replaces a dead one's lock still keeps the others out, and they don't wait for it forever", () => {
  const session = join(realpathSync(mkdtempSync(join(tmpdir(), "pich-lock-stuck-"))), "chat.jsonl");
  const stuck = spawn("sleep", ["60"]);
  try {
    const dead = staleLock(spawnSync("true").pid);
    write(lockPath(session), dead);
    write(`${lockPath(session)}.next`, lockOf(stuck.pid!));
    assert.deepEqual(takeLock(session, "c-mine"), lockOf(stuck.pid!));
    assert.deepEqual(readLock(session), dead);
  } finally {
    stuck.kill("SIGKILL");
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
    throw Object.assign(new Error("EPERM: operation not permitted, link"), { code: "EPERM", syscall: "link" });
  });
  syncBuiltinESMExports(); // registry.ts imports it by name
  try {
    assert.equal(takeLock(session, "c-mine"), null);
    assert.deepEqual(lockWithoutTime(), mine, "a free lock");
    write(lockPath(session), staleLock(spawnSync("true").pid));
    assert.equal(takeLock(session, "c-mine"), null);
    assert.deepEqual(lockWithoutTime(), mine, "a dead process's lock");
    write(lockPath(session), lockOf(living.pid!));
    assert.deepEqual(takeLock(session, "c-mine"), lockOf(living.pid!));
    assert.deepEqual(readLock(session), lockOf(living.pid!), "a live process's lock");
    assert.equal(link.mock.callCount(), 3, "each time, a hard link was tried first");
  } finally {
    link.mock.restore();
    syncBuiltinESMExports();
    living.kill("SIGKILL");
  }
});
