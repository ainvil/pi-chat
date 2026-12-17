// The herdr-chat-lock extension, as it runs in the person's own Pi. It holds the lock of the session that
// Pi has open. It cancels a /resume into a session that a chat or another Pi has open. When Pi starts on such
// a session, it asks whether to quit, and it warns at each run if the person stays. It also tells a chat which
// session its hand-off's TUI ended on. It runs here with a stand-in for Pi's ExtensionAPI.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { LOCK_EXTENSION, sleep } from "./harness.ts";
import { lockPath, processStamp, readLock } from "../../host/registry.ts";
import type { LockInfo } from "../../host/registry.ts";

type Handler = (event: unknown, ctx: unknown) => unknown;

/** The extension's handlers in a Pi with this environment. The environment stays set until the test ends. */
async function load(t: TestContext, env: { HERDR_CHAT_HOST?: string; HERDR_CHAT_HANDOFF?: string; HC_TERMINAL_ID?: string } = {}): Promise<Record<string, Handler>> {
  for (const k of ["HERDR_CHAT_HOST", "HERDR_CHAT_HANDOFF", "HC_TERMINAL_ID"] as const) {
    const was = process.env[k];
    const set = (v: string | undefined) => void (v === undefined ? delete process.env[k] : (process.env[k] = v));
    set(env[k]);
    t.after(() => set(was));
  }
  const handlers: Record<string, Handler> = {};
  const mod = await import(LOCK_EXTENSION); // a variable: tsc can't resolve the extension's Pi type imports (Pi isn't a dependency here)
  mod.default({ on: (name: string, fn: Handler) => (handlers[name] = fn) });
  return handlers;
}

/** A session file, and its lock as a chat's host with this pid writes it: herdr-chat's host, or ours. */
function session(): { file: string; lock: (pid: number, own?: Partial<LockInfo>) => void } {
  const file = join(mkdtempSync(join(tmpdir(), "herdr-chat-ext-")), "s.jsonl");
  return { file, lock: (pid, own) => writeFileSync(`${file}.herdr-chat.lock`, JSON.stringify({ pid, chat: "c-1", terminal: "t3", startedAt: Date.now(), ...own })) };
}

/** What Pi hands to a handler while it has `file` open: Pi with this UI, or without one. */
const ctxFor = (file: string | undefined, ui?: object) => ({ hasUI: !!ui, ui, sessionManager: { getSessionFile: () => file } });

test("lock extension: while Pi has a session open, it holds the session's lock, also through a /reload; it lets go when it opens another session or ends", async (t) => {
  const pi = await load(t, { HC_TERMINAL_ID: "t44" });
  const a = session().file, b = session().file;
  const holders = () => [readLock(a)?.pid, readLock(b)?.pid];
  pi.session_start!({ reason: "startup" }, ctxFor(a));
  assert.deepEqual({ ...readLock(a), startedAt: 0 }, { pid: process.pid, chat: null, terminal: "t44", startedAt: 0, stamp: processStamp(process.pid) });
  pi.session_shutdown!({ reason: "reload" }, ctxFor(a));
  assert.deepEqual(holders(), [process.pid, undefined], "in the middle of a /reload");
  pi.session_start!({ reason: "reload" }, ctxFor(a));
  pi.session_shutdown!({ reason: "resume" }, ctxFor(a));
  pi.session_start!({ reason: "resume" }, ctxFor(b));
  assert.deepEqual(holders(), [undefined, process.pid], "after a /resume");
  pi.session_shutdown!({ reason: "quit" }, ctxFor(b));
  assert.deepEqual(holders(), [undefined, undefined]);
  for (const name of ["session_start", "agent_start", "session_shutdown"]) pi[name]!({}, ctxFor(undefined)); // --no-session
});

test("lock extension: Pi creates a new session's folder with the first message, and the lock doesn't create it sooner", async (t) => {
  const pi = await load(t);
  const file = join(dirname(session().file), "new-folder", "s.jsonl");
  pi.session_start!({ reason: "startup" }, ctxFor(file));
  assert.equal(existsSync(dirname(file)), false);
  pi.agent_start!({}, ctxFor(file));
  assert.equal(readLock(file)?.pid, process.pid);
});

test("lock extension: Pi that stays open beside a chat leaves the chat its lock and warns at each run; it takes the lock at the first run after the chat has closed", async (t) => {
  const pi = await load(t);
  const { file, lock } = session();
  const notes: string[] = [];
  const ctx = ctxFor(file, { confirm: async () => false, notify: (m: string) => notes.push(m) });
  lock(process.ppid);
  pi.session_start!({ reason: "startup" }, ctx);
  await sleep(20);
  pi.agent_start!({}, ctx);
  const warning = "Session also open in a Herdr chat (terminal t3): don't send messages from both.";
  assert.deepEqual(notes, [warning, warning], "once it stays, and at the run");
  pi.session_shutdown!({ reason: "quit" }, ctx);
  assert.equal(readLock(file)?.pid, process.ppid);
  lock(spawnSync("true").pid);
  pi.agent_start!({}, ctx);
  assert.equal(readLock(file)?.pid, process.pid);
  assert.equal(notes.length, 2, "nobody else has the session now");
});

