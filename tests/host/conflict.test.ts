// One live host per session: a session whose lock another live process holds is
// not opened; take_over moves it from another chat.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, writeFileSync, rmSync, realpathSync, mkdtempSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { startHost, idle, sleep, piSession, text, Host } from "./harness.ts";
import { readLock, lockPath, writeRegistry } from "../../host/registry.ts";

const answered = (text: string) => (x: any) => idle(x) && x.items.some((i: any) => i.kind === "assistant" && i.text === `ok: ${text}`);

test("conflict: a second chat on a session is refused; take_over closes the first chat and opens it", async () => {
  const a = await startHost({ name: "cf-a", chat: "c-a", speed: 4 });
  let b: Host | null = null;
  try {
    await a.client.waitFor(idle, 10_000);
    await a.client.req("send", { text: "from chat A" });
    await a.client.waitFor(answered("from chat A"), 5000);
    const file = a.client.state.sessionFile;

    b = await new Host({ name: "cf-b", dir: a.dir, chat: "c-b", session: file, speed: 4 }).start();
    const c = b.client;
    await c.waitFor((x) => x.state.phase === "conflict", 10_000, "conflict");
    assert.deepEqual(c.state.conflict, { chat: "c-a", terminal: null, pid: a.proc.pid });
    assert.equal(c.state.sessionFile, file);
    assert.equal(readLock(file)!.chat, "c-a", "chat A keeps the session");
    await assert.rejects(c.req("send", { text: "from chat B" }), /open in another chat\. Go to that chat, or use take_over/);
    await assert.rejects(c.req("handoff"), /take_over/);
    await c.req("resume"); // still held: resume re-checks and stays in conflict
    assert.equal(c.state.phase, "conflict");
    assert.equal(c.items.filter((i) => i.kind === "notice" && /open in another chat/.test(i.text)).length, 1, "one notice, not one per retry");

    await c.req("take_over");
    assert.equal(await Promise.race([a.exited, sleep(5000).then(() => "timeout")]), 0, "chat A's host shut down cleanly");
    assert.equal(a.client.bye?.reason, "shutdown");
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.text === "ok: from chat A"), 10_000, "chat B has the session's history");
    assert.equal(c.state.conflict, null);
    assert.equal(readLock(file)!.chat, "c-b");
    await c.req("send", { text: "from chat B" });
    await c.waitFor(answered("from chat B"), 5000);
    b.artifact("conflict-take-over");
  } finally {
    await b?.stop();
    await a.stop();
  }
});

test("conflict: take_over twice: one Pi opens the session, after the first chat's Pi has exited", async () => {
  const a = await startHost({ name: "cf-twice-a", chat: "c-a", speed: 4, scenario: { exitDelayMs: 100 } });
  let b: Host | null = null;
  try {
    await a.client.waitFor(idle, 10_000);
    const file = a.client.state.sessionFile;
    b = await new Host({ name: "cf-twice-b", dir: a.dir, chat: "c-b", session: file, speed: 4 }).start();
    const c = b.client;
    await c.waitFor((x) => x.state.phase === "conflict", 10_000, "conflict");
    await Promise.all(b.atOnce(() => [c.req("take_over"), c.req("take_over")]));
    assert.equal(c.state.phase, "idle");
    assert.equal(c.state.sessionFile, file);
    assert.deepEqual(b.piLives, ["_start", "_exit", "_start"], "chat A's Pi, then chat B's (the two share a log)");
    b.artifact("conflict-take-over-twice");
  } finally {
    await b?.stop();
    await a.stop();
  }
});

