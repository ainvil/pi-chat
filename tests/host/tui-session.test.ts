// Continue as chat asks the host which session a running agent TUI has open
// (`herdr-chat-host tui-session`), each agent its own way: Pi's lock-extension
// label, Claude Code's live-process registry, Codex's newest rollout in the
// TUI's folder since it started (one in another folder, or older, isn't it),
// Antigravity's conversation database the TUI has open, omp's session file (else its newest in the folder).
// The TUI is a real process (sleep), so its pid and start time are real; the terminal says it runs the agent
// (its argv as Herdr reports it), so the host takes that pid.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, utimesSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { HOST_ENTRY, HOST_NODE } from "./harness.ts";

const jsonl = (rows: object[]) => rows.map((r) => JSON.stringify(r)).join("\n") + "\n";

function ask(provider: string, pid: number, cwd: string, env: Record<string, string>, label?: string) {
  const terminal = { pid, argv: [`/usr/local/bin/${provider}`], foreground: { pid, argv: [`/usr/local/bin/${provider}`] } };
  const r = spawnSync(HOST_NODE, [HOST_ENTRY, "tui-session", "--provider", provider, "--terminal", JSON.stringify(terminal), "--cwd", cwd, ...(label ? ["--label", label] : [])],
    { encoding: "utf8", env: { ...process.env, ...env } });
  return r.status === 0 ? { ok: JSON.parse(r.stdout) } : { error: r.stderr.trim() };
}

test("tui-session: Pi by its label (with the session's model and thinking), Claude Code by its registry (a Code Mode session refused), Codex by its newest rollout in the folder", async () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), "herdr-chat-tui-")));
  const cwd = join(d, "repo");
  mkdirSync(cwd);
  const tui = spawn("sleep", ["30"], { stdio: "ignore" });
  const pid = tui.pid!;
  await new Promise((r) => setTimeout(r, 1200)); // its start time before the Codex rollouts' writes
  try {
    // Pi: the label is the session; no label, a reason.
    const pi = join(d, "pi.jsonl");
    writeFileSync(pi, jsonl([{ type: "session", id: "s" }, { type: "model_change", provider: "anthropic", modelId: "claude-haiku-4-5" }, { type: "thinking_level_change", thinkingLevel: "low" }]));
    assert.deepEqual(ask("pi", pid, cwd, {}, pi).ok, { pid, group: null, session: pi, model: "anthropic/claude-haiku-4-5", thinking: "low", args: ["--model", "anthropic/claude-haiku-4-5", "--thinking", "low"] });
    assert.match(ask("pi", pid, cwd, {}).error!, /restart it to load the herdr-chat-lock extension/);

    // Claude Code: <config>/sessions/<pid>.json → its transcript; none written yet, a reason.
    const claude = join(d, "claude");
    mkdirSync(join(claude, "sessions"), { recursive: true });
    writeFileSync(join(claude, "sessions", `${pid}.json`), JSON.stringify({ pid, sessionId: "abc-123", cwd }));
    assert.match(ask("claude", pid, cwd, { CLAUDE_CONFIG_DIR: claude }).error!, /no messages yet/);
    const project = join(claude, "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"));
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, "abc-123.jsonl"), jsonl([{ type: "user", message: { role: "user", content: "hi" } }]));
    assert.equal(ask("claude", pid, cwd, { CLAUDE_CONFIG_DIR: claude }).ok?.session, join(project, "abc-123.jsonl"));
    // A Code Mode session (its `repl-mode` record): Claude Code resumes it only in its terminal, so it's refused
    // before the TUI is stopped.
    writeFileSync(join(project, "abc-123.jsonl"), jsonl([{ type: "repl-mode", replMode: true, sessionId: "abc-123" }, { type: "user", message: { role: "user", content: "hi" } }]));
    assert.match(ask("claude", pid, cwd, { CLAUDE_CONFIG_DIR: claude }).error!, /runs in Code Mode, which Claude Code resumes only in its terminal/);
    const other = spawn("sleep", ["30"], { stdio: "ignore" });
    try {
      assert.match(ask("claude", other.pid!, cwd, { CLAUDE_CONFIG_DIR: claude }).error!, /didn't register this process/);
    } finally {
      other.kill();
    }

    // Codex: the newest rollout in this folder written since the TUI started.
    const codex = join(d, "codex");
    const now = new Date(); // Codex files rollouts by the day they started, and looks back only so far
    const ymd = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, "0"));
    const day = join(codex, "sessions", ...ymd);
    mkdirSync(day, { recursive: true });
    const rollout = (id: string, folder: string, model: string, ageS: number) => {
      const f = join(day, `rollout-${ymd.join("-")}T10-00-00-${id}.jsonl`);
      writeFileSync(f, jsonl([{ type: "session_meta", payload: { id, cwd: folder } }, { type: "turn_context", payload: { model, effort: "high" } }]));
      const t = new Date(Date.now() - ageS * 1000);
      utimesSync(f, t, t);
      return f;
    };
    rollout("old", cwd, "gpt-old", 3600); // before the TUI started
    rollout("other", join(d, "elsewhere"), "gpt-other", 0); // another folder
    const mine = rollout("mine", cwd, "gpt-5.6-luna", 0);
    assert.deepEqual(ask("codex", pid, cwd, { CODEX_HOME: codex }).ok, {
      pid, group: null, session: mine, model: "openai/gpt-5.6-luna", thinking: "high", args: ["-c", 'model="gpt-5.6-luna"', "-c", 'model_reasoning_effort="high"'],
    });
  } finally {
    tui.kill();
  }
});

