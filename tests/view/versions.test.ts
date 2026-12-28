// A chat whose host speaks another version of the protocol (protocol.md "Versions"): the host refuses the chat, which says why.
import { test } from "node:test";
import assert from "node:assert/strict";
import { answer, app, openChat, pass, user } from "./harness.ts";

const { PROTOCOL: N } = await import("../../herdr-app/mods/chat/connection.js");
const hosts = () => app.hc.filter(([command]) => command === "run");

test("versions: a chat that its host refuses says why, and connects once the host speaks its version", async () => {
  for (const v of [N - 1, N + 1]) {
    const chat = await openChat({ chat: `c-${v}`, items: [user("the plan"), answer("Here it is.")] });
    chat.host.v = v;
    chat.host.hangUp();
    await pass(3_000);
    assert.equal(chat.view.conn.status, "incompatible");
    assert.match(chat.text, /The view and the host are from different builds\./);
    chat.host.v = N;
    await pass(3_000);
    assert.equal(chat.view.conn.status, "connected");
    assert.doesNotMatch(chat.text, /different builds/);
  }
});

test("versions: Restart replaces a host that refused the chat", async () => {
  const chat = await openChat({ items: [user("the plan"), answer("Here it is.")] });
  chat.host.v = N + 1;
  chat.host.hangUp();
  await pass(3_000);
  await chat.click("Restart");
  chat.host.stop(); // the killed host's port closes with it
  await pass(3_000);
  assert.deepEqual(app.ran.filter(([name]) => name === "terminal.kill"), [["terminal.kill", { terminal: "t1" }]]);
  assert.equal(hosts().length, 1, "the replacement starts on the same session");
});
