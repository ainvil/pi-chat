// The lists that open over the composer: models, thinking levels, sessions, and messages to fork from.
import { test } from "node:test";
import assert from "node:assert/strict";
import { NOW, app, openChat, pass, refuse, settle } from "./harness.ts";
import type { ListedSession, SessionList } from "../../host/sessions.ts";

const MODELS = [
  { provider: "openai", id: "gpt-5", name: "GPT-5", enabled: true },
  { provider: "anthropic", id: "claude-opus", name: "Claude Opus", enabled: false },
  { provider: "anthropic", id: "claude-haiku", name: "Claude Haiku", enabled: true },
];
const session = (path: string, more: Partial<ListedSession> = {}): ListedSession =>
  ({ path, name: null, firstMessage: "", modified: NOW - 3 * 60_000, messageCount: 2, cwd: "/work", here: true, ...more });

test("models: the chip lists them, a tab per provider, and Enter sets the chosen one", async () => {
  const chat = await openChat({ answers: { models: { models: MODELS } } });
  await chat.click("Claude Haiku");
  assert.match(chat.text, /Model .*Favorites All Anthropic Openai .*GPT-5 ★ openai\/gpt-5/);
  assert.doesNotMatch(chat.text, /Claude Opus/);
  await chat.click("All");
  assert.match(chat.text, /Claude Haiku ★ anthropic\/claude-haiku .*Claude Opus anthropic\/claude-opus/);
  assert.doesNotMatch(chat.text, /not enabled/);
  await chat.click("Anthropic");
  assert.doesNotMatch(chat.text, /GPT-5/);
  await chat.type("opus");
  await chat.press("enter");
  assert.deepEqual(chat.host.requests("set_model"), [{ provider: "anthropic", modelId: "claude-opus" }]);
  await chat.type("x");
  assert.equal(chat.typed, "x", "the composer has the keyboard again");
});

test("models: the list opens on the model in use, and its key closes it again", async () => {
  const chat = await openChat({ answers: { models: { models: MODELS } } });
  await chat.press("ctrl-shift-m");
  await chat.press("enter");
  assert.deepEqual(chat.host.requests("set_model"), [{ provider: "anthropic", modelId: "claude-haiku" }]);
  await chat.press("ctrl-shift-m");
  assert.match(chat.text, /Favorites/);
  await chat.press("ctrl-shift-m");
  assert.doesNotMatch(chat.text, /Favorites/);
});

test("models: Ctrl+S stars a filtered row without picking it and removing the last star returns to All", async () => {
  const models = MODELS.map(m => ({ ...m, enabled: false }));
  const chat = await openChat({ answers: {
    models: { models },
    set_favorite: ({ favorite }: { favorite: boolean }) => ({ models: models.map(m => ({ ...m, enabled: favorite && m.id === "claude-opus" })) }),
  } });
  await chat.press("ctrl-shift-m");
  assert.doesNotMatch(chat.text, /Favorites|★|not enabled/);
  await chat.type("opus");
  await chat.press("ctrl-s");
  assert.deepEqual(chat.host.requests("set_favorite"), [{ provider: "anthropic", modelId: "claude-opus", favorite: true }]);
  assert.match(chat.text, /Favorites All .*Claude Opus ★/);
  await chat.click("Favorites");
  await chat.press("ctrl-s");
  assert.doesNotMatch(chat.text, /Favorites|★/);
  assert.match(chat.text, /Claude Opus anthropic/);
  assert.deepEqual(chat.host.requests("set_model"), []);
});

test("models: a long list says which part of it is in view, and moves with the keys", async () => {
  const models = Array.from({ length: 25 }, (_, i) => ({ provider: "acme", id: `m${i}`, name: `Model ${i}`, enabled: false }));
  const chat = await openChat({ answers: { models: { models } } });
  const chosen = () => chat.screen.all((el) => el.props.bg === app.theme.selected).map(({ el }) => chat.screen.read(el));
  await chat.click("Claude Haiku");
  assert.match(chat.text, /Model 0 .*Model 9 .* 1–10 of 25/);
  assert.deepEqual(chosen(), ["Model 0 acme/m0"]);
  await chat.press("up");
  assert.match(chat.text, /Model 15 .*Model 24 .* 16–25 of 25/);
  assert.deepEqual(chosen(), ["Model 24 acme/m24"]);
});

test("models: when the host can't list them, the chat says why", async () => {
  const chat = await openChat({ answers: { models: refuse("Pi is busy") } });
  await chat.press("ctrl-shift-m");
  assert.match(chat.text, /models: Pi is busy/);
});

test("thinking: a click sets a level, and Shift+Tab goes to the next one, round and round", async () => {
  const chat = await openChat();
  await chat.press("ctrl-shift-i");
  await chat.click("off");
  assert.deepEqual(chat.host.requests("set_thinking"), [{ level: "off" }]);
  await chat.press("shift-tab");
  await chat.host.patch({ state: { thinking: "high" } });
  await chat.press("shift-tab");
  assert.deepEqual(chat.host.requests("set_thinking").slice(1), [{ level: "high" }, { level: "off" }]);
});