// Antigravity: the conversation the TUI's process tree holds open (agy keeps it in SQLite, so a -wal file may be
// what lsof names, and a launcher's child may hold it). How it can go wrong, and the case that catches it:
// - another SQLite file (agy's own state) taken for the conversation: "state.db" below;
// - the -wal file's name returned as the session (the chat would resume "<id>.db-wal"): one TUI holds only that;
// - a file held by the launcher's child missed: every file is held by the child, under `sh`;
// - none open (a new TUI, no message yet): a reason, not a guess;
// - two conversations open: refused, not one of them picked.
test("tui-session: Antigravity by the conversation its process tree has open", { skip: process.platform === "win32" && "no lsof on Windows" }, async (t) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "herdr-chat-agy-tui-")));
  const conv = join(home, ".gemini", "antigravity-cli", "conversations");
  mkdirSync(conv, { recursive: true });
  const holds = async (files: string[]) => {
    for (const f of files) writeFileSync(f, "");
    // The TUI: a launcher (sh) whose child holds the files, as a node-launched agy's would.
    const script = `const fs = require("fs"); for (const f of JSON.parse(process.argv[1])) fs.openSync(f, "r"); console.log("open"); setTimeout(() => {}, 30000);`;
    const tui = spawn("sh", ["-c", `"$0" -e "$1" "$2"; true`, process.execPath, script, JSON.stringify(files)], { stdio: ["ignore", "pipe", "ignore"] });
    await once(tui.stdout!, "data");
    return tui;
  };
  const ask_ = (pid: number) => ask("agy", pid, home, { HOME: home });
  const cases: [string, string[], (r: ReturnType<typeof ask>, pid: number) => void][] = [
    ["its .db, beside agy's own state.db", [join(conv, "conv-a.db"), join(home, ".gemini", "antigravity-cli", "state.db")],
      (r, pid) => assert.deepEqual(r.ok, { pid, group: null, session: join(conv, "conv-a.db") })],
    ["only its -wal", [join(conv, "conv-b.db-wal")], (r) => assert.equal(r.ok?.session, join(conv, "conv-b.db"))],
    ["none yet", [join(home, "notes.txt")], (r) => assert.match(r.error!, /no conversation open: send it a message first/)],
    ["two", [join(conv, "conv-c.db"), join(conv, "conv-d.db")], (r) => assert.match(r.error!, /2 conversations open \(conv-c, conv-d\)/)],
  ];
  for (const [name, files, check] of cases) {
    await t.test(name, async () => {
      const tui = await holds(files);
      try {
        check(ask_(tui.pid!), tui.pid!);
      } finally {
        tui.kill();
      }
    });
  }
});

