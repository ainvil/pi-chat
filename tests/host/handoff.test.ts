// The host owns the TUI hand-off: it watches the TUI's terminal (hc get) or,
// with no terminal reported, the TUI's process, and resumes by itself.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { startHost, startTerminalPi, idle, sleep, piSession, text, ROOT, FAKE_PI } from "./harness.ts";
import type { Host } from "./harness.ts";
import { lockPath, readLock } from "../../host/registry.ts";
import { hasWord } from "../../host/process.ts";

const FAKE_HC = join(ROOT, "tests", "fake-hc", "hc.mjs");

async function handoffHost(name: string, graceMs = 60_000, scenario?: object): Promise<{ h: Host; hc: string }> {
  const { realpathSync, mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `pich-${name}-`)));
  const hc = join(dir, "hc");
  mkdirSync(hc, { recursive: true });
  const h = await startHost({
    name, dir, speed: 4, ...(scenario ? { scenario } : {}),
    env: { HERDR_CHAT_HC: FAKE_HC, FAKE_HC_DIR: hc, HERDR_CHAT_HANDOFF_POLL_MS: "100", HERDR_CHAT_HANDOFF_GRACE_MS: String(graceMs) },
  });
  return { h, hc };
}

/** The terminal's `hc get` state; null = no such terminal. */
function setTerminal(hc: string, address: string, state: "live" | "finished" | null): void {
  const f = join(hc, `${address}.json`);
  if (state) writeFileSync(f, JSON.stringify({ state }));
  else rmSync(f, { force: true });
}

const users = (h: Host) => h.items("user").map((i) => i.text);
const warnings = (h: Host) => h.items("notice").filter((i) => i.level === "warning").map((i) => i.text);

test("hand-off: the TUI forks and exits; the host resumes by itself on the session the TUI ended on", async () => {
  const { h, hc } = await handoffHost("ho-exit");
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    await c.req("send", { text: "before the hand-off" });
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.kind === "assistant"), 5000);
    const original = c.state.sessionFile;

    const { argv } = await c.req("handoff");
    const report = join(h.stateDir, "handoff", "c-test.json");
    assert.deepEqual(argv, ["env", `HERDR_CHAT_HANDOFF=${report}`, FAKE_PI, "--session", original]);
    assert.equal(c.state.phase, "handoff");
    assert.equal(readLock(original), null, "lock released for the TUI");
    assert.deepEqual({ ...c.state.handoff, since: typeof c.state.handoff.since }, { argv, terminal: null, since: "number" });

    setTerminal(hc, "t-tui", "live");
    assert.deepEqual(await c.req("handoff_started", { terminal: "t-tui" }), {});
    await c.waitFor((x) => x.state.handoff?.terminal === "t-tui", 2000);

    const tui = await startTerminalPi(h, argv);
    assert.equal(readLock(original)?.pid, tui.pi.pid, "the TUI holds it now");
    await tui.pi.request("new_session");
    await tui.prompt("typed in the new session");
    assert.equal(readLock(original), null, "the TUI has left the session");
    await tui.quit();
    await sleep(600);
    assert.equal(c.state.phase, "handoff", "the terminal is still live (hc says so): keep waiting");

    setTerminal(hc, "t-tui", "finished");
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.text === "typed in the new session"), 10_000, "resumed by the host");
    const forked = c.state.sessionFile;
    assert.notEqual(forked, original);
    assert.deepEqual(users(h), ["typed in the new session"]);
    assert.equal(c.state.handoff, null);
    assert.equal(h.registry!.sessionFile, forked, "registry follows the TUI's session");
    assert.equal(readLock(forked)!.chat, "c-test");
    assert.ok(!existsSync(report), "the report is consumed");
    assert.ok(c.items.some((i) => i.kind === "notice" && /session the terminal UI ended on/.test(i.text)));
    h.artifact("handoff-tui-exits");
  } finally {
    await h.stop();
  }
});

test("hand-off: the host watches the next one too, if it begins before pi has started after the last one", async () => {
  const slowStart = { startup: [{ wait: 1200 }], startupBlocksStdin: true };
  const { h, hc } = await handoffHost("ho-next", undefined, slowStart);
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    const tuiQuits = async (terminal: string) => {
      await c.req("handoff");
      setTerminal(hc, terminal, "live");
      await c.req("handoff_started", { terminal });
      setTerminal(hc, terminal, "finished");
      await c.waitFor((x) => x.state.phase === "starting", 10_000, `${terminal} ended: the host resumes by itself`);
    };
    await tuiQuits("t-1");
    await tuiQuits("t-2"); // /tui again, while pi starts
    await c.req("resume"); // "Return to chat" closed the TUI, and the host saw that before this request came
    await tuiQuits("t-3");
    await c.waitFor(idle, 10_000);
    h.artifact("handoff-next");
  } finally {
    await h.stop();
  }
});

