// Devin (`devin acp`) through the real host and a real client, on tests/fake-devin, which sends Devin's own frames:
// bare session ids, its tool names in `_meta["cognition.ai/inferenceToolName"]`, a declined call as
// `_meta["cognition.ai/rejected"]`, a shell's exit as `_meta.terminal_exit`, <ref_file/> tags in replies (split
// across chunks), an approval that names its call only by id, and a `devin acp` that ignores EOF.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { idle, sleep } from "./harness.ts";
import { lockPath } from "../../host/registry.ts";
import { devinHost } from "../fake-devin/host.ts";
import { devinDataDir } from "../../host/providers/devin/sessions.ts";

const answered = (re: RegExp) => (x: any) => idle(x) && x.items.some((i: any) => i.kind === "assistant" && re.test(i.text) && !i.streaming);
const errors = (c: any) => c.items.filter((i: any) => i.kind === "notice" && i.level === "error").map((i: any) => i.text);
const refsDir = (home: string) => join(devinDataDir({ HOME: home }, home), "herdr-chat");

test("devin: a chat of its own: a reply with its file refs as links, a tool card by Devin's name for it, the session locked beside Devin's data", async () => {
  const h = await devinHost({ name: "devin-chat" });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    assert.equal(c.state.provider, "devin");
    assert.equal(c.state.providerName, "Devin");
    assert.equal(c.state.capabilities.steer, false);
    assert.equal(c.state.capabilities.cost, false);
    assert.deepEqual(c.state.capabilities.thinkingLevels, []);
    assert.equal(c.state.sessionFile, null, "nothing to resume before the first turn");

    // A chunk ends inside a tag (`<ref_sni`), another inside a path: each shows whole, as a link.
    await c.req("send", { text: "refs" });
    await c.waitFor(answered(/done/), 5000, "refs answered");
    const text = c.items.filter((i: any) => i.kind === "assistant").map((i: any) => i.text).join("");
    assert.equal(text, "See [review.md](</a b/review.md>) and [y.py:3-9](</x/y.py>), then [z.md](</z.md>) done <b>bold</b>.");

    // ACP's `kind` is "execute"; Devin's own name, exec, makes it a shell card with its exit code.
    await c.req("send", { text: "run echo out" });
    await c.waitFor(answered(/Done\./), 5000, "tool run answered");
    const tool = c.items.find((i: any) => i.kind === "tool");
    assert.equal(tool.title, "$ echo out");
    assert.equal(tool.status, "done");
    assert.match(tool.output, /out/);

    // A bare id has a ref of the chat's own, beside Devin's data dir: the lock goes there, never in the project.
    const file = c.state.sessionFile as string;
    assert.equal(file, join(refsDir(h.home), "fake-session-1"));
    assert.ok(existsSync(lockPath(file)), "the chat's lock is beside Devin's data");
    assert.deepEqual(errors(c), []);
    h.artifact("devin-chat");
  } finally {
    await h.stop();
  }
});

test("devin: an approval names its call by id only: the dialog shows the call, Allow runs it, Deny leaves a declined card", async () => {
  const h = await devinHost({ name: "devin-ask" });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    const asked = (x: any) => x.state.dialog?.method === "permission";
    await c.req("send", { text: "ask echo out" });
    await c.waitFor(asked, 5000, "first approval");
    let d = c.state.dialog;
    assert.equal(d.tool.title, "$ echo out");
    assert.deepEqual(d.choices.map((x: any) => x.id), ["allow_once", "allow_always", "reject_once"]);
    await c.req("dialog_answer", { dialog: d.id, choice: "allow_once" });
    await c.waitFor(answered(/Done\./), 5000, "allowed run answered");

    await c.req("send", { text: "ask rm -rf build" });
    await c.waitFor((x: any) => asked(x) && x.state.dialog.id !== d.id, 5000, "second approval");
    d = c.state.dialog;
    await c.req("dialog_answer", { dialog: d.id, choice: "reject_once" });
    await c.waitFor(answered(/Denied\./), 5000, "denied run answered");
    const denied = c.items.filter((i: any) => i.kind === "tool").at(-1);
    assert.equal(denied.title, "$ rm -rf build");
    assert.equal(denied.status, "declined", "a declined call, not a failed one");
    const answers = h.devinMessages().filter((m) => m.method === undefined && m.result?.outcome).map((m) => m.result.outcome.optionId);
    assert.deepEqual(answers, ["allow_once", "reject_once"]);
    h.artifact("devin-ask");
  } finally {
    await h.stop();
  }
});

test("devin: Esc stops a run and gives a held message back", async () => {
  const h = await devinHost({ name: "devin-abort" });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    await c.req("send", { text: "slow please" });
    await c.waitFor((x: any) => x.state.phase !== "idle", 3000, "working");
    assert.equal((await c.req("send", { text: "then this", mode: "followUp" })).disposition, "queued");
    assert.deepEqual((await c.req("abort")).restored, ["then this"]);
    await c.waitFor(idle, 5000, "idle after abort");
    assert.equal(h.requests("session/cancel").length, 1);
    assert.equal(h.requests("session/prompt").length, 1, "the held message never went to Devin");
  } finally {
    await h.stop();
  }
});