// omp: the session file its process tree has open, else the newest in its folder (the header's cwd) since it
// started. How it can go wrong, and the case that catches it:
// - omp's other files under its agent dir (a log, a session's artifacts) taken for the session: "agent.log" below;
// - another folder's newer session taken when none is open: "elsewhere";
// - a session from before the TUI started taken (another omp's, done): "old";
// - another live omp's session in the same folder taken, two writers on one file: two since it started, refused;
// - none at all: a reason, not a guess.
test("tui-session: omp by the session it has open, else the newest in its folder since it started", { skip: process.platform === "win32" && "no lsof on Windows" }, async (t) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "herdr-chat-omp-tui-")));
  const cwd = join(home, "repo");
  mkdirSync(cwd);
  const sessions = join(home, ".omp", "agent", "sessions");
  const session = (folder: string, id: string, forCwd: string, ageS = 0) => {
    mkdirSync(join(sessions, folder), { recursive: true });
    const f = join(sessions, folder, `2026-12-01T10-00-00-000Z_${id}.jsonl`);
    writeFileSync(f, jsonl([{ type: "session", version: 3, id, cwd: forCwd }]));
    const at = new Date(Date.now() - ageS * 1000);
    utimesSync(f, at, at);
    return f;
  };
  const holds = async (files: string[]) => {
    const script = `const fs = require("fs"); for (const f of JSON.parse(process.argv[1])) fs.openSync(f, "r"); console.log("open"); setTimeout(() => {}, 30000);`;
    const tui = spawn("sh", ["-c", `"$0" -e "$1" "$2"; true`, process.execPath, script, JSON.stringify(files)], { stdio: ["ignore", "pipe", "ignore"] });
    await once(tui.stdout!, "data");
    return tui;
  };
  const ask_ = (pid: number) => ask("omp", pid, cwd, { HOME: home, PI_CODING_AGENT_DIR: "", XDG_DATA_HOME: "", PI_CONFIG_DIR: "" });
  const log = join(home, ".omp", "agent", "agent.log");
  mkdirSync(join(log, ".."), { recursive: true });
  writeFileSync(log, "");

  await t.test("none: a reason", async () => {
    const tui = await holds([log]);
    try {
      assert.match(ask_(tui.pid!).error!, /no omp session in this folder since it started: send it a message first/);
    } finally {
      tui.kill();
    }
  });
  await t.test("the one it has open, beside its log", async () => {
    const open = session("-repo", "019a-open", cwd, 3600);
    const tui = await holds([open, log]);
    try {
      assert.equal(ask_(tui.pid!).ok?.session, open);
    } finally {
      tui.kill();
    }
  });
  await t.test("none open: the newest in its folder since it started, not another folder's, not an older one", async () => {
    const tui = await holds([log]);
    try {
      await new Promise((r) => setTimeout(r, 1200));
      session("-repo", "019a-old", cwd, 3600);
      const mine = session("-repo", "019a-mine", cwd);
      await new Promise((r) => setTimeout(r, 50));
      session("-elsewhere", "019a-elsewhere", join(home, "elsewhere"));
      assert.equal(ask_(tui.pid!).ok?.session, mine);
      session("-repo", "019a-other-tui", cwd);
      assert.match(ask_(tui.pid!).error!, /2 omp sessions in this folder since it started, maybe another omp's/);
    } finally {
      tui.kill();
    }
  });
});
