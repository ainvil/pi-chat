// The chats that the agent proposes (protocol.md v3.17): Start, Dismiss, and what a card says after the session opens again.
//
// What could go wrong: two clicks open two chats; a card offers Start again in another chat on the session, or in a fork of it;
// a start that fails looks like one that worked, or like one that never began.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { proposalOf } from "../../host/proposals.ts";
import { Host, type HostOptions } from "./harness.ts";

const idle = (c: any) => c.state.phase === "idle";
const cards = (h: Host) => h.items("tool").filter((it) => it.detail.type === "proposal");
const card = (h: Host, n: number) => cards(h)[n].detail;
const tabs = (c: any) => c.records.filter((r: any) => r.t === "open_chat");

async function begin(t: TestContext, name: string, opts: Partial<HostOptions> = {}): Promise<Host> {
  const h = await new Host({ name, scenario: "proposals.json", ...opts }).start();
  t.after(() => h.stop());
  await h.client.waitFor(idle);
  return h;
}

/** A chat in which the agent has proposed its three chats. */
async function proposed(t: TestContext, name: string): Promise<Host> {
  const h = await begin(t, name);
  await h.client.req("send", { text: "look around" });
  await h.client.waitFor((c) => idle(c) && cards(h).length === 3 && h.items("assistant").at(-1)?.text === "I proposed three chats.");
  assert.deepEqual(cards(h).map((it) => it.detail.state), ["open", "open", "open"]);
  return h;
}

/** The host that Herdr would start in the new tab. */
const child = (t: TestContext, h: Host, chat: string) => begin(t, "child", { dir: h.dir, chat });

test("Start opens one tab in the background through the view that asked, and sends the first message there", async (t) => {
  const h = await proposed(t, "propose-start");
  const other = await h.connect("mod", { openChat: true });
  const mine = await h.connect("mod", { openChat: true });
  const item = cards(h)[0].id;
  const clicks = await Promise.allSettled([mine.req("start_proposal", { item }), mine.req("start_proposal", { item })]);
  assert.deepEqual(clicks.map((x) => x.status).sort(), ["fulfilled", "rejected"]);
  assert.match(String((clicks.find((x) => x.status === "rejected") as PromiseRejectedResult).reason), /started already/);
  const [tab, ...more] = tabs(mine);
  assert.deepEqual([more.length, tabs(other).length, tab.cwd, tab.background], [0, 0, "/tmp", true]);
  // The card is read from h.client, a connection of its own, which can get the update after `mine` has its reply.
  await h.client.waitFor(() => card(h, 0).state !== "open", undefined, "the card's update");
  assert.deepEqual([card(h, 0).state, card(h, 0).chat, card(h, 1).state], ["starting", tab.chat, "open"]);

  const c = await child(t, h, tab.chat);
  await h.client.waitFor(() => card(h, 0).state === "started", 20_000, "the start");
  assert.equal(card(h, 0).problem, undefined);
  await c.client.waitFor((x) => idle(x) && c.items("assistant").length);
  assert.deepEqual(c.items("user").map((u) => [u.text, u.from]), [["Fix the flaky login test in tests/login.ts.", h.chat]]);
  await assert.rejects(mine.req("start_proposal", { item }), /started already/);
  await assert.rejects(mine.req("dismiss_proposal", { item }), /started already/);
  assert.equal(tabs(mine).length, 1);
});