test("lock extension: without a UI (`pi -p`), a session that another process has open is an error, which Pi shows", async (t) => {
  const pi = await load(t);
  const { file, lock } = session();
  lock(process.ppid);
  assert.throws(() => pi.session_start!({ reason: "startup" }, ctxFor(file)), {
    message: "This session is open in a Herdr chat (terminal t3). Two Pi processes writing one session file corrupt it.",
  });
});

test("lock extension: a dead chat's lock is stale, even if its pid belongs to another process now", async (t) => {
  const pi = await load(t);
  const { file, lock } = session();
  lock(process.ppid, { stamp: "Thu Jan  1 00:00:00 1970" });
  assert.equal(await pi.session_before_switch!({ reason: "resume", targetSessionFile: file }, ctxFor(undefined)), undefined);
  pi.session_start!({ reason: "resume" }, ctxFor(file));
  assert.equal(readLock(file)?.pid, process.pid);
});

test("lock extension: a lock that can't be written is an error, which Pi shows", async (t) => {
  const pi = await load(t);
  const { file } = session();
  mkdirSync(lockPath(file));
  assert.throws(() => pi.session_start!({ reason: "startup" }, ctxFor(file)), /EISDIR|EEXIST|ENOTEMPTY|EPERM/);
});

test("lock extension: a session that another Pi has open: the messages name that Pi, not a chat", async (t) => {
  const pi = await load(t);
  const { file, lock } = session();
  lock(process.ppid, { chat: null, terminal: "t7" });
  const shown: string[] = [];
  const ui = { confirm: async (title: string, m: string) => (shown.push(`${title}: ${m}`), false), notify: (m: string) => shown.push(m) };
  assert.deepEqual(await pi.session_before_switch!({ reason: "resume", targetSessionFile: file }, { hasUI: true, ui }), { cancel: true });
  pi.session_start!({ reason: "startup" }, ctxFor(file, ui));
  await sleep(20);
  assert.deepEqual(shown, [
    `That session is open in another Pi (terminal t7, pid ${process.ppid}). Quit it there before resuming it here.`,
    `This session is already open: It is open in another Pi (terminal t7, pid ${process.ppid}). Two Pi processes writing one session file corrupt it. Quit this Pi?`,
    `Session also open in another Pi (terminal t7, pid ${process.ppid}): don't send messages from both.`,
  ]);
});

test("lock extension: /resume into a session that a chat has open is cancelled and says why; a lock whose host is gone doesn't count", async (t) => {
  const pi = await load(t);
  const { file, lock } = session();
  const notes: string[] = [];
  const resume = () => pi.session_before_switch!({ reason: "resume", targetSessionFile: file }, { hasUI: true, ui: { notify: (m: string) => notes.push(m) } });
  assert.equal(await resume(), undefined, "no lock");
  lock(process.ppid);
  assert.deepEqual(await resume(), { cancel: true });
  assert.match(notes.join(), /open in a Herdr chat \(terminal t3\)/);
  lock(spawnSync("true").pid);
  assert.equal(await resume(), undefined, "its host is gone");
});

test("lock extension: when Pi opens a session that a chat has open, it asks whether to quit; yes quits Pi, and no only warns", async (t) => {
  const pi = await load(t);
  const { file, lock } = session();
  const asked: string[] = [], notes: string[] = [];
  let quits = 0;
  const open = async (answer: boolean) => {
    pi.session_start!({ reason: "startup" }, {
      hasUI: true, shutdown: () => quits++, sessionManager: { getSessionFile: () => file },
      ui: { confirm: async (_title: string, m: string) => (asked.push(m), answer), notify: (m: string) => notes.push(m) },
    });
    await sleep(20); // the extension doesn't make Pi wait for the answer
  };
  await open(true);
  assert.equal(asked.length, 0, "no lock: nothing to ask");
  lock(process.ppid);
  await open(true);
  assert.match(asked.join(), /open in a Herdr chat \(terminal t3\)/);
  assert.deepEqual([quits, notes.length], [1, 0]);
  await open(false);
  assert.deepEqual([quits, notes.length], [1, 1]);
});

test("lock extension: in a hand-off's TUI, it reports each session that the TUI opens (at the start, then after a switch) to the chat", async (t) => {
  const report = join(mkdtempSync(join(tmpdir(), "herdr-chat-ext-")), "handoff", "c-1.json");
  const pi = await load(t, { HERDR_CHAT_HANDOFF: report });
  for (const file of ["/s/first.jsonl", "/s/after-resume.jsonl"]) {
    pi.session_start!({ reason: "startup" }, ctxFor(file));
    const r = JSON.parse(readFileSync(report, "utf8"));
    assert.deepEqual([r.sessionFile, r.pid], [file, process.pid]);
  }
});

test("lock extension: it stays out of a chat host's own Pi (HERDR_CHAT_HOST=1)", async (t) => {
  assert.deepEqual(await load(t, { HERDR_CHAT_HOST: "1" }), {});
});
