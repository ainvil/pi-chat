// Opening a subagent's conversation from the list above the composer, and going back to the chat.
import { test } from "node:test";
import assert from "node:assert/strict";
import { answer, cx, openChat, pass, refuse, tool, user } from "./harness.ts";
import type { Chat, ChatOptions } from "./harness.ts";

const talk = (n: number) => Array.from({ length: n }, (_, i) => user(`question ${i}`));
const LIST = { key: "subagents", placement: "aboveEditor" as const, lines: [[{ text: "Explore · Find the lock" }], [{ text: "Plan · Plan the fix · waiting" }]], opens: ["a:1", null] };
const record = (items: object[], more = {}) => ({ t: "subagent", subagent: "a:1", name: "Explore · Find the lock", state: { phase: "working", cwd: "/tree" }, items, hasOlder: false, ...more });

/** A chat with an open list of subagents. The host answers a request to open the first one with these items. */
async function listed(items: object[], options: ChatOptions = {}): Promise<Chat> {
  const chat: Chat = await openChat({
    ...options, state: { widgets: [LIST], ...options.state }, answers: { open_subagent: () => chat.host.send(record(items)), ...options.answers },
  });
  await chat.click("#widget-subagents");
  return chat;
}
const open = (chat: Chat) => chat.click("#subagent-a:1");

