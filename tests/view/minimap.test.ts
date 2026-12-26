// The minimap: a stack of marks for the turns of a conversation, also those that aren't loaded.
import { test } from "node:test";
import assert from "node:assert/strict";
import { answer, cx, dice, later, openChat, pass, settle, user } from "./harness.ts";
import type { Answer, Chat } from "./harness.ts";
import type { WireItem } from "../../host/timeline.ts";

const { markCount, markOf, turnAt } = await import("../../herdr-app/mods/chat/minimap.js");

/** A chat whose host has `turns` turns, and sends the newest `loaded` items at first. */
async function longChat(turns: number, { answers = {}, loaded = 60, ...more }: { answers?: Record<string, Answer>; loaded?: number; height?: number; width?: number } = {}) {
  const all: WireItem[] = Array.from({ length: turns }, (_, i) => [user(`question ${i}.`), answer(`answer ${i}.`), answer(`more ${i}.`)]).flat();
  const prompts = () => all.filter((x) => x.kind === "user");
  const history = ({ before, after, around, limit }: any) => {
    const at = all.findIndex((x) => x.id === (before ?? after ?? around));
    const from = before ? Math.max(0, at - limit) : after ? at + 1 : Math.max(0, at - limit / 4);
    return { items: structuredClone(all.slice(from, before ? at : from + limit)), hasOlder: from > 0 };
  };
  const chat = await openChat({
    items: all.slice(-loaded), hasOlder: all.length > loaded, ...more,
    answers: { turns: () => ({ turns: prompts().map((x) => ({ id: x.id, prompt: `prompt of ${x.id}`, reply: `reply to ${x.id}` })) }), history, ...answers },
  });
  await drawn(chat);
  await pass(600);
  await drawn(chat);
  const say = async (item: WireItem) => {
    all.push(item);
    await chat.host.patch({ upsert: [item] });
    void chat.screen;
    await pass(600);
    await drawn(chat);
  };
  return { chat, history, say, prompt: (i: number) => prompts().at(i)!.id };
}

const strip = (chat: Chat) => chat.screen.all((el) => el.props.id === "minimap")[0]?.el;
const marks = (chat: Chat): any[] => (strip(chat)?.kids ?? []);
/** The marks that stand out, by their place in the stack. */
const lit = (chat: Chat): number[] => {
  const colors = marks(chat).map((m) => m.props.bg);
  const plain = colors.find((c, i) => colors.indexOf(c) !== i);
  return colors.flatMap((c, i) => (c === plain ? [] : [i]));
};
const preview = (chat: Chat): string | null => {
  const card = chat.screen.all((el) => el.props.id === "minimap-preview")[0];
  return card ? chat.screen.read(card.el) : null;
};
const previews = (chat: Chat, id: string) => assert.equal(preview(chat), `prompt of ${id} reply to ${id}`);

/** A mouse event over the strip, `y` points from its top. */
const at = (chat: Chat, y: number, x = 5) => {
  const { w, h } = strip(chat)!.props;
  return { position: { x: 880 + x, y: 100 + y }, local_position: { x, y }, bounds: { x: 880, y: 100, width: w, height: h } };
};
/** The chat draws, and then tells the minimap what changed. */
const drawn = async (chat: Chat) => {
  await settle();
  void chat.screen;
  await pass(100);
};
const send = async (chat: Chat, name: string, event: object) => {
  strip(chat)!.handlers[name]!(event, cx);
  await drawn(chat);
};
const hover = (chat: Chat, y: number) => send(chat, "on_mouse_move", at(chat, y));
const press = (chat: Chat, y: number) => send(chat, "on_mouse_down:left", at(chat, y));
const drag = (chat: Chat, y: number, x?: number) => send(chat, "on_window_mouse_move", { ...at(chat, y, x), pressed_button: "left" });
const release = (chat: Chat, y: number, x?: number) => send(chat, "on_window_mouse_up", at(chat, y, x));
const wheel = (chat: Chat, y: number, dy: number) => send(chat, "on_scroll_wheel", { ...at(chat, y), delta: { x: 0, y: dy } });
const bottom = (chat: Chat): number => strip(chat)!.props.h;
/** Where the prompt is, in points from the top of the conversation. */
const y = (chat: Chat, id: string): number | undefined => (void chat.screen, chat.view.timeline.rowAt(id)?.y);
const text = (chat: Chat): string => chat.screen.read(chat.screen.all((el) => el.props.id === "herdr-chat-timeline")[0]!.el);

test("a mark or several turns to a mark: every turn has one, in order, and the pointer reaches the first and the last", () => {
  for (let seed = 1; seed <= 500; seed++) {
    const roll = dice(seed);
    const n = 1 + roll(roll(2) ? 40 : 3_000);
    const count = markCount(n, 8 + roll(1_200));
    assert.ok(count >= 1 && count <= n);
    const of = Array.from({ length: n }, (_, i) => markOf(i, n, count));
    assert.equal(of[0], 0);
    assert.equal(of.at(-1), count - 1);
    assert.ok(of.every((k, i) => i === 0 || k === of[i - 1] || k === of[i - 1]! + 1), "no mark is without a turn");
    const h = count * 8;
    assert.equal(turnAt(0, h, n), 0);
    assert.equal(turnAt(-50, h, n), 0);
    assert.equal(turnAt(h, h, n), n - 1);
    if (count === n) of.forEach((k, i) => assert.equal(turnAt(k * 8 + 4, h, n), i, "a mark of its own leads to its turn"));
  }
});