test("conflict: take_over, then switch_session into another held session: the chat stays on that session, and the next take_over is for it", async () => {
  const a = await startHost({ name: "cf-moved-a", chat: "c-a", speed: 4 });
  let b: Host | null = null;
  try {
    await a.client.waitFor(idle, 10_000);
    const file = a.client.state.sessionFile;
    b = await new Host({ name: "cf-moved-b", dir: a.dir, chat: "c-b", session: file, speed: 4 }).start();
    const c = b.client;
    await c.waitFor((x) => x.state.phase === "conflict", 10_000, "conflict");
    const held = join(dirname(file), "held.jsonl");
    writeFileSync(lockPath(held), JSON.stringify({ pid: process.pid, chat: "c-other", terminal: "t9", startedAt: 1 }));
    await Promise.all(b.atOnce(() => [
      assert.rejects(c.req("take_over"), /Another request moved this chat to another session/),
      c.req("switch_session", { path: held }),
      assert.rejects(c.req("take_over"), /Can't reach the other chat \(terminal t9\)/),
    ]));
    assert.equal(c.state.phase, "conflict");
    assert.equal(c.state.sessionFile, held);
    assert.deepEqual(b.piLives, ["_start", "_exit"], "only chat A's Pi ran");
    b.artifact("conflict-take-over-moved");
  } finally {
    await b?.stop();
    await a.stop();
  }
});

test("conflict: take_over from a host that is ending already: Pi opens the session once that host is gone", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pich-cf-ending-")));
  const session = join(dir, "sessions", "chat.jsonl");
  mkdirSync(dirname(session));
  piSession(session, join(dir, "cwd"), "2026-01-01T00:00:00.000Z", [text("user", "from the other chat")]);
  const other = spawn("sleep", ["60"]);
  writeFileSync(lockPath(session), JSON.stringify({ pid: other.pid, chat: "c-other", terminal: "t9", startedAt: 1 }));
  // The entry as a host leaves it when it ends: without pid and port.
  writeRegistry(join(dir, "state"), { v: 1, chat: "c-other", pid: null, port: null, wsPort: null, token: "x", cwd: dir, sessionFile: session, terminal: "t9", agentVersion: null });
  const h = await startHost({ name: "cf-ending", dir, session });
  try {
    const c = h.client;
    await c.waitFor((x) => x.state.phase === "conflict", 10_000, "conflict");
    const taken = c.req("take_over");
    assert.equal(await Promise.race([taken, sleep(300).then(() => "waits")]), "waits");
    other.kill();
    await taken;
    assert.equal(c.state.phase, "idle");
    assert.deepEqual(c.items.filter((i) => i.kind === "user").map((i) => i.text), ["from the other chat"]);
    h.artifact("conflict-take-over-ending");
  } finally {
    other.kill();
    await h.stop();
  }
});

test("conflict: Pi doesn't start on new_session, or on switch_session into a free session: the request fails with the reason", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pich-cf-start-")));
  const held = join(dir, "held.jsonl");
  writeFileSync(lockPath(held), JSON.stringify({ pid: process.pid, chat: "c-other", terminal: "t9", startedAt: 1 }));
  const pi = join(dir, "pi");
  writeFileSync(pi, "#!/bin/sh\necho 'Error: no model' >&2\nexit 2\n", { mode: 0o755 });
  for (const [op, args] of [["new_session", {}], ["switch_session", { path: join(dir, "free.jsonl") }]] as const) {
    const h = await startHost({ name: "cf-start", dir, pi, session: held });
    try {
      await h.client.waitFor((x) => x.state.phase === "conflict", 10_000, "conflict");
      await assert.rejects(h.client.req(op, args), /^Error: Pi failed to start \(code 2\): Error: no model$/);
    } finally {
      await h.stop();
    }
  }
});

test("conflict: /reload or /tui right after switch_session into a held session: the later request wins, and the first one fails with a message that says so", async () => {
  const h = await startHost({ name: "cf-reload", speed: 4, scenario: { exitDelayMs: 100 } });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    const own = c.state.sessionFile;
    const held = join(dirname(own), "held.jsonl");
    writeFileSync(lockPath(held), JSON.stringify({ pid: process.pid, chat: "c-other", terminal: "t9", startedAt: 1 }));
    const replaced = () => assert.rejects(c.req("switch_session", { path: held }), /Another request replaced this one while Pi was stopping/);
    await Promise.all(h.atOnce(() => [replaced(), c.req("send", { text: "/reload" })]));
    assert.equal(c.state.phase, "idle");
    assert.equal(c.state.sessionFile, own);
    assert.equal(readLock(own)!.chat, "c-test");
    assert.deepEqual(h.piLives, ["_start", "_exit", "_start"]);

    await Promise.all(h.atOnce(() => [replaced(), c.req("handoff")]));
    assert.equal(c.state.phase, "handoff");
    assert.equal(c.state.sessionFile, own);
    assert.equal(readLock(own), null, "free for the terminal UI");
    assert.deepEqual(h.piLives, ["_start", "_exit", "_start", "_exit"]);
    h.artifact("conflict-switch-overlap");
  } finally {
    await h.stop();
  }
});

