// The host owns the TUI hand-off: it watches the TUI's terminal (hc get) or,
// with no terminal reported, the TUI's process, and resumes by itself.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { mkdirSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { startHost, idle, sleep, piSession, text, ROOT, FAKE_PI } from "./harness.ts";
import type { Host } from "./harness.ts";
import { readLock } from "../../host/registry.ts";
import { hasWord, unwrapEnv } from "../../host/process.ts";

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

/** The env that the hand-off argv sets, and the program it runs (process.ts unwrapEnv). */
function tuiLaunch(argv: string[]): { env: Record<string, string>; prog: string; args: string[] } {
  const { env, argv: [prog, ...args] } = unwrapEnv(argv);
  return { env, prog: prog!, args };
}

/** Runs the hand-off argv (fake-pi standing in for Pi's TUI, its env honoured) and drives it over RPC. */
function runTui(h: Host, given: string[], opts: { lock?: boolean } = {}): { proc: ChildProcess; send: (cmd: object) => void; settled: (n: number) => Promise<void> } {
  const launch = tuiLaunch(given);
  const env: Record<string, string> = { ...(process.env as Record<string, string>), FAKE_PI_SPEED: "4", ...launch.env, ...(opts.lock === false ? { FAKE_PI_NO_LOCK: "1" } : {}) };
  delete env.HERDR_CHAT_HOST;
  assert.equal(launch.prog, FAKE_PI);
  const proc = spawn(launch.prog, ["--mode", "rpc", ...launch.args, "--session-dir", join(h.dir, "sessions")], { stdio: ["pipe", "pipe", "inherit"], env, cwd: h.cwd, timeout: 60_000 });
  let out = "";
  proc.stdout!.on("data", (d) => (out += d));
  return {
    proc,
    send: (cmd) => proc.stdin!.write(JSON.stringify(cmd) + "\n"),
    settled: async (n) => {
      const t0 = Date.now();
      while ((out.match(/"agent_settled"/g) ?? []).length < n) {
        if (Date.now() - t0 > 5000) throw new Error(`the TUI never settled ${n}x:\n${out}`);
        await sleep(20);
      }
    },
  };
}

const exited = (p: ChildProcess) => (p.exitCode !== null || p.signalCode !== null ? Promise.resolve() : new Promise<void>((r) => p.on("exit", () => r())));
const users = (h: Host) => h.items("user").map((i) => i.text);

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
    assert.deepEqual(tuiLaunch(argv), { env: { HERDR_CHAT_HANDOFF: report }, prog: FAKE_PI, args: ["--session", original] });
    assert.deepEqual(argv, ["env", `HERDR_CHAT_HANDOFF=${report}`, FAKE_PI, "--session", original]);
    assert.equal(c.state.phase, "handoff");
    assert.equal(readLock(original), null, "lock released for the TUI");
    assert.deepEqual({ ...c.state.handoff, since: typeof c.state.handoff.since }, { argv, terminal: null, since: "number" });

    setTerminal(hc, "t-tui", "live");
    assert.deepEqual(await c.req("handoff_started", { terminal: "t-tui" }), {});
    await c.waitFor((x) => x.state.handoff?.terminal === "t-tui", 2000);

    const tui = runTui(h, argv);
    tui.send({ id: "1", type: "new_session" });
    tui.send({ id: "2", type: "prompt", message: "typed in the new session" });
    await tui.settled(1);
    tui.proc.stdin!.end();
    await exited(tui.proc);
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
    const tui = runTui(h, argv);
    tui.send({ id: "1", type: "prompt", message: "said in the TUI" });
    await tui.settled(1);

    setTerminal(hc, "t-k", null); // the terminal is gone (hc: not_found)…
    await sleep(600);
    assert.equal(c.state.phase, "handoff", "…but its Pi still runs (the pid it reported): don't open a second writer");
    tui.proc.kill("SIGKILL");
    await exited(tui.proc);
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.text === "said in the TUI"), 10_000, "resumed after the TUI died");
    assert.equal(c.state.sessionFile, file);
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
    const tui = runTui(h, argv, { lock: false });
    tui.send({ id: "1", type: "prompt", message: "nobody watching" });
    await tui.settled(1);
    await sleep(1500);
    c = await h.connect();
    assert.equal(c.state.phase, "handoff", "past the grace period, but the TUI's Pi is running");
    c.close();
    tui.proc.stdin!.end();
    await exited(tui.proc);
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

test("hand-off: a reloaded mod sees the hand-off, ops name the way out, resume works while the TUI runs", async () => {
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

    const tui = runTui(h, argv);
    await sleep(300);
    await c.req("resume"); // "Return to chat" while the TUI still runs
    await c.waitFor(idle, 10_000);
    assert.equal(c.state.handoff, null);
    assert.ok(c.items.some((i) => i.kind === "notice" && i.level === "warning" && /terminal UI is still running \(pid \d+\)/.test(i.text)));
    await assert.rejects(c.req("handoff_started", { terminal: "t-r" }), /not open in its terminal UI/);
    tui.proc.kill();
    h.artifact("handoff-mod-reloaded");
  } finally {
    await h.stop();
  }
});

test("hand-off: Return to chat while the TUI without the lock extension still runs warns about it", async () => {
  const { h } = await handoffHost("ho-nolock-warn");
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    const { argv } = await c.req("handoff");
    const tui = runTui(h, argv, { lock: false });
    tui.send({ id: "1", type: "prompt", message: "in the TUI" });
    await tui.settled(1);
    await c.req("resume");
    await c.waitFor(idle, 10_000);
    const warning = c.items.find((i) => i.kind === "notice" && i.level === "warning" && /terminal UI is still running \(pid (\d+)\)/.test(i.text));
    assert.ok(warning, "the host found the TUI by its environment");
    assert.match(warning.text, new RegExp(`\\(pid ${tui.proc.pid}\\)`));
    tui.proc.kill();
    await exited(tui.proc);
    h.artifact("handoff-nolock-warning");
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