test("Dismiss is final, and a start that can't open a tab leaves the card as it was", async (t) => {
  const h = await proposed(t, "propose-dismiss");
  const [one, two, three] = cards(h).map((it) => it.id);
  await assert.rejects(h.client.req("start_proposal", { item: one }), /No chat view is connected/);
  const view = await h.connect("mod", { openChat: true });
  await view.req("dismiss_proposal", { item: two });
  await h.client.waitFor(() => card(h, 1).state !== "open", undefined, "the card's update");
  await assert.rejects(view.req("start_proposal", { item: two }), /dismissed already/);
  await assert.rejects(view.req("start_proposal", { item: three }), /\/nowhere\/at\/all doesn't exist/);
  await assert.rejects(view.req("start_proposal", { item: h.items("tool")[0].id }), /No such proposal/);
  assert.deepEqual(cards(h).map((it) => it.detail.state), ["open", "dismissed", "open"]);
  assert.equal(tabs(view).length, 0);
});

test("a skill that the new chat doesn't have: the card says so, and no message is sent", async (t) => {
  const h = await proposed(t, "propose-skill");
  const view = await h.connect("mod", { openChat: true });
  await view.req("start_proposal", { item: cards(h)[1].id });
  const c = await child(t, h, tabs(view)[0].chat);
  await h.client.waitFor(() => card(h, 1).state === "started", 40_000, "the start");
  assert.equal(card(h, 1).problem, "The first message wasn't sent. Pi has no /skill:typo in the new chat's folder.");
  assert.equal(c.items("user").length, 0);
});

test("an outcome that the host can't read: the card says so after a reopen, and Start opens nothing", async (t) => {
  const h = await proposed(t, "propose-unreadable");
  await h.client.req("dismiss_proposal", { item: cards(h)[0].id });
  const session = h.client.state.sessionFile;
  await h.stop();
  writeFileSync(join(h.stateDir, "proposals", "11111111-1111-4111-8111-111111111111.json"), "{");
  const again = await begin(t, "propose-unreadable-again", { dir: h.dir, chat: "c-again", session });
  await again.client.waitFor(() => cards(again).length === 3);
  assert.match(card(again, 0).problem, /can't read whether/);
  assert.equal(card(again, 1).problem, undefined);
  const view = await again.connect("mod", { openChat: true });
  await assert.rejects(view.req("start_proposal", { item: cards(again)[0].id }));
  assert.equal(tabs(view).length, 0);
});

test("the cards keep their state in another chat that opens the session, and in a fork", async (t) => {
  const h = await proposed(t, "propose-reopen");
  const view = await h.connect("mod", { openChat: true });
  const { chat } = await view.req("start_proposal", { item: cards(h)[0].id });
  await view.req("dismiss_proposal", { item: cards(h)[1].id });
  const states = (x: Host) => cards(x).map((it) => [it.detail.state, it.detail.chat]);
  const kept = [["started", chat], ["dismissed", undefined], ["open", undefined]];
  const session = h.client.state.sessionFile;
  await h.client.req("send", { text: "and now?" });
  await h.client.waitFor((c) => idle(c) && h.items("user").length === 2);
  // This host ends before the new chat ever answers.
  await h.stop();

  const again = await begin(t, "propose-again", { dir: h.dir, chat: "c-again", session });
  await again.client.waitFor(() => cards(again).length === 3);
  assert.deepEqual(states(again), kept);
  assert.match(card(again, 0).problem, /may not have reached/);
  const { points } = await again.client.req("fork_points");
  await again.client.req("fork", { point: points[0].id });
  await again.client.waitFor((c) => c.state.sessionFile !== session && idle(c) && cards(again).length === 3);
  assert.deepEqual(states(again), kept);
  assert.deepEqual(readdirSync(join(h.stateDir, "proposals")).sort(), ["11111111-1111-4111-8111-111111111111.json", "22222222-2222-4222-8222-222222222222.json"]);
});

test("two chats show the same proposal: only one of them can start it", async (t) => {
  const h = await proposed(t, "propose-twice");
  await h.client.req("send", { text: "and now?" });
  await h.client.waitFor((c) => idle(c) && h.items("user").length === 2);
  const session = h.client.state.sessionFile;
  const { points } = await h.client.req("fork_points");
  await h.client.req("fork", { point: points[0].id });
  await h.client.waitFor((c) => c.state.sessionFile !== session && idle(c) && cards(h).length === 3);
  const other = await begin(t, "propose-other", { dir: h.dir, chat: "c-other", session });
  await other.client.waitFor(() => cards(other).length === 3);
  const views = [await h.connect("mod", { openChat: true }), await other.connect("mod", { openChat: true })];
  await views[0]!.req("start_proposal", { item: cards(h)[0].id });
  await assert.rejects(views[1]!.req("start_proposal", { item: cards(other)[0].id }), /started already/);
  await other.client.waitFor(() => card(other, 0).state === "started");
  assert.deepEqual([card(other, 0).chat, tabs(views[1]!).length], [tabs(views[0]!)[0].chat, 0]);
});

test("a proposal in a session's file: only one with a UUID and every text counts", () => {
  const ok = { id: "11111111-1111-4111-8111-111111111111", title: "a", reason: "b", folder: "/c", message: "d" };
  const read = (proposal: unknown) => proposalOf({ details: { proposal } });
  assert.deepEqual(read(ok), ok);
  for (const bad of [{ ...ok, id: "../../chats/c-1" }, { ...ok, id: 1 }, { ...ok, message: undefined }, null, "x"]) assert.equal(read(bad), null);
  assert.equal(proposalOf(undefined), null);
});
