// A chat whose host speaks another version of the protocol (protocol.md "Versions"): within one version the chat
// works and says which side is older; further away it doesn't connect, says the same, and connects once that side is updated.
import { test } from "node:test";
import assert from "node:assert/strict";
import { answer, app, openChat, pass, user } from "./harness.ts";

const { PROTOCOL: N, protocolGap } = await import("../../herdr-app/mods/chat/connection.js");
const hosts = () => app.hc.filter(([command]) => command === "run");

test("versions: a host one version newer works, and the chat says to update this computer", async () => {
  const chat = await openChat({ items: [user("the plan"), answer("Here it is.")] });
  chat.host.v = N + 1;
  chat.host.hangUp();
  await pass(300);
  assert.match(chat.text, /the plan Here it is\./);
  assert.match(chat.text, /This computer runs an older pi-chat than this chat's host\. The chat works\. To update this computer, run bin\/install from your pi-chat checkout\./);
});

test("versions: a host one version older works, and the chat says to update the host", async () => {
  const chat = await openChat({ items: [user("the plan"), answer("Here it is.")] });
  chat.host.v = N - 1;
  chat.host.hangUp();
  await pass(300);
  assert.match(chat.text, /the plan Here it is\./);
  assert.match(chat.text, /This chat's host runs an older pi-chat than this computer\. The chat works\. To update the host, run bin\/install from your pi-chat checkout, then restart the chat\./);
  chat.host.v = N;
  chat.host.hangUp();
  await pass(300);
  assert.doesNotMatch(chat.text, /older pi-chat/);
});

test("versions: a host that refuses this computer's older version: the chat says so, and connects once updated", async () => {
  const chat = await openChat({ items: [user("the plan"), answer("Here it is.")] });
  chat.host.v = N + 2;
  chat.host.hangUp();
  await pass(3_000);
  assert.equal(chat.view.conn.status, "incompatible");
  assert.match(chat.text, /This computer runs a pi-chat too old for this chat's host, so the chat can't connect\. To update this computer, run bin\/install from your pi-chat checkout\./);
  await assert.rejects(chat.click("Restart"), "the host is newer: nothing to restart");
  chat.host.v = N + 1; // as if an install had updated the chat to N + 1
  await pass(3_000);
  assert.equal(chat.view.conn.status, "incompatible", "the chat asks an incompatible host again only every 30 s");
  await pass(30_000);
  assert.equal(chat.view.conn.status, "connected");
  assert.doesNotMatch(chat.text, /can't connect/);
});

test("versions: a host too old for this chat, from before version checks: the chat refuses it, and Restart replaces it", async () => {
  const chat = await openChat({ items: [user("the plan"), answer("Here it is.")] });
  Object.assign(chat.host, { v: N - 2, checksVersion: false });
  chat.host.hangUp();
  await pass(3_000);
  assert.equal(chat.view.conn.status, "incompatible");
  assert.match(chat.text, /This chat's host runs a pi-chat too old for this computer's, so the chat can't connect\. To update the host, run bin\/install from your pi-chat checkout, then click Restart\./);
  assert.equal(chat.host.requests("shutdown").length, 0, "the chat sends nothing to a host it refused");
  await chat.click("Restart");
  chat.host.stop(); // the killed host's port closes with it
  await pass(3_000);
  assert.deepEqual(app.ran.filter(([name]) => name === "terminal.kill"), [["terminal.kill", { terminal: "t1" }]]);
  assert.equal(hosts().length, 1, "the replacement starts on the same session");
});

test("versions: on a server, the chat names it", () => {
  assert.equal(protocolGap(N, "box"), null);
  assert.deepEqual(protocolGap(N + 1, "box"), { works: true, hostOlder: false,
    text: "This computer runs an older pi-chat than the host on box. The chat works. To update this computer, run bin/install box from your pi-chat checkout." });
  assert.deepEqual(protocolGap(N - 2, "box"), { works: false, hostOlder: true,
    text: "The host on box runs a pi-chat too old for this computer's, so the chat can't connect. To update the host, run bin/install box from your pi-chat checkout, then click Restart." });
  assert.equal(protocolGap(undefined, "box")?.hostOlder, true, "a host that doesn't say its version");
});