test("hand-off: the TUI's terminal is killed; the host waits for the TUI process, then resumes the same session", async () => {
  const { h, hc } = await handoffHost("ho-killed");
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    const file = c.state.sessionFile;
    const { argv } = await c.req("handoff");
    setTerminal(hc, "t-k", "live");
    await c.req("handoff_started", { terminal: "t-k" });
    const tui = await startTerminalPi(h, argv);
    await tui.prompt("said in the TUI");

    setTerminal(hc, "t-k", null); // the terminal is gone (hc: not_found)…
    await sleep(600);
    assert.equal(c.state.phase, "handoff", "…but its Pi still runs (the pid it reported): don't open a second writer");
    tui.pi.child.kill("SIGKILL");
    await tui.pi.waitExit();
    assert.equal(readLock(file)?.pid, tui.pi.pid, "a killed Pi leaves its lock");
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.text === "said in the TUI"), 10_000, "resumed after the TUI died");
    assert.equal(c.state.sessionFile, file);
    assert.equal(readLock(file)?.pid, h.proc.pid);
    h.artifact("handoff-terminal-killed");
  } finally {
    await h.stop();
  }
});

test("hand-off: a /reload at the same time: the later request wins, and no Pi runs beside the terminal UI", async () => {
  const { h } = await handoffHost("ho-overlap", 60_000, { exitDelayMs: 100 });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    const reload = () => c.req("send", { text: "/reload" });
    const [, { argv }] = await Promise.all(h.atOnce(() => [reload(), c.req("handoff")]));
    assert.equal(c.state.phase, "handoff");
    assert.equal(argv.at(-1), c.state.sessionFile);
    assert.deepEqual(h.piLives, ["_start", "_exit"], "the /reload started no Pi");

    await c.req("resume");
    await Promise.all(h.atOnce(() => [assert.rejects(c.req("handoff"), /Another request replaced this one while Pi was stopping/), reload()]));
    assert.equal(c.state.phase, "idle");
    assert.equal(c.state.handoff, null);
    assert.deepEqual(h.piLives, ["_start", "_exit", "_start", "_exit", "_start"]);
    h.artifact("handoff-reload");
  } finally {
    await h.stop();
  }
});

test("hand-off: Return to chat twice: one Pi, on the session the terminal UI ended on", async () => {
  const { h } = await handoffHost("ho-twice");
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    await c.req("handoff");
    const ended = join(h.dir, "sessions", "ended.jsonl");
    mkdirSync(dirname(ended), { recursive: true });
    piSession(ended, h.cwd, "2026-01-01T00:00:00.000Z", [text("user", "said in the terminal UI")]);
    mkdirSync(join(h.stateDir, "handoff"), { recursive: true });
    writeFileSync(join(h.stateDir, "handoff", "c-test.json"), JSON.stringify({ sessionFile: ended, pid: null, at: Date.now() }));
    await Promise.all(h.atOnce(() => [c.req("resume"), c.req("resume")]));
    assert.equal(c.state.phase, "idle");
    assert.equal(c.state.sessionFile, ended);
    assert.deepEqual(users(h), ["said in the terminal UI"]);
    assert.deepEqual(h.piLives, ["_start", "_exit", "_start"]);
    h.artifact("handoff-return-twice");
  } finally {
    await h.stop();
  }
});

test("hand-off: the mod goes away before reporting a terminal; the host watches the TUI process and resumes", async () => {
  const { h } = await handoffHost("ho-nomod", 800);
  try {
    let c = h.client;
    await c.waitFor(idle, 10_000);
    const { argv } = await c.req("handoff");
    c.close(); // the mod is gone: nobody will report a terminal, nobody will send resume
    // Pi's TUI without the lock extension: no report file, found by its environment (its process title hides its argv).
    const tui = await startTerminalPi(h, argv, { extension: false });
    await tui.prompt("nobody watching");
    await sleep(1500);
    c = await h.connect();
    assert.equal(c.state.phase, "handoff", "past the grace period, but the TUI's Pi is running");
    c.close();
    await tui.quit();
    const t0 = Date.now();
    for (;;) {
      c = await h.connect();
      if (c.state.phase === "idle") break;
      c.close();
      if (Date.now() - t0 > 10_000) throw new Error(`never resumed: ${c.state.phase}`);
      await sleep(200);
    }
    assert.ok(c.items.some((i) => i.text === "nobody watching"));
    h.client = c;
    h.artifact("handoff-mod-gone");
  } finally {
    await h.stop();
  }
});

