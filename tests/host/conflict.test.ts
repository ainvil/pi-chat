// One live host per session: a session whose lock another live process holds, or that
// the host can't lock, is not opened; take_over moves it from another chat.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, copyFileSync, mkdirSync, writeFileSync, rmSync, realpathSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { homedir } from "node:os";
import { pathToFileURL } from "node:url";
import { startHost, startTerminalPi, idle, sleep, piSession, text, Host, FAKE_PI, tempDir } from "./harness.ts";
import { Attachments } from "../../host/attachments.ts";
import { Chat } from "../../host/chat.ts";
import { PiAdapter } from "../../host/providers/pi/adapter.ts";
import { readLock, lockPath, pidAlive, writeRegistry } from "../../host/registry.ts";

const answered = (text: string) => (x: any) => idle(x) && x.items.some((i: any) => i.kind === "assistant" && i.text === `ok: ${text}`);

/** A session without messages, in a new folder. */
function emptySession(folder: string): string {
  mkdirSync(folder);
  const file = join(folder, "chat.jsonl");
  writeFileSync(file, JSON.stringify({ type: "session", version: 3, id: "s", timestamp: new Date().toISOString(), cwd: dirname(folder) }) + "\n");
  return file;
}

/** Of two chats that went for one session at the same moment: the one that opened it, and the one that was refused. */
function openedAndRefused(hosts: Host[]): [Host, Host] {
  const phases = hosts.map((h) => h.client.state.phase);
  assert.deepEqual([...phases].sort(), ["conflict", "idle"], "one chat opened the session, the other one was refused");
  return phases[0] === "idle" ? [hosts[0]!, hosts[1]!] : [hosts[1]!, hosts[0]!];
}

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

test("conflict: take_over after the first chat has left the session: it opens the session, and the first chat keeps running", async () => {
  const a = await startHost({ name: "cf-left-a", chat: "c-a", speed: 4 });
  let b: Host | null = null;
  try {
    await a.client.waitFor(idle, 10_000);
    await a.client.req("send", { text: "from chat A" });
    await a.client.waitFor(answered("from chat A"), 5000);
    const file = a.client.state.sessionFile;

    b = await new Host({ name: "cf-left-b", dir: a.dir, chat: "c-b", session: file, speed: 4 }).start();
    const c = b.client;
    await c.waitFor((x) => x.state.phase === "conflict", 10_000, "conflict");

    await a.client.req("new_session");
    await a.client.waitFor(idle, 10_000);
    assert.notEqual(a.client.state.sessionFile, file);
    const t0 = Date.now();
    while (readLock(file) && Date.now() - t0 < 5000) await sleep(50);
    assert.equal(readLock(file), null, "chat A let go of the session");
    const answer = a.client.req("send", { text: "in A's new session" });

    await c.req("take_over");
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.text === "ok: from chat A"), 10_000, "chat B has the session's history");
    assert.equal(readLock(file)!.chat, "c-b");
    await answer;
    await a.client.waitFor(answered("in A's new session"), 5000);
    assert.equal(a.client.bye, null, "chat A's host is still running");
  } finally {
    await b?.stop();
    await a.stop();
  }
});

