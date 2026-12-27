// Going from turn to turn: a prompt far above is reached without loading what is in between.
import { test } from "node:test";
import assert from "node:assert/strict";
import { answer, app, cx, dice, later, notice, openChat, pass, refuse, settle, thinking, tool, user } from "./harness.ts";
import type { Answer, Chat } from "./harness.ts";
import type { WireItem } from "../../host/timeline.ts";

const TIMELINE = "#herdr-chat-timeline";

/** A chat whose host has `turns` turns, and sends the newest 200 items at first. */
async function longChat(turns = 200, answers: Record<string, Answer> = {}) {
  const all: WireItem[] = Array.from({ length: turns }, (_, i) => [user(`question ${i}.`), tool(`ls ${i}`), thinking("hm"), answer(`answer ${i}.`)]).flat();
  const chat: Chat = await openChat({
    items: all.slice(-200), hasOlder: all.length > 200,
    answers: {
      turns: () => ({ turns: all.filter((x) => x.kind === "user").map((x) => ({ id: x.id, prompt: x.text })) }),
      history: ({ before, after, around, limit }: any) => {
        const at = all.findIndex((x) => x.id === (before ?? after ?? around));
        const from = before ? Math.max(0, at - limit) : after ? at + 1 : Math.max(0, at - limit / 4);
        const items = structuredClone(all.slice(from, before ? at : from + limit));
        return { items, hasOlder: from > 0 };
      },
      ...answers,
    },
  });
  const prompt = (i: number) => all.filter((x) => x.kind === "user")[i]!.id;
  const say = async (item: WireItem) => {
    all.push(item);
    await chat.host.patch({ upsert: [item] });
  };
  return { chat, all, prompt, say };
}

/** Where a prompt is, in points from the top of the timeline. */
const y = (chat: Chat, id: string): number | undefined => (void chat.screen, chat.view.timeline.rowAt(id)?.y);
const step = async (chat: Chat, ...dirs: (-1 | 1)[]) => {
  for (const dir of dirs) chat.view.stepTurn(dir, cx);
  await pass(100);
};
const goTo = async (chat: Chat, id: string) => {
  chat.view.jumpTo(id, cx);
  await pass(100);
};

test("a jump to the first prompt asks for one page, and puts the prompt at the top", async () => {
  const { chat, prompt } = await longChat();
  await goTo(chat, prompt(0));
  assert.equal(y(chat, prompt(0)), 0);
  assert.match(chat.text, /question 0\./);
  assert.deepEqual(chat.host.requests("history"), [{ around: prompt(0), limit: 100 }]);
});

test("with a compaction's summary open at the end, a step back leads to the prompt above the view", async () => {
  const { chat, say } = await longChat();
  const compacted = notice("Compacted the conversation.", { level: "info", source: "compaction", summary: "The questions so far." });
  await say(compacted);
  await chat.click("Compacted the conversation.");
  void chat.screen;
  assert.equal(chat.view.timeline.pin, compacted.id);
  const above = chat.view.timeline.promptFrom(-1);
  assert.ok(above);
  await step(chat, -1);
  assert.equal(y(chat, above), 0);
});

test("with a compaction's summary open at the end, another session shows its end", async () => {
  const { chat, say } = await longChat();
  const compacted = notice("Compacted the conversation.", { level: "info", source: "compaction", summary: "The questions so far." });
  await say(compacted);
  await chat.click("Compacted the conversation.");
  void chat.screen;
  assert.equal(chat.view.timeline.sticky, false);
  const items = Array.from({ length: 50 }, (_, i) => [user(`other ${i}.`), answer(`reply ${i}.`)]).flat();
  chat.host.send({ t: "snapshot", seq: 1, state: chat.host.state, items, hasOlder: false });
  await settle();
  assert.match(chat.text, /reply 49\./);
  assert.equal(chat.view.timeline.sticky, true);
});