test("one mark per turn, also of those that aren't loaded; while the chat follows, the newest turn's stands out", async () => {
  const { chat, say } = await longChat(50);
  assert.equal(marks(chat).length, 50);
  assert.deepEqual(lit(chat), [49]);
  await say(user("a new question"));
  assert.equal(marks(chat).length, 51);
  assert.deepEqual(lit(chat), [50]);
});

test("the mark of the turn at the top of the pane stands out, also of one whose prompt isn't loaded", async () => {
  const { chat, prompt } = await longChat(50);
  chat.view.jumpTo(prompt(40), cx);
  await pass(100);
  await drawn(chat);
  assert.deepEqual(lit(chat), [40]);
  chat.screen.wheel("#herdr-chat-timeline", -50);
  await drawn(chat);
  assert.deepEqual(lit(chat), [40], "in its reply");
  chat.screen.wheel("#herdr-chat-timeline", 80);
  await drawn(chat);
  assert.deepEqual(lit(chat), [39]);

  const parts = Array.from({ length: 60 }, (_, i) => answer(`part ${i}`));
  const queued = user("queued");
  const long = await openChat({ items: parts, hasOlder: true, answers: { history: later().reply,
    turns: { turns: [{ id: "u1", prompt: "one" }, { id: "u2", prompt: "two" }, { id: queued.id, prompt: "queued" }] } } });
  await pass(600);
  long.screen.wheel("#herdr-chat-timeline", 300);
  await drawn(long);
  assert.deepEqual([marks(long).length, long.view.currentTurn(long.view.turns.list)], [3, "u2"]);
});

test("the marks come back after Herdr refused to update the minimap, or lost the update", async () => {
  const refuse = () => { throw new Error("this Entity has been released and can no longer be updated"); };
  for (const [name, set_props] of Object.entries({ refuse, lose: () => {} })) {
    const { chat, prompt } = await longChat(50);
    const { mapView } = chat.view;
    mapView.set_props = set_props;
    chat.view.jumpTo(prompt(40), cx);
    await drawn(chat);
    delete mapView.set_props;
    await pass(1_500);
    assert.deepEqual(lit(chat), [40], name);
  }
});

test("no marks while the whole conversation fits, or without a prompt", async () => {
  const fits = await longChat(3);
  assert.equal(strip(fits.chat), undefined);
  assert.deepEqual(fits.chat.host.requests("turns"), []);
  const none = await openChat({ items: Array.from({ length: 60 }, () => answer("x")), answers: { turns: { turns: [] } } });
  await pass(600);
  assert.equal(strip(none), undefined);
});

test("a host that fails to list its turns is asked again later, and the chat goes on without the minimap until then", async () => {
  const { chat } = await longChat(50, { answers: { turns: () => { throw new Error("unknown op"); } } });
  await pass(3_000);
  assert.equal(strip(chat), undefined);
  assert.equal(chat.host.requests("turns").length, 1);
  assert.doesNotMatch(chat.text, /unknown op/);
  chat.host.answers.turns = { turns: [{ id: "u1", prompt: "one" }] };
  await pass(30_000);
  await drawn(chat);
  assert.equal(marks(chat).length, 1);
});

test("during a run, the chat asks for its turns again for a new prompt, not for each step, and once more at the end", async () => {
  const { chat, say } = await longChat(50);
  const asked = () => chat.host.requests("turns").length;
  await chat.host.patch({ state: { phase: "working" } });
  const before = asked();
  await say(user("go"));
  assert.deepEqual([asked(), marks(chat).length], [before + 1, 51]);
  for (let i = 0; i < 5; i++) await say(answer(`step ${i}`));
  assert.equal(asked(), before + 1);
  await chat.host.patch({ state: { phase: "idle" } });
  await drawn(chat);
  await pass(600);
  assert.equal(asked(), before + 2);
});

test("resting the pointer on it previews a turn and leaves the chat still", async () => {
  const { chat, prompt } = await longChat(50);
  const before = text(chat);
  await hover(chat, 0);
  previews(chat, prompt(0));
  await hover(chat, bottom(chat));
  previews(chat, prompt(49));
  await hover(chat, 6 + 8 * 20 + 4);
  previews(chat, prompt(20));
  assert.equal(text(chat), before);
  assert.equal(chat.view.timeline.sticky, true);
  assert.deepEqual(chat.host.requests("history"), []);
  await send(chat, "on_hover", false as any);
  assert.equal(preview(chat), null);
});