test("devin: model and mode come from its config options and change there; /resume lists the session by its title", async () => {
  const h = await devinHost({ name: "devin-settings" });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    assert.equal(c.state.model?.id, "fake-fast");
    assert.equal(c.state.permissionMode, "accept-edits");
    assert.deepEqual(c.state.capabilities.permissionModes.map((m: any) => m.id), ["accept-edits", "ask"]);
    await c.req("set_model", { model: "devin/fake-slow" });
    await c.waitFor((x: any) => x.state.model?.id === "fake-slow", 3000, "model fake-slow");
    assert.deepEqual(h.requests("session/set_config_option").map((m) => [m.params.configId, m.params.value]), [["model", "fake-slow"]]);
    await c.req("set_permission_mode", { mode: "ask" });
    await c.waitFor((x: any) => x.state.permissionMode === "ask", 3000, "mode ask");
    assert.deepEqual(h.requests("session/set_mode").map((m) => m.params.modeId), ["ask"]);
    await c.req("send", { text: "hello there" });
    await c.waitFor(answered(/Echo: hello there/), 5000);
    const r = await c.req("sessions", { scope: "cwd" });
    assert.ok(JSON.stringify(r).includes("hello there"), "the session is listed by its title");
  } finally {
    await h.stop();
  }
});

test("devin: a devin without session/set_config_option (-32601) gets the model by session/set_model", async () => {
  const h = await devinHost({ name: "devin-set-model", noConfigOption: true });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    await c.req("set_model", { model: "devin/fake-slow" });
    await c.waitFor((x: any) => x.state.model?.id === "fake-slow", 3000, "model fake-slow");
    assert.deepEqual(h.requests("session/set_model").map((m) => m.params.modelId), ["fake-slow"]);
  } finally {
    await h.stop();
  }
});

test("devin: Devin exits mid-turn: the run closes, a held message comes back, the next send starts it again", async () => {
  const h = await devinHost({ name: "devin-crash" });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    await c.req("send", { text: "crash now" });
    await c.waitFor((x: any) => x.state.phase === "working", 3000, "working");
    assert.equal((await c.req("send", { text: "held one" })).disposition, "queued");
    await c.waitFor((x: any) => x.state.phase === "exited", 8000, "exited");
    assert.match(c.state.error ?? "", /crashing mid-turn|exited/);
    assert.ok(c.items.every((i: any) => !i.streaming), "nothing left streaming");
    await c.waitFor((x: any) => /held one/.test(x.state.editorText ?? ""), 3000, "the held message back in the composer");
    assert.equal(h.requests("session/prompt").length, 1, "the held message was not sent to the dead agent");
    const r = await c.req("send", { text: "back again" });
    assert.ok(["started", "pending"].includes(r.disposition));
    await c.waitFor(answered(/Echo: back again/), 10_000, "answered after the restart");
  } finally {
    await h.stop();
  }
});

test("devin: /new during a run: the old run's late reply doesn't end the next run", async () => {
  const h = await devinHost({ name: "devin-new-mid-run" });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    await c.req("send", { text: "late reply" });
    await c.waitFor((x: any) => x.state.phase === "working", 3000, "working");
    await c.req("new_session");
    await c.waitFor(idle, 3000, "idle on the new session");
    await c.req("send", { text: "slow next" });
    await c.waitFor((x: any) => x.state.phase === "working", 3000, "the next run works");
    // The first run answers 800 ms after it started: well before this.
    await sleep(1200);
    assert.equal(c.state.phase, "working", "the next run is still working");
    await c.req("abort");
    await c.waitFor(idle, 5000, "idle after abort");
  } finally {
    await h.stop();
  }
});

test("devin: stopping the host ends a `devin acp` that ignores EOF (it would hold the session for the next host)", async () => {
  const h = await devinHost({ name: "devin-stop", ignoreEof: true });
  let pid = 0;
  try {
    await h.client.waitFor(idle, 10_000);
    pid = Number(readFileSync(h.devinPidFile, "utf8"));
    assert.ok(pid > 0);
  } finally {
    await h.stop();
  }
  const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
  for (const t0 = Date.now(); alive() && Date.now() - t0 < 5000;) await sleep(50);
  assert.equal(alive(), false, "the agent process is gone");
});

test("devin: a session handed over as a path loads its bare id and shows the history", async () => {
  const h = await devinHost({ name: "devin-resume", seed: "popular-puck", session: "/some/folder/popular-puck" });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    assert.equal(h.requests("session/load")[0].params.sessionId, "popular-puck");
    assert.equal(h.requests("session/new").length, 0, "no new session was started");
    await c.waitFor((x: any) => x.items.some((i: any) => i.kind === "assistant" && /first answer/.test(i.text)), 5000, "history shown");
    assert.ok(c.items.some((i: any) => i.kind === "user" && /first question/.test(i.text)));
    await c.req("send", { text: "and now?" });
    await c.waitFor(answered(/Echo: and now\?/), 5000);
  } finally {
    await h.stop();
  }
});

test("devin: a session another devin has open: the chat shows the conflict, not an error", async () => {
  const h = new (await import("../fake-devin/host.ts")).DevinHost({ name: "devin-busy", provider: "devin", agent: (await import("../fake-devin/host.ts")).FAKE_DEVIN, session: "/x/busy-one" });
  h.opts.env = { HOME: h.home, XDG_DATA_HOME: "", APPDATA: "", FAKE_DEVIN_SEED: "busy-one", FAKE_DEVIN_BUSY: "busy-one" };
  await h.start();
  try {
    const c = h.client;
    await c.waitFor((x: any) => x.state.phase === "conflict", 10_000, "conflict");
    assert.match(c.items.filter((i: any) => i.kind === "notice").map((i: any) => i.text).join("\n"), /open in another Devin process/);
    assert.deepEqual(errors(c), []);
  } finally {
    await h.stop();
  }
});