test("thinking: where there is no level to choose, the chat says why", async () => {
  const chat = await openChat({ state: { thinkingLevels: [] } });
  const says: string[] = [];
  for (const state of [{}, { model: null, phase: "starting" as const }, { model: null, phase: "exited" as const }]) {
    await chat.host.patch({ state });
    await chat.press("shift-tab");
    says.push(chat.view.flashText.text);
  }
  assert.deepEqual(says, ["Pi has no thinking levels for this model", "Pi hasn't started yet", "Pi isn't running"]);
  assert.deepEqual(chat.host.requests("set_thinking"), []);
});

test("sessions: one of this folder opens in this chat, another folder's in a new tab", async () => {
  const here: SessionList = { sessions: [session("/s/1.jsonl", { name: "Fix the login" })], loading: null };
  const all: SessionList = { sessions: [session("/s/2.jsonl", { firstMessage: "Other\nproject", cwd: "/home/me/other", here: false })], loading: null };
  const chat = await openChat({ answers: { sessions: ({ scope }: { scope: string }) => (scope === "all" ? all : here) } });
  await chat.press("ctrl-shift-r");
  assert.match(chat.text, /Resume a session .*Fix the login 2 messages · 3m/);
  await chat.press("enter");
  assert.deepEqual(chat.host.requests("switch_session"), [{ path: "/s/1.jsonl" }]);

  await chat.press("ctrl-shift-r", "tab");
  assert.match(chat.text, /Other project ~\/other · 2 messages · 3m/);
  await chat.press("enter");
  const [name, args] = app.ran.at(-1)!;
  assert.equal(name, "tab.new");
  assert.deepEqual({ cwd: args.props.cwd, session: args.props.session, mod: args.mod }, { cwd: "/home/me/other", session: "/s/2.jsonl", mod: "pi-chat" });
  assert.notEqual(args.props.chat, "c-1");
});

test("sessions: the host searches, and an Enter before its answer waits for it", async () => {
  const pending: ((sessions: ListedSession[]) => void)[] = [];
  const chat = await openChat({ answers: { sessions: () => new Promise((resolve) => pending.push((sessions) => resolve({ sessions, loading: null }))) } });
  await chat.press("ctrl-shift-r");
  pending[0]!([session("/s/old.jsonl", { name: "Old" })]);
  await settle();
  await chat.type("lo");
  await chat.press("enter");
  assert.deepEqual(chat.host.requests("switch_session"), [], "the list on screen is not the answer to \"lo\"");
  pending[1]!([session("/s/l.jsonl", { name: "L" })]);
  pending[2]!([session("/s/login.jsonl", { name: "Login" }), session("/s/log.jsonl", { name: "Log" })]);
  await settle();
  assert.deepEqual(chat.host.requests("sessions").map((r) => r.query), ["", "l", "lo"]);
  assert.deepEqual(chat.host.requests("switch_session"), [{ path: "/s/login.jsonl" }]);
});

test("sessions: one found by a message shows the piece that matches, its words marked", async () => {
  const match = [{ text: "…the retry test is " }, { text: "flaky", hit: true as const }, { text: " on CI" }];
  const chat = await openChat({ answers: { sessions: { sessions: [session("/s/1.jsonl", { name: "Fix the login", match })], loading: null } } });
  await chat.press("ctrl-shift-r");
  assert.match(chat.text, /Fix the login 2 messages · 3m …the retry test is flaky on CI/);
  const marked = chat.screen.all((el) => el.props.text_color === app.theme.accent && el.props.font_semibold).map(({ el }) => chat.screen.read(el));
  assert.deepEqual(marked, ["flaky"]);
});

test("sessions: while the host still reads them, the list grows and the chosen row stays chosen", async () => {
  const lists: SessionList[] = [
    { sessions: [session("/s/b.jsonl", { name: "B" }), session("/s/d.jsonl", { name: "D" })], loading: { done: 2, total: 4 } },
    { sessions: ["a", "b", "c", "d"].map((x) => session(`/s/${x}.jsonl`, { name: x.toUpperCase() })), loading: null },
  ];
  const chat = await openChat({ answers: { sessions: () => lists.shift() } });
  await chat.press("ctrl-shift-r");
  assert.match(chat.text, /reading 2\/4…/);
  await chat.press("down");
  await pass(400);
  assert.doesNotMatch(chat.text, /reading/);
  await chat.press("enter");
  assert.deepEqual(chat.host.requests("switch_session"), [{ path: "/s/d.jsonl" }]);
});

test("fork: the chosen message comes back to the composer, in a session that ends before it", async () => {
  const chat = await openChat({ answers: { fork_points: { points: [{ id: "e2", text: "second\nquestion" }, { id: "e1", text: "first" }] }, fork: { text: "first" } },
    state: { commands: [{ name: "fork", description: "", source: "builtin", handler: "client" }] } });
  await chat.type("/fork");
  await chat.press("enter");
  assert.match(chat.text, /Fork from a message .*second question the last message .*first/);
  await chat.press("down", "enter");
  assert.deepEqual(chat.host.requests("fork"), [{ point: "e1" }]);
  assert.equal(chat.typed, "first");
});

test("a list closes on Esc, on its ✕, on a click elsewhere and on a click on its chip", async () => {
  const chat = await openChat();
  for (const close of [() => chat.press("escape"), () => chat.click("#picker-close"), async () => chat.screen.clickOutside("#picker-card"), () => chat.click("#chip-thinking")]) {
    await chat.press("ctrl-shift-i");
    assert.match(chat.text, /Thinking level/);
    await close();
    assert.doesNotMatch(chat.text, /Thinking level/);
    await pass(400);
  }
});