test("the pointer on the minimap doesn't draw the chat again", async () => {
  const { chat } = await longChat(50);
  const { renders } = chat.view;
  const { minimap } = chat.view;
  let own = 0;
  const alone = { ...cx, notify: () => void own++ }; // as in Herdr: a view's own context redraws only that view
  for (const y of [10, 60, 200]) minimap.hovered(at(chat, y), alone);
  minimap.wheel({ ...at(chat, 200), delta: { x: 0, y: -60 } }, alone);
  await drawn(chat);
  assert.deepEqual([own, chat.view.renders], [4, renders]);
});

test("a prompt without a reply is previewed alone", async () => {
  const { chat } = await longChat(50, { answers: { turns: { turns: [{ id: "u1", prompt: "only this" }] } } });
  await hover(chat, 8);
  assert.equal(preview(chat), "only this");
});

test("a click goes to the previewed turn, and Latest back to the end", async () => {
  const { chat, prompt } = await longChat(50);
  for (const i of [0, 49]) {
    const at = i ? bottom(chat) : 0;
    await hover(chat, at);
    await press(chat, at);
    await release(chat, at);
    await pass(100);
    await drawn(chat);
    assert.equal(chat.view.timeline.pin, prompt(i));
    assert.equal(chat.view.timeline.sticky, false, "it stays there, also on the newest prompt");
    assert.deepEqual(lit(chat), [i]);
  }
  await chat.click("Latest");
  assert.equal(chat.view.timeline.sticky, true);
});

test("on marks that stand for several turns, the wheel steps through each turn, and a click opens the one it came to", async () => {
  const { chat, prompt } = await longChat(200, { height: 500 });
  const n = marks(chat).length;
  assert.ok(n < 100, `${n} marks`);
  const middle = bottom(chat) / 2;
  await hover(chat, middle);
  previews(chat, prompt(100));
  const before = text(chat);
  for (let i = 101; i <= 107; i++) {
    await wheel(chat, middle, -60);
    previews(chat, prompt(i));
  }
  await wheel(chat, middle, 60);
  previews(chat, prompt(106));
  for (const dy of [-8, -8]) await wheel(chat, middle, dy);
  previews(chat, prompt(106));
  await wheel(chat, middle, -8);
  previews(chat, prompt(107));
  assert.equal(text(chat), before, "the conversation doesn't scroll");
  await hover(chat, middle + 1); // the hand shakes a little
  await press(chat, middle + 1);
  await release(chat, middle + 1);
  await pass(100);
  assert.equal(y(chat, prompt(107)), 0);
  await hover(chat, bottom(chat));
  await wheel(chat, bottom(chat), -60);
  previews(chat, prompt(199));
});

test("a drag moves through the conversation, asks for one page at a time, and stays where it ends while a reply streams", async () => {
  const pages: { around: string; give: (data: object) => void }[] = [];
  const setup = await longChat(200, { answers: { history: (a: any) => {
    if (!a.around) return { items: [], hasOlder: true };
    const { reply, give } = later();
    pages.push({ around: a.around, give });
    return reply;
  } } });
  const { chat, prompt, history, say } = setup;
  const end = bottom(chat);
  const h = end - 12;
  const to = (i: number) => 6 + ((i + 0.5) / 200) * h;
  await press(chat, end);
  await drag(chat, to(195));
  assert.equal(chat.view.timeline.pin, prompt(195), "a loaded turn shows at once");
  for (const i of [150, 120, 80, 40]) await drag(chat, to(i));
  assert.deepEqual(pages.map((x) => x.around), [prompt(150)]);
  pages[0]!.give(history({ around: prompt(150), limit: 100 }));
  await pass(100);
  assert.equal(y(chat, prompt(150)), 0, "the page that came shows");
  assert.deepEqual(pages.map((x) => x.around), [prompt(150), prompt(40)], "then the one where the pointer is now");
  await release(chat, to(40), -200);
  assert.equal(preview(chat), null);
  await say(answer("streams", { streaming: true, stopReason: undefined }));
  pages[1]!.give(history({ around: prompt(40), limit: 100 }));
  await say(answer("streams on", { streaming: true, stopReason: undefined }));
  assert.equal(y(chat, prompt(40)), 0);
  assert.equal(chat.view.timeline.sticky, false);
  await chat.click("Latest");
  assert.match(text(chat), /streams on/);
});

test("Latest during a drag's request wins over the page that comes later", async () => {
  const slow = later();
  const { chat, prompt, history } = await longChat(200, { answers: { history: slow.reply } });
  await press(chat, bottom(chat));
  await drag(chat, 0);
  await drag(chat, 40);
  await release(chat, 40);
  chat.view.toLatest(cx);
  slow.give(history({ around: prompt(0), limit: 100 }));
  await pass(100);
  assert.equal(chat.view.timeline.sticky, true);
  assert.equal(chat.host.requests("history").length, 1);
});

test("a release that the window doesn't hear of ends the drag", async () => {
  const { chat } = await longChat(50);
  await press(chat, 100);
  await drag(chat, 200);
  const { pin } = chat.view.timeline;
  await send(chat, "on_window_mouse_move", at(chat, 300));
  await send(chat, "on_window_mouse_move", at(chat, 20));
  assert.equal(chat.view.timeline.pin, pin);
  assert.equal(preview(chat), null);
});
