// omp (oh-my-pi, `omp acp`) through the real host and a real client, on tests/fake-omp, which sends omp's own
// frames: a thinking option whose id (`thinking`) isn't its category (thought_level), the commands a moment after
// session/new answers, the session's spend in usage_update. Its HOME is the test's temp dir: the sessions (and
// the chat's locks beside them) live under $HOME/.omp/agent/sessions/.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync } from "node:fs";
import { join } from "node:path";
import { Host, idle, sleep, ROOT } from "./harness.ts";
import { lockPath } from "../../host/registry.ts";

const FAKE_OMP = join(ROOT, "tests", "fake-omp", "fake-omp.mjs");
chmodSync(FAKE_OMP, 0o755);

const answered = (re: RegExp) => (x: any) => idle(x) && x.items.some((i: any) => i.kind === "assistant" && re.test(i.text) && !i.streaming);
const errors = (c: any) => c.items.filter((i: any) => i.kind === "notice" && i.level === "error").map((i: any) => i.text);

async function start(name: string): Promise<Host> {
  const h = new Host({ name, provider: "omp", agent: FAKE_OMP });
  h.opts.env = { HOME: join(h.dir, "home"), PI_CODING_AGENT_DIR: "", XDG_DATA_HOME: "" };
  await h.start();
  await h.client.waitFor(idle, 10_000);
  return h;
}

test("omp: a chat of its own: its name, its / commands (sent after session/new), its thinking levels set by omp's option id, its cost, its session file", async () => {
  const h = await start("omp-chat");
  try {
    const c = h.client;
    assert.equal(c.state.provider, "omp");
    assert.equal(c.state.providerName, "omp");
    assert.equal(c.state.capabilities.steer, false);
    assert.equal(c.state.capabilities.cost, true);

    // omp's commands arrive 50 ms after session/new answers: the menu still gets them.
    await c.waitFor((x) => x.state.commands.some((y: any) => y.name === "usage" && y.source === "extension"), 3000, "omp's commands in the / menu");

    // The thinking picker: omp's levels, and a pick reaches omp (whose option is `thinking`, not thought_level).
    assert.deepEqual(c.state.capabilities.thinkingLevels, ["off", "auto", "low", "medium", "high"]);
    assert.equal(c.state.thinking, "medium");
    await c.req("set_thinking", { level: "high" });
    await c.waitFor((x) => x.state.thinking === "high", 3000, "thinking high");
    await c.req("set_model", { model: "omp/openai/gpt-5.6-sol" });
    await c.waitFor((x) => x.state.model?.id === "openai/gpt-5.6-sol", 3000, "model switched");
    await c.req("set_permission_mode", { mode: "plan" });
    await c.waitFor((x) => x.state.permissionMode === "plan", 3000, "plan mode");

    assert.equal(c.state.sessionFile, null, "no session file before the first turn");
    await c.req("send", { text: "look around" });
    await c.waitFor(answered(/Hello from omp/), 10_000, "answered");
    assert.equal(c.items.find((i: any) => i.kind === "tool")?.status, "done");
    await c.waitFor((x) => x.state.usage?.cost > 0, 3000, "the session's spend");
    assert.equal(c.state.usage.cost, 0.0125);

    const file = c.state.sessionFile as string;
    assert.match(file, new RegExp(`^${join(h.opts.env!.HOME!, ".omp", "agent", "sessions").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/[^/]+/[^/]+_019a0001-fake-omp\\.jsonl$`), file);
    assert.ok(existsSync(file) && existsSync(lockPath(file)), "the chat's lock is beside omp's session file");
    assert.deepEqual(errors(c), []);
    h.artifact("omp-chat");
  } finally {
    await h.stop();
  }
});

test("omp: /resume lists omp's sessions and reopens one, and /tui runs `omp --resume <id>`", async () => {
  const h = await start("omp-resume");
  try {
    const c = h.client;
    await c.req("send", { text: "ECHO: first session" });
    await c.waitFor(answered(/^ok: first session/), 10_000, "answered");
    const first = c.state.sessionFile as string;
    await c.req("new_session");
    await c.waitFor((x) => idle(x) && x.state.sessionFile === null && !x.items.some((i: any) => i.kind === "assistant"), 5000, "new session");

    let list = await c.req("sessions", { scope: "cwd" });
    for (let i = 0; list.loading && i < 50; i++) {
      await sleep(50);
      list = await c.req("sessions", { scope: "cwd" });
    }
    const s = list.sessions.find((x: any) => x.path === first);
    assert.ok(s, `listed by its file: ${JSON.stringify(list).slice(0, 400)}`);
    await c.req("switch_session", { path: s.path });
    await c.waitFor((x) => x.items.some((i: any) => i.kind === "assistant" && /ok: first session/.test(i.text)), 5000, "history");
    assert.equal(c.state.sessionFile, first);

    const { argv } = await c.req("handoff");
    assert.deepEqual(argv.slice(-2), ["--resume", "019a0001-fake-omp"], argv.join(" "));
    h.artifact("omp-resume");
  } finally {
    await h.stop();
  }
});
