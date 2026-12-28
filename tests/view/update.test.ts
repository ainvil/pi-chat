// A chat that runs an older pi-chat than the one installed (update.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { NOW, answer, app, openChat, pass, user } from "./harness.ts";
import type { Chat } from "./harness.ts";

const { older, quiet } = await import("../../herdr-app/mods/chat/update.js");
const hosts = () => app.hc.filter(([command]) => command === "run");
const CONFIG = { host: "/opt/pi-chat/bin/herdr-chat-host", version: "2.0.0", build: "b2", installedAt: NOW + 1_000 };

/** An open chat, and then an install: the mods reload, so the chat links up again. */
async function openThenInstall(options = {}): Promise<Chat> {
  const chat = await openChat({ items: [user("the plan"), answer("Here it is.")], ...options });
  app.files.set(`${app.appHome}/mods/pi-chat/config.json`, JSON.stringify(CONFIG));
  chat.host.hangUp();
  await pass(300);
  return chat;
}

test("update: the bar restarts the chat on the same session, once Pi is done", async () => {
  const chat = await openThenInstall({ state: { phase: "working" } });
  assert.match(chat.text, /pi-chat 2\.0\.0 is installed\. This chat still runs the version from before/);
  await chat.click("Restart");
  await pass(2_000);
  assert.match(chat.text, /this chat restarts when Pi is done/);
  assert.equal(chat.host.requests("shutdown").length, 0);

  await chat.host.patch({ state: { phase: "idle" } });
  await pass(500);
  assert.equal(chat.host.requests("shutdown").length, 1);
  chat.host.send({ t: "bye", reason: "shutdown" });
  chat.host.stop();
  await pass(1_000);
  assert.doesNotMatch(chat.text, /moved to another chat/);
  assert.deepEqual(hosts().map((args) => args[args.indexOf("--session") + 1]), ["/sessions/s1.jsonl"]);

  Object.assign(chat.host, { build: { ...chat.host.build, version: "2.0.0", build: "b2" }, pid: 5151, port: 4101 });
  chat.host.start(app.terminals.at(-1)!.address);
  await pass(2_500);
  assert.match(chat.text, /the plan Here it is\. .*Restarted on pi-chat 2\.0\.0/);
  assert.doesNotMatch(chat.text, /is installed/);
});

test("update: /reload on a chat that runs an older version restarts all of it, not only Pi", async () => {
  const chat = await openThenInstall();
  await chat.command("/reload");
  assert.match(chat.text, /Restarting on pi-chat 2\.0\.0/);
  await pass(500);
  assert.equal(chat.host.requests("shutdown").length, 1);
  assert.deepEqual(chat.host.requests("send"), []);

  const busy = await openThenInstall({ chat: "c-2", state: { phase: "working" } });
  await busy.command("/reload");
  assert.match(busy.text, /Restarts on pi-chat 2\.0\.0 when Pi is done/);
});

test("update: an old host that doesn't end is ended for it", async () => {
  const chat = await openThenInstall();
  await chat.click("Restart");
  await pass(500);
  assert.equal(chat.host.requests("shutdown").length, 1);
  app.servers.clear();
  chat.host.hangUp();
  await pass(6_000);
  assert.deepEqual(app.ran.filter(([name]) => name === "terminal.kill"), [["terminal.kill", { terminal: "t1" }]]);
  await pass(1_000);
  assert.equal(hosts().length, 1);
});

test("update: a host started after the install runs the new code, whatever its build says", () => {
  const host = (build: string, startedAt: number) => older({ build, startedAt }, { build: "b2", installedAt: 100 });
  assert.deepEqual([host("b1", 50), host("b2", 50), host("b1", 150)], [true, false, false]);
  assert.equal(older({ build: "b1" }, {}), false, "an install that doesn't say its build");
  assert.equal(older(null, { build: "b2" }), false);
});

test("update: nothing that a restart would lose is at stake", () => {
  const state = { phase: "idle", dialog: null, dialogsPending: 0, queue: { steering: [], followUp: [] } };
  assert.equal(quiet(state, "t1"), true);
  assert.equal(quiet({ ...state, phase: "exited" }, "t1"), true);
  assert.equal(quiet({ ...state, phase: "working" }, "t1"), false);
  assert.equal(quiet({ ...state, phase: "compacting" }, "t1"), false);
  assert.equal(quiet({ ...state, dialog: { id: "d" } }, "t1"), false);
  assert.equal(quiet({ ...state, queue: { steering: [], followUp: ["later"] } }, "t1"), false);
  app.terminals = [{ address: "t2", state: "live", labels: {}, parent: "t1" }];
  assert.equal(quiet(state, "t1"), false, "an agent that this one started still runs");
  app.terminals[0]!.state = "exited";
  assert.equal(quiet(state, "t1"), true);
});