test("while a person reads an earlier turn, new output doesn't move them, and Latest leads to it", async () => {
  const { chat, prompt, say } = await longChat();
  await goTo(chat, prompt(50));
  const streaming = answer("The new", { streaming: true, stopReason: undefined });
  await say(user("a new question"));
  await say(streaming);
  await chat.host.patch({ upsert: [{ ...streaming, text: "The newest.", blocks: [{ type: "markdown", text: "The newest." }], streaming: false }] });
  assert.equal(y(chat, prompt(50)), 0);
  assert.equal(chat.host.connections, 1);
  assert.doesNotMatch(chat.text, /The newest/);
  await chat.click("#latest");
  assert.match(chat.text, /The newest\./);
  assert.equal(chat.screen.has("Latest"), false);
});

test("from an earlier turn, a person can scroll to both ends, and sees each item once", async () => {
  const { chat, all, prompt } = await longChat();
  await goTo(chat, prompt(60));
  for (const dy of [3_000, -3_000]) {
    for (let i = 0; i < 30; i++) {
      chat.screen.wheel(TIMELINE, dy);
      await pass(500);
    }
    if (dy > 0) assert.match(chat.text, /question 0\./);
  }
  assert.match(chat.text, /answer 199\./);
  assert.equal(chat.screen.has("Latest"), false, "at the end of the conversation, it follows again");
  assert.deepEqual(chat.view.store.items.map((x: WireItem) => x.id), all.map((x) => x.id));
});

test("whatever a person does, what is shown is one stretch of the conversation, and the newest items stay complete", async () => {
  for (let seed = 1; seed <= 4; seed++) {
    const roll = dice(seed);
    const { chat, all, prompt, say } = await longChat(60 + roll(200));
    const users = all.filter((x) => x.kind === "user").length;
    for (let i = 0; i < 25; i++) {
      const what = roll(6);
      if (what === 0) chat.view.jumpTo(prompt(roll(users)), cx);
      else if (what === 1) chat.view.stepTurn(roll(2) ? 1 : -1, cx);
      else if (what === 2) chat.screen.wheel(TIMELINE, roll(6_000) - 3_000);
      else if (what === 3) await say(roll(2) ? user("more") : answer("more"));
      else if (what === 4) chat.view.toLatest(cx);
      else chat.host.hangUp();
      await pass(roll(3) * 400);
      const { shown, items } = chat.view.store;
      for (const list of [shown.items, items]) {
        const from = all.findIndex((x) => x.id === list[0].id);
        assert.deepEqual(list.map((x: WireItem) => x.id), all.slice(from, from + list.length).map((x) => x.id), `run ${seed}, step ${i}: ${what}`);
      }
      void chat.screen;
    }
    await pass(3_000);
    assert.equal(chat.view.store.items.at(-1).id, all.at(-1)!.id, `run ${seed}`);
  }
});

test("steps lead from turn to turn, also past what is loaded, and past the newest to the end", async () => {
  const { chat, prompt } = await longChat();
  await goTo(chat, prompt(151));
  await step(chat, -1);
  assert.equal(y(chat, prompt(150)), 0);
  await step(chat, -1, -1, -1);
  assert.equal(y(chat, prompt(147)), 0, "three quick steps are three turns");
  await step(chat, 1);
  assert.equal(y(chat, prompt(148)), 0);
  await goTo(chat, prompt(0));
  await step(chat, -1);
  assert.equal(y(chat, prompt(0)), 0, "there is none before the first");
  await goTo(chat, prompt(198));
  await step(chat, 1, 1, 1);
  assert.equal(chat.screen.has("Latest"), false);
});

test("a step from where a person scrolled to starts from the turn at the top", async () => {
  const { chat, prompt } = await longChat();
  await goTo(chat, prompt(180));
  chat.screen.wheel(TIMELINE, -50);
  await step(chat, -1);
  assert.equal(y(chat, prompt(180)), 0, "first to the prompt of the turn they are in");
  chat.screen.wheel(TIMELINE, -50);
  await step(chat, 1);
  assert.equal(y(chat, prompt(181)), 0);
});