test("hand-off: a reloaded mod sees the hand-off, ops name the way out, resume fails while the TUI has the session open, and the host still resumes by itself", async () => {
  const { h, hc } = await handoffHost("ho-reload");
  try {
    const first = h.client;
    await first.waitFor(idle, 10_000);
    const { argv } = await first.req("handoff");
    setTerminal(hc, "t-r", "live");
    await first.req("handoff_started", { terminal: "t-r" });
    first.close(); // the mod reloads

    const c = await h.connect("mod");
    h.client = c;
    assert.equal(c.state.phase, "handoff");
    assert.equal(c.state.handoff.terminal, "t-r", "the snapshot carries the hand-off");
    assert.deepEqual((await c.req("handoff")).argv, argv, "asking again returns the same hand-off");
    await c.req("handoff_started", { terminal: "t-r" });
    await assert.rejects(c.req("send", { text: "hi" }), /open in the terminal UI \(terminal t-r\)\. Quit it there, or use resume/);
    await assert.rejects(c.req("models"), /use resume/);

    const tui = await startTerminalPi(h, argv);
    await assert.rejects(c.req("resume"), /still has this session open in the terminal UI \(terminal t-r\)\. Quit it there to come back\./);
    assert.equal(c.state.phase, "handoff");
    assert.equal(c.state.handoff.terminal, "t-r");
    await tui.quit();
    setTerminal(hc, "t-r", "finished");
    await c.waitFor(idle, 10_000, "resumed by the host");
    assert.deepEqual(warnings(h), []);
    await assert.rejects(c.req("handoff_started", { terminal: "t-r" }), /not open in its terminal UI/);
    h.artifact("handoff-mod-reloaded");
  } finally {
    await h.stop();
  }
});

test("hand-off: Return to chat closes the TUI and resumes at once; the host waits for the TUI to end, then opens the session once", async () => {
  const { h } = await handoffHost("ho-return");
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    const { argv } = await c.req("handoff");
    const tui = await startTerminalPi(h, argv);
    await tui.prompt("said in the TUI");
    const back = Promise.all([c.req("resume"), c.req("resume")]); // twice: a second click
    await sleep(500);
    assert.equal(c.state.phase, "handoff", "the TUI still runs");
    tui.pi.child.kill("SIGTERM");
    await back;
    assert.equal(c.state.phase, "idle");
    assert.deepEqual(users(h), ["said in the TUI"]);
    assert.deepEqual(warnings(h), []);
    assert.equal(h.piCommands().filter((r) => r.type === "_start").length, 2, "one Pi before the hand-off, one after it");
    h.artifact("handoff-return");
  } finally {
    await h.stop();
  }
});

test("hand-off: a TUI without the lock extension that runs on after Return to chat: the chat warns of it, and opens the session unless somebody else holds it", async () => {
  const { h } = await handoffHost("ho-no-extension");
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    const { argv } = await c.req("handoff");
    const tui = await startTerminalPi(h, argv, { extension: false });
    const stillRuns = `Pi's terminal UI is still running (pid ${tui.pi.pid}). Quit it there: two Pi processes writing one session corrupt it.`;
    await c.req("resume");
    await c.waitFor(idle, 10_000);
    assert.deepEqual(warnings(h), [stillRuns]);
    const { sessionFile } = await c.req("handoff");
    writeFileSync(lockPath(sessionFile), JSON.stringify({ pid: process.pid, chat: "c-other", terminal: null, startedAt: 1 }));
    await c.req("resume");
    assert.equal(c.state.conflict.chat, "c-other");
    assert.equal(warnings(h).filter((w) => w === stillRuns).length, 2);
    h.artifact("handoff-no-extension");
  } finally {
    await h.stop();
  }
});

test("hand-off: the process scan matches the variable as a whole word, spaces in its path included", () => {
  const mark = "HERDR_CHAT_HANDOFF=/a b/handoff/c-1.json";
  assert.ok(hasWord(`pi HOME=/x ${mark} TERM=xterm`, mark));
  assert.ok(hasWord(`pi ${mark}`, mark), "at the end of the line");
  assert.ok(hasWord(mark, mark), "the whole line");
  assert.ok(!hasWord(`pi ${mark}.tmp`, mark), "a longer value");
  assert.ok(!hasWord(`pi X${mark}`, mark), "a longer name");
  assert.ok(hasWord(`pi ${mark}.tmp ${mark}`, mark), "a near miss, then the match");
});
