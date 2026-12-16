// The herdr-chat-lock extension, as it runs in the person's own Pi. It cancels a /resume into a session
// that a chat has open. When Pi starts on such a session, it asks whether to quit. It also tells a chat
// which session its hand-off's TUI ended on. It runs here with a stand-in for Pi's ExtensionAPI.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { lockPath } from "../../host/registry.ts";
import { ROOT, sleep } from "./harness.ts";

// A variable path: tsc doesn't resolve the extension's Pi type imports (Pi isn't a dependency here).
const EXT = join(ROOT, "extension", "herdr-chat-lock.ts");

type Handler = (event: unknown, ctx: unknown) => unknown;

/** The extension's handlers in a Pi with this environment. The environment stays set until the test ends. */
async function load(t: TestContext, env: { HERDR_CHAT_HOST?: string; HERDR_CHAT_HANDOFF?: string } = {}): Promise<Record<string, Handler>> {
  for (const k of ["HERDR_CHAT_HOST", "HERDR_CHAT_HANDOFF"] as const) {
    const was = process.env[k];
    const set = (v: string | undefined) => void (v === undefined ? delete process.env[k] : (process.env[k] = v));
    set(env[k]);
    t.after(() => set(was));
  }
  const handlers: Record<string, Handler> = {};
  const mod = await import(EXT);
  mod.default({ on: (name: string, fn: Handler) => (handlers[name] = fn) });
  return handlers;
}

/** A session file, and its lock as a chat's host with this pid writes it. */
function session(): { file: string; lock: (pid: number) => void } {
  const file = join(mkdtempSync(join(tmpdir(), "herdr-chat-ext-")), "s.jsonl");
  return { file, lock: (pid) => writeFileSync(lockPath(file), JSON.stringify({ pid, chat: "c-1", terminal: "t3", startedAt: Date.now() })) };
}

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
    pi.session_start!({ reason: "startup" }, { hasUI: false, sessionManager: { getSessionFile: () => file } });
    const r = JSON.parse(readFileSync(report, "utf8"));
    assert.deepEqual([r.sessionFile, r.pid], [file, process.pid]);
  }
});

test("lock extension: it stays out of a chat host's own Pi (HERDR_CHAT_HOST=1)", async (t) => {
  assert.deepEqual(await load(t, { HERDR_CHAT_HOST: "1" }), {});
});
