// One live host per session: a session whose lock another live process holds is
// not opened; take_over moves it from another chat.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, mkdirSync, writeFileSync, rmSync, realpathSync, mkdtempSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { tmpdir } from "node:os";
import { startHost, startTerminalPi, idle, sleep, Host, FAKE_PI } from "./harness.ts";
import { readLock, lockPath } from "../../host/registry.ts";

const answered = (text: string) => (x: any) => idle(x) && x.items.some((i: any) => i.kind === "assistant" && i.text === `ok: ${text}`);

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

test("conflict: Pi in a terminal has the session open: the chat says so and doesn't open it; once Pi has quit, resume opens it with Pi's messages", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pich-cf-terminal-")));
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

test("conflict: two chats' hosts start on one session at the same moment, as after a restart of the server: one opens it, the other is refused", async () => {
  const before = await startHost({ name: "cf-race", chat: "c-a", speed: 4 });
  await before.client.waitFor(idle, 10_000);
  await before.client.req("send", { text: "before the restart" });
  await before.client.waitFor(answered("before the restart"), 5000);
  const file = before.client.state.sessionFile;
  let hosts = [before];
  try {
    for (const delay of [0, 100, 300]) {
      for (const h of hosts) h.proc.kill("SIGKILL"); // the server goes down: the session's lock stays
      await Promise.all(hosts.map((h) => h.exited));
      assert.ok(readLock(file), "the lock of a host that is gone");
      const started = before.piCommands().length;
      hosts = ["c-a", "c-b"].map((chat) => new Host({ name: "cf-race", dir: before.dir, chat, session: file, speed: 4 }));
      hosts[0]!.spawn();
      await sleep(delay);
      hosts[1]!.spawn();
      for (const h of hosts) {
        await h.registered();
        h.client = await h.connect();
        await h.client.waitFor((x) => idle(x) || x.state.phase === "conflict", 10_000);
      }
      const [a, b] = openedAndRefused(hosts);
      assert.deepEqual(b.client.state.conflict, { chat: a.chat, terminal: null, pid: a.proc.pid });
      assert.equal(readLock(file)!.pid, a.proc.pid);
      const pis = before.piCommands().slice(started).filter((x) => x.type === "_start");
      assert.deepEqual(pis.map((x) => x.ppid), [a.proc.pid], `one Pi, the second host ${delay} ms after the first`);
      await a.client.waitFor(answered("before the restart"), 5000);
      a.artifact(`conflict-start-race-${delay}`, { refused: b.client.state });
    }
  } finally {
    for (const h of hosts) await h.stop();
  }
});

test("conflict: two chats switch to one session at the same moment: one opens it, the other is refused", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pich-cf-sw-race-")));
  const session = join(dir, "sessions", "chat.jsonl");
  mkdirSync(dirname(session));
  writeFileSync(session, JSON.stringify({ type: "session", version: 3, id: "s", timestamp: new Date().toISOString(), cwd: dir }) + "\n");
  const hosts = ["c-a", "c-b"].map((chat) => new Host({ name: "cf-sw-race", dir, chat, speed: 4 }));
  try {
    await Promise.all(hosts.map(async (h) => (await h.start()).client.waitFor(idle, 10_000)));
    for (let round = 0; round < 5; round++) {
      const before = hosts[0]!.piCommands().length;
      await Promise.all(hosts.map((h) => h.client.req("switch_session", { path: session })));
      const [a, b] = openedAndRefused(hosts);
      assert.equal(a.client.state.sessionFile, session);
      assert.deepEqual(b.client.state.conflict, { chat: a.chat, terminal: null, pid: a.proc.pid });
      assert.equal(readLock(session)!.pid, a.proc.pid);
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

test("switch_session: the chat holds the lock of the session that Pi is on, and no other: after a switch, and after one that fails", async () => {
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
    // Pi resolves a relative path in the chat's folder. The second time, the chat is on that session already.
    const second = join(dirname(first), "second.jsonl");
    copyFileSync(first, second);
    for (const path of [relative(h.cwd, second), relative(h.cwd, second)]) {
      await c.req("switch_session", { path });
      assert.equal(c.state.sessionFile, second);
      assert.equal(readLock(second)!.pid, h.proc.pid);
      assert.equal(readLock(first), null, "the chat has left it");
    }
    h.artifact("switch-session-lock");
  } finally {
    await h.stop();
  }
});

test("conflict: Pi itself opens a session that another chat has (a `--session` in the user's Pi arguments): the chat warns, and the other one keeps the lock", async () => {
  const a = await startHost({ name: "cf-own-a", chat: "c-a", speed: 4 });
  let b: Host | null = null;
  try {
    await a.client.waitFor(idle, 10_000);
    await a.client.req("send", { text: "hi" });
    await a.client.waitFor(answered("hi"), 5000);
    const file = a.client.state.sessionFile;
    b = await startHost({ name: "cf-own-b", dir: a.dir, chat: "c-b", piArgs: ["--session", file], speed: 4 });
    await b.client.waitFor(idle, 10_000);
    assert.equal(b.client.state.sessionFile, file);
    assert.deepEqual(b.items("notice").filter((i) => i.level === "warning").map((i) => i.text), ["This session is open in another chat. Two writers can corrupt it."]);
    assert.equal(readLock(file)!.chat, "c-a");
    await b.stop();
    assert.equal(readLock(file)!.chat, "c-a", "also once the other chat has closed");
    b.artifact("conflict-pi-opens-it");
  } finally {
    await b?.stop();
    await a.stop();
  }
});

test("session lock: a chat that can't write it opens the session anyway and says so, after a start and after a switch", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pich-cf-unlocked-")));
  const [first, second] = ["first", "second"].map((name) => {
    const file = join(dir, "sessions", `${name}.jsonl`);
    mkdirSync(lockPath(file), { recursive: true }); // a folder is where the lock should go
    writeFileSync(file, JSON.stringify({ type: "session", version: 3, id: name, timestamp: new Date().toISOString(), cwd: dir }) + "\n");
    return file;
  });
  const h = await startHost({ name: "cf-unlocked", dir, speed: 4, session: first });
  const warnings = () => h.items("notice").filter((i) => i.text.startsWith("Could not lock this session: "));
  try {
    const c = h.client;
    for (const file of [first, second]) {
      if (file === second) await c.req("switch_session", { path: second });
      await c.waitFor((x) => idle(x) && x.state.sessionFile === file && warnings().length, 10_000, `the warning about ${file}`);
      assert.equal(warnings().length, 1);
    }
    await c.req("new_session");
    await c.waitFor(() => !warnings().length, 5000, "a session with a lock");
    assert.equal(readLock(c.state.sessionFile)!.pid, h.proc.pid);
    h.artifact("conflict-unlocked");
  } finally {
    await h.stop();
  }
});