test("a click on a subagent shows its conversation in place of the chat's, without a composer, and Back returns to the place where the person was reading", async () => {
  const chat = await listed([user("Find the lock", { from: "the main agent" }), answer("It is in lock.ts.")], { items: talk(100) });
  chat.screen.wheel("#herdr-chat-timeline", 2_000);
  const reading = chat.text.match(/question \d+/g);
  assert.ok(!reading!.includes("question 99"));
  await open(chat);
  assert.deepEqual(chat.host.requests("open_subagent"), [{ subagent: "a:1" }]);
  assert.match(chat.text, /Back Explore · Find the lock .*It is in lock\.ts\./s);
  assert.doesNotMatch(chat.text, /question|Edit/);
  assert.equal(chat.screen.has("#herdr-chat-timeline"), false);
  assert.equal(chat.screen.has("#widget-subagents"), false);

  // Both conversations go on.
  await chat.host.patch({ upsert: [answer("The chat's newest.")] });
  chat.host.send({ t: "subagent_patch", subagent: "a:1", state: { phase: "idle" }, upsert: [answer("It holds a PID.")], remove: [] });
  await pass(50);
  assert.match(chat.text, /It holds a PID\./);
  assert.doesNotMatch(chat.text, /newest/);

  await chat.click("#subagent-back");
  assert.equal(chat.host.requests("close_subagent").length, 1);
  assert.deepEqual(chat.text.match(/question \d+/g), reading);
  assert.doesNotMatch(chat.text, /lock\.ts/);
  await chat.click("#latest");
  assert.match(chat.text, /The chat's newest\./);
});

test("Esc goes back, and the draft in the composer is still there", async () => {
  const chat = await listed([user("Find the lock")], { items: talk(3), state: { phase: "working" } });
  await chat.type("a draft");
  await open(chat);
  await chat.press("x", "enter", "escape");
  assert.match(chat.text, /question 2/);
  assert.equal(chat.typed, "a draft");
  assert.deepEqual([chat.host.requests("abort"), chat.host.requests("send")], [[], []]);
  await chat.type("!");
  assert.equal(chat.typed, "a draft!");
});

test("a question that arrives meanwhile shows there, and is answered there by keys or by clicks", async () => {
  const chat = await listed([user("Find the lock")], { items: talk(3) });
  await chat.type("a draft");
  await open(chat);
  const ask = (id: string) => ({ dialog: { id, title: "Delete it?", method: "select" as const, options: ["Yes", "No"].map((text, i) => ({ id: String(i), text })) }, dialogsPending: 1 });
  await chat.host.patch({ state: ask("d1") });
  assert.match(chat.text, /Find the lock .*Delete it\?/s);
  await chat.press("down", "enter");
  await chat.host.patch({ state: ask("d2") });
  await chat.click("1 Yes");
  await chat.host.patch({ state: ask("d3") });
  await chat.press("escape");
  assert.deepEqual(chat.host.requests("dialog_answer"), [{ dialog: "d1", option: "1" }, { dialog: "d2", option: "0" }, { dialog: "d3", cancelled: true }]);
  await chat.host.patch({ state: { dialog: null, dialogsPending: 0 } });
  await chat.press("enter");
  assert.match(chat.text, /Back Explore/);
  assert.deepEqual(chat.host.requests("send"), []);
  assert.equal(chat.typed, "a draft");
});

test("a question that asks for text gets the keyboard, and the conversation gets it back", async () => {
  const chat = await listed([user("Find the lock")]);
  await open(chat);
  await chat.host.patch({ state: { dialog: { id: "d1", title: "Which name?", method: "input" }, dialogsPending: 1 } });
  await chat.type("main");
  await chat.press("enter");
  assert.deepEqual(chat.host.requests("dialog_answer"), [{ dialog: "d1", value: "main" }]);
  await chat.host.patch({ state: { dialog: null, dialogsPending: 0 } });
  await chat.press("escape");
  assert.equal(chat.screen.has("#subagent-back"), false);
});

test("a subagent that can't be opened says why, and a failed request leaves the chat as it is", async () => {
  const chat = await listed([], { items: talk(3), answers: { open_subagent: refuse("no conversation") } });
  const [line] = chat.screen.all((el) => el.props.id === "subagent").map(({ el }) => el);
  assert.match(line!.props.tooltip, /can't be opened: it hasn't started yet/);
  assert.equal("on_click" in line!.handlers, false);
  await open(chat);
  assert.match(chat.text, /question 2 .*Couldn't open the subagent: no conversation/s);
});

test("a list without conversations to open, such as another extension's: it shows, and a click does nothing", async () => {
  const { opens: _, ...plain } = LIST;
  const chat = await openChat({ state: { widgets: [plain] } });
  await chat.click("#widget-subagents");
  assert.match(chat.text, /Explore · Find the lock Plan · Plan the fix · waiting/);
  assert.equal(chat.screen.all((el) => String(el.props.id ?? "").startsWith("subagent")).length, 0);
});

test("older messages, a tool's full output and the folder of a file are the subagent's", async () => {
  const cut = tool("cat big", { output: "the end", outputTruncated: true });
  const items = [cut, ...talk(60), tool("src/a.ts", { name: "read", detail: { type: "read", path: "src/a.ts" } as any })];
  const older = user("the task");
  const chat = await listed([], { items: talk(3), answers: { open_subagent: () => chat.host.send(record(items, { hasOlder: true })), history: { items: [older], hasOlder: false }, tool_output: { text: "all of it" } } });
  await open(chat);
  chat.screen.wheel("#herdr-chat-subagent", 100_000);
  assert.match(chat.text, /cat big/);
  await pass(1_000);
  chat.screen.wheel("#herdr-chat-subagent", 100_000);
  assert.deepEqual(chat.host.requests("history"), [{ subagent: "a:1", before: cut.id, limit: 100 }]);
  assert.match(chat.text, /the task/);
  chat.view.more(cut.id, cx);
  await pass(50);
  assert.deepEqual(chat.host.requests("tool_output"), [{ subagent: "a:1", item: cut.id }]);
  chat.view.control(`open:${items.at(-1)!.id}`, cx);
  await pass(50);
  assert.equal(chat.view.lastOpen.path, "/tree/src/a.ts");
});

test("after a lost connection, the view asks for the subagent again; if the host doesn't know it any more, the chat comes back", async () => {
  const chat = await listed(Array.from({ length: 80 }, (_, i) => user(`step ${i}`)), { items: talk(3) });
  await open(chat);
  chat.text;
  chat.screen.wheel("#herdr-chat-subagent", 1_000);
  const reading = chat.text.match(/step \d+/g);
  assert.ok(!reading!.includes("step 79"));
  chat.host.hangUp();
  await pass(3_000);
  assert.equal(chat.host.requests("open_subagent").length, 2);
  assert.match(chat.text, /Back Explore/);
  assert.deepEqual(chat.text.match(/step \d+/g), reading);
  chat.host.answers.open_subagent = refuse("no conversation");
  chat.host.hangUp();
  await pass(3_000);
  assert.match(chat.text, /question 2/);
  assert.equal(chat.screen.has("#subagent-back"), false);
});

test("text selected in a subagent's answer can be copied, but not quoted: there is no composer", async () => {
  const chat = await listed([answer("It is in lock.ts.")]);
  await open(chat);
  assert.equal(chat.view.quote.offered, false);
  await chat.press("escape");
  assert.equal(chat.view.quote.offered, true);
});

test("the minimap shows the turns of the conversation that is on screen", async () => {
  const all = Array.from({ length: 40 }, (_, i) => user(`step ${i}`));
  const own = talk(60);
  const turns = ({ subagent }: any) => ({ turns: (subagent ? all : own).map((x) => ({ id: x.id, prompt: x.text })) });
  const history = () => ({ items: all.slice(0, 20), hasOlder: false });
  const chat: Chat = await listed([], { items: own, answers: { turns, history, open_subagent: () => chat.host.send(record(all.slice(20), { hasOlder: true })) } });
  const settled = async () => {
    for (let i = 0; i < 3; i++) {
      void chat.screen;
      await pass(600);
    }
  };
  const seen = () => { const { turns, current } = chat.view.minimap.dump(); return { turns, current }; };
  await settled();
  assert.deepEqual(seen(), { turns: 60, current: 59 });
  await open(chat);
  await settled();
  assert.deepEqual(seen(), { turns: 40, current: 39 });
  assert.deepEqual(chat.host.requests("turns").at(-1), { subagent: "a:1" });
  chat.view.dragTo(all[5]!.id, cx); // a turn that isn't loaded
  await settled();
  const [page, ...newer] = chat.host.requests("history");
  assert.ok(newer.every((r) => r.subagent === "a:1"));
  assert.deepEqual(page, { subagent: "a:1", around: all[5]!.id, limit: 100 });
  assert.equal(seen().current, 5);
  await chat.click("#subagent-back");
  await settled();
  assert.deepEqual(seen(), { turns: 60, current: 59 });
});