test("conflict: an extension's command that moves Pi to another chat's session stops Pi, and the chat is refused", async () => {
  const a = await startHost({ name: "cf-ext-a", chat: "c-a", speed: 4 });
  let b: Host | null = null;
  try {
    await a.client.waitFor(idle, 10_000);
    await a.client.req("send", { text: "from chat A" });
    await a.client.waitFor(answered("from chat A"), 5000);
    const file = a.client.state.sessionFile;

    b = await new Host({ name: "cf-ext-b", dir: a.dir, chat: "c-b", speed: 4, scenario: { extensionCommands: { goto: [{ switchSession: "{args}" }] } } }).start();
    const c = b.client;
    await c.waitFor(idle, 10_000);
    await c.req("send", { text: "from chat B" });
    await c.waitFor(answered("from chat B"), 5000);
    const own = c.state.sessionFile;
    await c.req("send", { text: `/goto ${file}` });
    await c.waitFor((x) => x.state.phase === "conflict", 10_000, "conflict");
    assert.deepEqual(c.state.conflict, { chat: "c-a", terminal: null, pid: a.proc.pid });
    assert.equal(c.state.sessionFile, file);
    assert.deepEqual(c.items.map((i) => [i.kind, i.text]), [["notice", "This session is open in another chat. Go to that chat, or use take_over to move it here."]], "neither session's messages");
    assert.equal(readLock(file)!.chat, "c-a", "chat A keeps the session");
    assert.ok(!readLock(own), "chat B let go of its own session");
    await a.client.req("send", { text: "chat A goes on" });
    await a.client.waitFor(answered("chat A goes on"), 5000);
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
  const dir = realpathSync(tempDir("pich-cf-ending-"));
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
  const dir = realpathSync(tempDir("pich-cf-start-"));
  const held = join(dir, "held.jsonl");
  writeFileSync(lockPath(held), JSON.stringify({ pid: process.pid, chat: "c-other", terminal: "t9", startedAt: 1 }));
  const pi = join(dir, "pi");
  writeFileSync(pi, "#!/bin/sh\necho 'Error: no model' >&2\nexit 2\n", { mode: 0o755 });
  for (const [op, args] of [["new_session", {}], ["switch_session", { path: join(dir, "free.jsonl") }]] as const) {
    const h = await startHost({ name: "cf-start", dir, pi, session: held });
    try {
      await h.client.waitFor((x) => x.state.phase === "conflict", 10_000, "conflict");
      await assert.rejects(h.client.req(op, args), /^Error: Pi failed to start \(code 2\):\nError: no model$/);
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
  const dir = realpathSync(tempDir("pich-cf-lock-"));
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

test("conflict: Pi in a terminal has the session open: the chat says so and doesn't open it; once Pi has quit, resume opens it with Pi's messages", async () => {
  const dir = realpathSync(tempDir("pich-cf-terminal-"));
  const session = join(dir, "sessions", "chat.jsonl");
  const tui = await startTerminalPi({ dir, cwd: dir }, [FAKE_PI, "--session", session]);
  await tui.prompt("first in the TUI");
  const h = await startHost({ name: "cf-terminal", dir, speed: 4, session });
  try {
    const c = h.client;
    await c.waitFor((x) => x.state.phase === "conflict", 10_000, "conflict");
    assert.deepEqual(c.state.conflict, { chat: null, terminal: "t-pi", pid: tui.pi.pid });
    await assert.rejects(c.req("send", { text: "hi" }), new RegExp(`open in Pi outside a chat \\(terminal t-pi, pid ${tui.pi.pid}\\)\\. Quit it there`));
    await tui.prompt("second in the TUI");
    await tui.quit();
    await c.req("resume");
    await c.waitFor(idle, 10_000);
    assert.deepEqual(h.items("user").map((i) => i.text), ["first in the TUI", "second in the TUI"]);
    assert.equal(readLock(session)!.chat, "c-test");
    h.artifact("conflict-terminal");
  } finally {
    await h.stop();
  }
});

test("conflict: Pi in a terminal opens a session that a chat has, and stays: the chat keeps the lock, and Pi takes it with its next message once the chat has closed", async () => {
  const h = await startHost({ name: "cf-terminal-second", speed: 4 });
  try {
    await h.client.waitFor(idle, 10_000);
    await h.client.req("send", { text: "from the chat" });
    await h.client.waitFor(answered("from the chat"), 5000);
    const file = h.client.state.sessionFile;
    const tui = await startTerminalPi(h, [FAKE_PI, "--session", file]);
    await tui.prompt("beside the chat");
    assert.equal(readLock(file)!.pid, h.proc.pid);
    await h.stop();
    await tui.prompt("without the chat");
    assert.equal(readLock(file)!.pid, tui.pi.pid);
    await tui.quit();
    assert.equal(readLock(file), null);
  } finally {
    await h.stop();
  }
});

test("conflict: a lock that doesn't name a chat is held outside any chat: take_over can't end its holder, and works once it is gone", async () => {
  const dir = realpathSync(tempDir("pich-cf-outside-"));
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

test("conflict: two chats' hosts start on one session at the same moment, as after a restart of the server: one opens it, the other is refused", async () => {
  const first = await startHost({ name: "cf-race", chat: "c-a", speed: 4 });
  await first.client.waitFor(idle, 10_000);
  await first.client.req("send", { text: "before the restart" });
  await first.client.waitFor(answered("before the restart"), 5000);
  const file = first.client.state.sessionFile;
  let hosts = [first];
  try {
    for (const delay of [0, 100, 300]) {
      for (const h of hosts) h.proc.kill("SIGKILL"); // the server goes down: the session's lock stays
      await Promise.all(hosts.map((h) => h.exited));
      assert.ok(readLock(file), "the lock of a host that is gone");
      const before = first.piCommands().length;
      hosts = ["c-a", "c-b"].map((chat) => new Host({ name: "cf-race", dir: first.dir, chat, session: file, speed: 4 }));
      hosts[0]!.spawn();
      await sleep(delay);
      hosts[1]!.spawn();
      for (const h of hosts) {
        await h.registered();
        h.client = await h.connect();
        await h.client.waitFor((x) => idle(x) || x.state.phase === "conflict", 10_000);
      }
      const [winner, refused] = openedAndRefused(hosts);
      assert.deepEqual(refused.client.state.conflict, { chat: winner.chat, terminal: null, pid: winner.proc.pid });
      assert.equal(readLock(file)!.pid, winner.proc.pid);
      const started = first.piCommands().slice(before).filter((x) => x.type === "_start");
      assert.deepEqual(started.map((x) => x.ppid), [winner.proc.pid], `one Pi, the second host ${delay} ms after the first`);
      await winner.client.waitFor(answered("before the restart"), 5000);
      winner.artifact(`conflict-start-race-${delay}`, { refused: refused.client.state });
    }
  } finally {
    for (const h of hosts) await h.stop();
  }
});

test("conflict: two chats switch to one session at the same moment: one opens it, the other is refused", async () => {
  const dir = realpathSync(tempDir("pich-cf-sw-race-"));
  const session = emptySession(join(dir, "sessions"));
  const hosts = ["c-a", "c-b"].map((chat) => new Host({ name: "cf-sw-race", dir, chat, speed: 4 }));
  try {
    await Promise.all(hosts.map(async (h) => (await h.start()).client.waitFor(idle, 10_000)));
    for (let round = 0; round < 5; round++) {
      const before = hosts[0]!.piCommands().length;
      await Promise.all(hosts.map((h) => h.client.req("switch_session", { path: session })));
      const [winner, refused] = openedAndRefused(hosts);
      assert.equal(winner.client.state.sessionFile, session);
      assert.deepEqual(refused.client.state.conflict, { chat: winner.chat, terminal: null, pid: winner.proc.pid });
      assert.equal(readLock(session)!.pid, winner.proc.pid);
      assert.equal(hosts[0]!.piCommands().slice(before).filter((x) => x.type === "switch_session").length, 1, "one Pi opened it");
      await Promise.all(hosts.map(async (h) => {
        await h.client.req("new_session");
        await h.client.waitFor(idle, 10_000);
      }));
      assert.equal(readLock(session), null, "both have left it");
    }
    hosts[0]!.artifact("conflict-switch-race");
  } finally {
    for (const h of hosts) await h.stop();
  }
});

test("switch_session: the chat holds the lock of the session that Pi is on, and no other: after a switch, after one that fails, and after one that is refused", async () => {
  const h = await startHost({ name: "sw-lock", speed: 4 });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    await c.req("send", { text: "hi" });
    await c.waitFor(answered("hi"), 5000);
    const first = c.state.sessionFile;
    const gone = join(dirname(first), "gone.jsonl");
    await assert.rejects(c.req("switch_session", { path: gone }), /Session not found/);
    assert.equal(c.state.sessionFile, first);
    assert.equal(readLock(gone), null, "Pi didn't open it");
    assert.equal(readLock(first)!.pid, h.proc.pid);
    const second = join(dirname(first), "second.jsonl");
    copyFileSync(first, second);
    // Pi would open all of these, and the host wouldn't know which session's lock to take.
    for (const path of [relative(h.cwd, second), `~/${relative(homedir(), second)}`, pathToFileURL(second).href, "", undefined]) {
      await assert.rejects(c.req("switch_session", { path }), /needs `path`, the session's absolute path/);
    }
    assert.equal(c.state.sessionFile, first);
    assert.equal(readLock(second), null);
    for (let time = 0; time < 2; time++) { // the second time, the chat is on that session already
      await c.req("switch_session", { path: second });
      assert.equal(c.state.sessionFile, second);
      assert.equal(readLock(second)!.pid, h.proc.pid);
      assert.equal(readLock(first), null, "the chat has left it");
    }
    h.artifact("switch-session-lock");
  } finally {
    await h.stop();
  }
});

test("switch_session: an extension may ask the person first: the chat keeps both sessions locked until Pi answers, however long that takes", { timeout: 60_000 }, async () => {
  const dir = realpathSync(tempDir("pich-sw-ask-"));
  const [own, other] = [emptySession(join(dir, "own")), emptySession(join(dir, "other"))];
  process.env.FAKE_PI_SCENARIO = join(dir, "scenario.json");
  writeFileSync(process.env.FAKE_PI_SCENARIO, JSON.stringify({ beforeSwitch: [{ dialog: { method: "confirm", title: "Leave this session?" } }] }));
  // The chat runs in the test's own process, where the test can let an hour pass at once.
  const chat = new Chat({
    chat: "c-a", cwd: dir, session: own, log: () => {},
    adapter: new PiAdapter({ cwd: dir, command: FAKE_PI, args: [], registry: { chat: "c-a", stateDir: dir } }), attachments: new Attachments(join(dir, "attachments")),
  });
  const until = async (done: () => unknown) => { while (!done()) await new Promise((r) => setImmediate(r)); };
  const holders = () => [own, other].map((file) => readLock(file)?.pid);
  try {
    chat.start();
    await until(() => chat.state.phase === "idle");
    mock.timers.enable({ apis: ["setTimeout"] });
    let answer = "none yet";
    const switched = chat.op("switch_session", { path: other }).then(() => (answer = "ok"), (e: Error) => (answer = e.message));
    await until(() => chat.state.dialog);
    mock.timers.tick(3_600_000);
    await new Promise((r) => setImmediate(r));
    assert.equal(answer, "none yet");
    assert.deepEqual(holders(), [process.pid, process.pid]);
    await chat.op("dialog_answer", { dialog: chat.state.dialog!.id, confirmed: true });
    await switched;
    assert.equal(answer, "ok");
    assert.equal(chat.state.sessionFile, other);
    assert.deepEqual(holders(), [undefined, process.pid]);
  } finally {
    mock.timers.reset();
    delete process.env.FAKE_PI_SCENARIO;
    await chat.stopAgent();
  }
});

test("conflict: a session that the host can't lock isn't opened, at the start or at a switch, which leaves the chat on its own", { skip: process.getuid!() === 0 && "root can write in a read-only folder" }, async () => {
  const a = await startHost({ name: "cf-nolock-a", chat: "c-a", speed: 4 });
  const folder = join(a.dir, "read-only");
  const session = emptySession(folder);
  chmodSync(folder, 0o555);
  let b: Host | null = null;
  try {
    await a.client.waitFor(idle, 10_000);
    const own = a.client.state.sessionFile;
    await assert.rejects(a.client.req("switch_session", { path: session }), /the chat can't lock it: EACCES/);
    assert.equal(a.client.state.phase, "idle");
    assert.equal(a.client.state.sessionFile, own);
    assert.equal(readLock(own)!.pid, a.proc.pid);
    assert.equal(a.piCommands().filter((x) => x.type === "switch_session").length, 0);

    b = await new Host({ name: "cf-nolock-b", dir: a.dir, chat: "c-b", session, speed: 4 }).start();
    await b.client.waitFor((x) => x.state.phase === "error", 10_000, "the error");
    assert.match(b.client.state.error, /the chat can't lock it: EACCES/);
    assert.equal(a.piCommands().filter((x) => x.type === "_start" && x.ppid === b!.proc.pid).length, 0, "Pi never started");
    chmodSync(folder, 0o755);
    await b.client.req("resume");
    await b.client.waitFor(idle, 10_000);
    assert.equal(readLock(session)!.pid, b.proc.pid);
    b.artifact("conflict-no-lock");
  } finally {
    chmodSync(folder, 0o755);
    await b?.stop();
    await a.stop();
  }
});

test("conflict: Pi itself opens a session that another chat has (a `--session` in the user's Pi arguments): it is stopped, and the chat is refused", async () => {
  const a = await startHost({ name: "cf-own-a", chat: "c-a", speed: 4 });
  let b: Host | null = null;
  try {
    await a.client.waitFor(idle, 10_000);
    await a.client.req("send", { text: "hi" });
    await a.client.waitFor(answered("hi"), 5000);
    const file = a.client.state.sessionFile;
    b = await startHost({ name: "cf-own-b", dir: a.dir, chat: "c-b", piArgs: ["--session", file], speed: 4 });
    await b.client.waitFor((x) => x.state.phase === "conflict", 10_000, "conflict");
    assert.equal(b.client.state.sessionFile, file);
    assert.deepEqual(b.client.state.conflict, { chat: "c-a", terminal: null, pid: a.proc.pid });
    assert.equal(readLock(file)!.chat, "c-a", "chat A keeps the session");
    const [pi] = a.piCommands().filter((x) => x.type === "_start" && x.ppid === b!.proc.pid);
    assert.equal(pidAlive(pi.pid), false, "B's Pi is gone");
    await assert.rejects(b.client.req("new_session"), /opened a session that another Pi has open, instead of a new one/);
    assert.equal(b.client.state.phase, "conflict");
    await b.client.req("take_over");
    await b.client.waitFor(answered("hi"), 10_000, "chat B has the session's history");
    assert.equal(readLock(file)!.chat, "c-b");
    b.artifact("conflict-pi-opens-it");
  } finally {
    await b?.stop();
    await a.stop();
  }
});

test("conflict: the chat restarts Pi while the host is still ending one that opened another process's session: the new Pi stays, and the chat holds its session's lock", async () => {
  const dir = realpathSync(tempDir("pich-cf-restart-"));
  const session = emptySession(join(dir, "sessions"));
  const holder = spawn("sleep", ["60"]);
  writeFileSync(lockPath(session), JSON.stringify({ pid: holder.pid, startedAt: 1 }));
  // It takes the host two seconds to end this Pi, because something that ignores SIGTERM is left of it.
  const pi = join(dir, "slow-pi");
  writeFileSync(pi, `#!/bin/sh\n"${FAKE_PI}" "$@"\ntrap "" TERM\nsleep 3\n`, { mode: 0o755 });
  const h = await startHost({ name: "cf-restart", dir, pi, piArgs: ["--session", session], speed: 4 });
  try {
    const pis = () => h.piCommands().filter((x) => x.type === "_start");
    while (!h.piCommands().some((x) => x.type === "get_state")) await sleep(20);
    const [first] = pis();
    await sleep(200); // the host has the answer, with the session, and is ending Pi
    holder.kill("SIGKILL");
    await once(holder, "exit");
    await h.client.req("resume");
    while (pidAlive(first.ppid)) await sleep(20);
    await sleep(200); // the host knows that the first one has ended
    assert.equal(h.client.state.phase, "idle");
    assert.equal(h.client.state.sessionFile, session);
    assert.equal(pis().length, 2);
    assert.equal(readLock(session)?.pid, h.proc.pid);
    h.artifact("conflict-restart");
  } finally {
    holder.kill("SIGKILL");
    await h.stop();
  }
});