test("conflict: switch_session into another chat's session is refused; new_session leaves the conflict", async () => {
  const a = await startHost({ name: "cf-sw-a", chat: "c-a", speed: 4 });
  let b: Host | null = null;
  try {
    await a.client.waitFor(idle, 10_000);
    await a.client.req("send", { text: "A's turn" });
    await a.client.waitFor(answered("A's turn"), 5000);
    const fileA = a.client.state.sessionFile;
    b = await new Host({ name: "cf-sw-b", dir: a.dir, chat: "c-b", speed: 4 }).start();
    const c = b.client;
    await c.waitFor(idle, 10_000);
    await c.req("send", { text: "B's turn" });
    await c.waitFor(answered("B's turn"), 5000);
    const fileB = c.state.sessionFile;

    await c.req("switch_session", { path: fileA });
    assert.equal(c.state.phase, "conflict");
    assert.deepEqual(c.state.conflict, { chat: "c-a", terminal: null, pid: a.proc.pid });
    assert.deepEqual(c.items.filter((i) => i.kind !== "notice"), [], "B's old timeline is gone, A's isn't shown");
    assert.equal(readLock(fileA)!.chat, "c-a");
    assert.equal(readLock(fileB), null, "B let go of its own session");

    await c.req("new_session");
    await c.waitFor(idle, 10_000);
    assert.equal(c.state.conflict, null);
    await c.req("send", { text: "fresh" });
    await c.waitFor(answered("fresh"), 5000);
    assert.notEqual(c.state.sessionFile, fileA);
    assert.equal(a.client.state.phase, "idle", "chat A is untouched");
    b.artifact("conflict-switch-session");
  } finally {
    await b?.stop();
    await a.stop();
  }
});

test("conflict: a lock naming the holder's terminal is refused with it; Pi opens the session once the holder lets go", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pich-cf-lock-")));
  const session = join(dir, "sessions", "chat.jsonl");
  mkdirSync(join(dir, "sessions"), { recursive: true });
  // Another live chat (this test process) holds the lock, from terminal t9. The host of herdr-chat writes the same file.
  writeFileSync(`${session}.herdr-chat.lock`, JSON.stringify({ pid: process.pid, chat: "c-other", terminal: "t9", startedAt: 1 }));
  const h = await startHost({ name: "cf-lock", dir, speed: 4, session });
  try {
    const c = h.client;
    await c.waitFor((x) => x.state.phase === "conflict", 10_000, "conflict");
    assert.deepEqual(c.state.conflict, { chat: "c-other", terminal: "t9", pid: process.pid });
    assert.equal(h.piCommands().length, 0, "Pi never started");
    await assert.rejects(c.req("send", { text: "hi" }), /open in another chat \(terminal t9\)\. Go to that chat, or use take_over/);
    rmSync(lockPath(session)); // the other chat closed
    await c.req("resume");
    await c.waitFor(idle, 10_000);
    assert.equal(c.state.conflict, null);
    assert.equal(readLock(session)!.chat, "c-test", "the host holds it now");
    await c.req("send", { text: "after the holder left" });
    await c.waitFor(answered("after the holder left"), 5000);
    h.artifact("conflict-lock-released");
  } finally {
    await h.stop();
  }
});

test("conflict: a lock that doesn't name a chat is held outside any chat: take_over can't end its holder, and works once it is gone", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pich-cf-outside-")));
  const session = join(dir, "sessions", "chat.jsonl");
  mkdirSync(join(dir, "sessions"), { recursive: true });
  const holder = spawn("sleep", ["60"]);
  writeFileSync(lockPath(session), JSON.stringify({ pid: holder.pid, startedAt: 1 }));
  const h = await startHost({ name: "cf-outside", dir, speed: 4, session });
  try {
    const c = h.client;
    await c.waitFor((x) => x.state.phase === "conflict", 10_000, "conflict");
    assert.deepEqual(c.state.conflict, { chat: null, terminal: null, pid: holder.pid });
    const quitThere = new RegExp(`open in Pi outside a chat \\(pid ${holder.pid}\\)\\. Quit it there, then use resume\\.`);
    await assert.rejects(c.req("send", { text: "hi" }), quitThere);
    await assert.rejects(c.req("take_over"), quitThere);
    assert.equal(c.state.phase, "conflict");
    assert.equal(h.piCommands().length, 0, "Pi never started");
    holder.kill("SIGKILL");
    await once(holder, "exit");
    await c.req("take_over");
    await c.waitFor(idle, 10_000, "the session opens");
    assert.equal(c.state.conflict, null);
    h.artifact("conflict-outside");
  } finally {
    holder.kill("SIGKILL");
    await h.stop();
  }
});
