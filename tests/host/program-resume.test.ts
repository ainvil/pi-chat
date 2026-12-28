// The host tells herdr-core how to start it again (host/resume.ts), and what the host that comes back says about a run
// that was cut off.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { resumeCommand, resumeReport } from "../../host/resume.ts";
import { readRegistry } from "../../host/registry.ts";
import { Host, ROOT, idle, startHost } from "./harness.ts";

const TOKEN = "0123456789abcdef";

/** The report that a host printed, checked and read as herdr-core does it, or null. */
function reported(screen: string): { pid: number; argv: string[]; cwd: string } | null {
  const [, body, mac] = /\u001b\]7577;([^\u001b]*):mac=([0-9a-f]{64})\u001b\\/.exec(screen) ?? [];
  if (!body) return null;
  assert.equal(createHash("sha256").update(`${body}:${TOKEN}`).digest("hex"), mac);
  const fields = Object.fromEntries(body.split(":").map((pair) => [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)]));
  assert.ok(Math.abs(Number(fields.time) - Date.now() / 1000) < 60);
  const text = (s: string) => Buffer.from(s, "base64").toString("utf8");
  return { pid: Number(fields.pid), argv: fields.argv!.split(",").map(text), cwd: text(fields.cwd!) };
}

const inTerminal = { HC_TERMINAL_ID: "t7", HERDR_CHAT_HC: join(ROOT, "tests", "fake-hc", "hc.mjs"), OSC7577_TOKEN: TOKEN };

test("the command that starts a host again: its own, without the session, and with the variables that the chat gave it", () => {
  const env = { PI_CHAT_HOST_ENV: "PROXY,GONE,EMPTY", PROXY: "http://a=b c", EMPTY: "", HOME: "/home/me" };
  const host = join(ROOT, "bin", "herdr-chat-host");
  const start = ["/usr/bin/env", "PI_CHAT_HOST_ENV=PROXY,GONE,EMPTY", "PROXY=http://a=b c", "EMPTY=", host];
  const cases: [args: string[], resumed: string[]][] = [
    [["serve", "--chat", "c-1", "--session", "/s/a.jsonl"], ["serve", "--chat", "c-1"]],
    [["serve", "--session=/s/a.jsonl", "--chat", "c-1"], ["serve", "--chat", "c-1"]],
    // What follows `--` is Pi's.
    [["serve", "--chat", "c-1", "--", "--session", "x"], ["serve", "--chat", "c-1", "--", "--session", "x"]],
  ];
  for (const [args, resumed] of cases) assert.deepEqual(resumeCommand(args, env), [...start, ...resumed]);
  assert.equal(resumeCommand(["serve"], {}), null, "no chat started it that knows a resumed host");
});

test("a command that herdr-core would refuse is not reported", () => {
  const report = (argv: string[]) => resumeReport(argv, "/work", { pid: 7, token: TOKEN, now: Date.now() });
  assert.deepEqual(reported(report(["/bin/x", "ä b"])!), { pid: 7, argv: ["/bin/x", "ä b"], cwd: "/work" });
  assert.equal(report(["/bin/x", "two\nlines"]), null);
  assert.equal(report(["/bin/x", "y".repeat(8192)]), null);
  assert.equal(report(["/bin/x", ...Array<string>(64).fill("y")]), null);
});

test("herdr-core starts the host again with what it reported: the chat has its last session, and Pi never sees the token", async () => {
  const h = await startHost({ name: "resume-report", env: { ...inTerminal, PI_CHAT_HOST_ENV: "FAKE_PI_LOG,FAKE_PI_SPEED,HERDR_CHAT_GH" } });
  const c = h.client;
  await c.waitFor(idle, 10_000);
  await c.req("send", { text: "hello" });
  await c.waitFor((x) => idle(x) && x.items.some((i) => i.kind === "assistant"), 10_000);
  const { sessionFile } = c.state;
  const report = reported(h.screen)!;
  assert.equal(report.pid, h.proc.pid);
  assert.equal(report.cwd, h.cwd);
  await h.stop();

  const again = spawn(report.argv[0]!, report.argv.slice(1), { cwd: report.cwd, stdio: "ignore", env: { PATH: process.env.PATH, HOME: h.dir, ...inTerminal } });
  try {
    for (const until = Date.now() + 10_000; readRegistry(h.stateDir, h.chat)?.pid !== again.pid; ) {
      assert.ok(Date.now() < until && again.exitCode === null, "the host didn't come back");
      await new Promise((r) => setTimeout(r, 50));
    }
    const back = await h.connect();
    await back.waitFor((x) => idle(x) && x.items.some((i) => i.kind === "user" && i.text === "hello"), 10_000);
    assert.equal(back.state.sessionFile, sessionFile);
  } finally {
    again.kill("SIGTERM");
    await once(again, "exit");
  }
});

test("a host takes the token out of the environment of what it starts, and reports nothing without a chat that knows resumed hosts", async () => {
  const h = await startHost({ name: "resume-token", env: inTerminal, pi: join(ROOT, "tests", "fake-pi", "no-token.sh") });
  try {
    await h.client.waitFor(idle, 10_000); // that Pi fails to start with the token
    assert.equal(reported(h.screen), null);
  } finally {
    await h.stop();
  }
});

const COMPACTS = { prompts: [{ steps: [{ compaction: { duration: 60_000 } }] }] };
for (const [signal, phase, scenario] of [["SIGTERM", "working", "tools.json"], ["SIGKILL", "working", "tools.json"], ["SIGTERM", "compacting", COMPACTS]] as const) {
  test(`the host ended by ${signal} while Pi was ${phase}: the next one is idle and says that the run was interrupted, once`, async () => {
    const h = await startHost({ name: `resume-cut-${signal}-${phase}`, scenario, speed: 0.2 });
    await h.client.waitFor(idle, 10_000);
    await h.client.req("send", { text: "Look around the repo" });
    await h.client.waitFor((x) => x.state.phase === phase, 5_000);
    h.proc.kill(signal);
    await h.exited;
    const interrupted = (x: { items: any[] }) => x.items.filter((i) => i.kind === "notice" && /was interrupted/.test(i.text)).length;
    for (const times of [1, 0]) {
      const again = await new Host({ name: "resume-cut", scenario: "tools.json", dir: h.dir }).start();
      await again.client.waitFor(idle, 10_000);
      assert.equal(interrupted(again.client), times);
      await again.stop();
    }
  });
}