test("a step up out of a long turn whose prompt isn't loaded leads to that prompt", async () => {
  const items = Array.from({ length: 200 }, (_, i) => answer(`part ${i}`));
  const first = user("the long task");
  const chat = await openChat({ items, hasOlder: true, answers: {
    turns: { turns: [{ id: first.id, prompt: "the long task" }] },
    history: { items: [first, ...items.slice(0, 50)], hasOlder: false },
  } });
  await step(chat, -1);
  assert.equal(y(chat, first.id), 0);
});

test("answers that come out of order: the last jump counts", async () => {
  const slow = later();
  const quick = later();
  const { chat, prompt } = await longChat(200, { history: ({ around }: any) => (around === prompt(5) ? slow.reply : quick.reply) });
  chat.view.jumpTo(prompt(5), cx);
  chat.view.jumpTo(prompt(20), cx);
  await settle();
  const page = (i: number) => ({ items: [{ ...user(`question ${i}.`), id: prompt(i) }, ...Array.from({ length: 40 }, () => answer("x"))], hasOlder: false });
  quick.give(page(20));
  await settle();
  slow.give(page(5));
  await settle();
  assert.match(chat.text, /question 20\./);
  assert.doesNotMatch(chat.text, /question 5\./);
});

test("a jump that fails leaves the messages where they are and says why", async () => {
  const { chat, prompt } = await longChat(200, { history: refuse("the disk is full") });
  await goTo(chat, prompt(3));
  assert.match(chat.text, /Couldn't go to that message: the disk is full/);
  assert.match(chat.text, /answer 199\./);
  assert.equal(chat.screen.has("Latest"), false);
});

test("a jump answered after the conversation changed is dropped", async () => {
  const slow = later();
  const { chat, prompt } = await longChat(200, { history: slow.reply });
  chat.view.jumpTo(prompt(3), cx);
  await settle();
  chat.host.items = [user("another conversation"), answer("yes")];
  chat.host.hasOlder = false;
  chat.host.send({ t: "snapshot", seq: 1, state: chat.host.state, items: chat.host.items, hasOlder: false });
  slow.give({ items: [{ ...user("question 3."), id: prompt(3) }], hasOlder: false });
  await settle();
  assert.match(chat.text, /another conversation/);
  assert.doesNotMatch(chat.text, /question 3\./);
});

test("after a lost connection, a person who reads an earlier turn is still there", async () => {
  const { chat, prompt } = await longChat();
  await goTo(chat, prompt(10));
  chat.host.hangUp();
  await pass(5_000);
  assert.equal(chat.host.connections, 2);
  assert.equal(y(chat, prompt(10)), 0);
});

test("a chat that fits in the pane goes on following after a step", async () => {
  const chat = await openChat({ items: [user("one"), answer("1"), user("two"), answer("2")] });
  await step(chat, -1);
  await goTo(chat, chat.host.items[0]!.id);
  assert.equal(chat.screen.has("Latest"), false);
});

/** A press in the conversation. */
const pressIn = async (chat: Chat) => {
  chat.screen.all((el) => el.props.key_context === "PiChatConversation")[0]!.el.handlers["on_mouse_down:left"]!({}, cx);
  await settle();
};

test("↑ and ↓ go from turn to turn after a click in the conversation, and through the sent messages in the composer", async () => {
  const { chat, prompt } = await longChat();
  await chat.press("up");
  assert.equal(chat.typed, "question 199.");
  await chat.press("down");
  assert.equal(chat.typed, "");
  await pressIn(chat);
  await goTo(chat, prompt(150));
  await chat.press("up");
  assert.equal(y(chat, prompt(149)), 0);
  await chat.press("down", "down");
  assert.equal(y(chat, prompt(151)), 0);
  assert.equal(chat.typed, "");
});

test("the conversation gives the keyboard back: typed letters go into the composer, and Esc stops a run first", async () => {
  const { chat } = await longChat(2);
  await pressIn(chat);
  const at = chat.screen.all((el) => el.props.key_context === "PiChatConversation")[0]!.el;
  at.handlers.on_key_down!({ key: "h", keystroke: "h", key_char: "h", modifiers: {} }, cx);
  await chat.type("i");
  assert.equal(chat.typed, "hi");
  await chat.host.patch({ state: { phase: "working" } });
  await pressIn(chat);
  await chat.press("escape");
  assert.equal(chat.host.requests("abort").length, 1);
  await chat.host.patch({ state: { phase: "idle" } });
  await chat.press("escape");
  await chat.type("!");
  assert.equal(chat.typed, "hi!");
});

test("text selected in an answer is copied, and the conversation has the keyboard after it", async () => {
  const chat = await openChat({ items: [user("one"), answer("The **bold** end.")] });
  const conversation = () => chat.screen.all((el) => el.props.key_context === "PiChatConversation")[0]!.el;
  conversation().handlers["on_mouse_down:left"]!({ position: { x: 100, y: 100 } }, cx);
  conversation().handlers.on_window_mouse_up!({ position: { x: 180, y: 100 }, click_count: 1 }, cx);
  cx.focus_handle().focus(); // Herdr gives the selected text the keyboard after the release
  const [text] = chat.screen.all((el) => "on_selection_change" in el.handlers);
  text!.el.handlers.on_selection_change!({ text: "bold end", range: { start: 6, end: 16 }, position: { x: 180, y: 100 } }, cx);
  await pass(200);
  assert.equal(chat.view.reading.is_focused(), true);
  await chat.press("ctrl-c");
  assert.equal(app.clipboard, "bold end");
});

test("a paste in the conversation goes into the composer", async () => {
  const chat = await openChat({ items: [user("one"), answer("1")] });
  await pressIn(chat);
  app.clipboard = "pasted";
  chat.screen.all((el) => el.props.key_context === "PiChatConversation")[0]!.el
    .handlers.on_key_down!({ key: "v", keystroke: "ctrl-v", modifiers: { control: true } }, cx);
  await pass(100);
  assert.equal(chat.typed, "pasted");
});

test("a step that waits for the host is dropped once the person goes elsewhere", async () => {
  const elsewhere: Record<string, (chat: Chat) => void> = {
    latest: (chat) => chat.view.toLatest(cx),
    scroll: (chat) => chat.screen.all((el) => el.props.id === TIMELINE.slice(1))[0]!.el.handlers.on_scroll_wheel!({ delta: { x: 0, y: -30 } }, cx),
  };
  for (const [name, go] of Object.entries(elsewhere)) {
    const slow = later();
    const { chat, all, prompt } = await longChat(200, { turns: slow.reply });
    await goTo(chat, prompt(150));
    chat.view.stepTurn(-1, cx);
    chat.view.stepTurn(-1, cx);
    await settle();
    go(chat);
    slow.give({ turns: all.filter((x) => x.kind === "user").map((x) => ({ id: x.id, prompt: "" })) });
    await pass(100);
    assert.equal(chat.view.timeline.pin, null, name);
    assert.equal(chat.view.jump, null, name);
  }
});

test("an update of an earlier message that isn't loaded any more doesn't show it as the newest", async () => {
  const { chat, all, prompt } = await longChat();
  await goTo(chat, prompt(10));
  await chat.click("Latest");
  const old = all.find((x) => x.id === prompt(10))!;
  await chat.host.patch({ upsert: [old] }); // as when its diagram is drawn for another theme
  assert.doesNotMatch(chat.text, /question 10\./);
  await goTo(chat, prompt(10));
  assert.equal(y(chat, prompt(10)), 0);
  await chat.click("Latest");
  assert.match(chat.text, /answer 199\./);
});
