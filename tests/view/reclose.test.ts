// A closed chat that comes back, because the app lost the close, is closed again (herdr-app/mods/chat/reclose.js).
import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { NOW, app, cx, dice, openChat, pass, settle, tab, terminalPane, launcher } from "./harness.ts";
import { allPanes } from "../fake-herdr/app.ts";

const closes = () => app.ran.filter(([command]) => command === "tab.close" || command === "pane.close");
const isOpen = (pane: string) => [...allPanes()].some(({ node }) => node.id === pane);

/** Opens a chat beside another tab, and a terminal in the chat's own tab. */
async function open(server?: string) {
  const chat = await openChat(server ? { server } : {});
  const here = (id: string) => (server ? `${server}/${id}` : id);
  app.spaces[0]!.tabs[0]!.root.children!.push(terminalPane(here("p3"), here("t3")));
  app.spaces[0]!.tabs.push(tab(here("tab2"), "other", terminalPane(here("p4"), here("t4"))));
  const before = structuredClone(app.spaces);
  return { chat, here, comeBack: () => void (app.spaces = structuredClone(before)) };
}

/** Closes the chat's view, as Herdr does: it takes the pane out of its lists only after it called close(). */
async function closed(chat: Awaited<ReturnType<typeof openChat>>, change: () => void): Promise<void> {
  chat.view.close(cx);
  change();
  await pass(50);
  const [overlay] = app.overlays;
  if (!overlay) return;
  app.props = { ...overlay.spec.props, overlay: overlay.id };
  const { default: HerdrChat } = await import("../../herdr-app/mods/chat/main.js");
  const view: any = new HerdrChat();
  view.init({ launcher: launcher() }, cx);
  view.render(cx);
  await settle();
}
const closeTab = () => void app.spaces[0]!.tabs.shift();
const closePane = () => void app.spaces[0]!.tabs[0]!.root.children!.shift();

test("a chat that comes back is closed again, whenever and however often the app loses the close", async () => {
  for (let seed = 1; seed <= 16; seed++) {
    const roll = dice(seed);
    const { chat, here, comeBack } = await open(roll(2) ? "box" : undefined);
    app.ran = [];
    app.overlays = [];
    const whole = roll(2) === 1;
    await closed(chat, whole ? closeTab : closePane);
    const times = 1 + roll(4);
    for (let i = 0; i < times; i++) {
      await pass(roll(9_000));
      comeBack();
      await pass(200);
      assert.equal(isOpen(here("p1")), false, `seed ${seed}`);
      assert.equal(isOpen(here("p3")), !whole, `seed ${seed}: the pane beside it`);
      assert.equal(isOpen(here("p4")), true, `seed ${seed}: the other tab`);
    }
    assert.deepEqual(closes().map(([name]) => name), Array(times).fill(whole ? "tab.close" : "pane.close"), `seed ${seed}`);
    await pass(11_000);
    assert.deepEqual(app.overlays, [], `seed ${seed}: the window closed itself`);
    mock.timers.reset(); // else the timers of each chat so far would run along
    mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: NOW });
  }
});

test("a chat that stays closed is left alone, and one that comes back much later isn't closed", async () => {
  const { chat, comeBack } = await open();
  await closed(chat, closeTab);
  await pass(11_000);
  assert.deepEqual(app.overlays, []);
  comeBack();
  await pass(5_000);
  assert.deepEqual(closes(), []);
});

test("a view that ends while its pane stays (Herdr quits, or starts its mods again) closes nothing", async () => {
  const { chat } = await open();
  await closed(chat, () => {});
  assert.deepEqual([app.overlays, closes()], [[], []]);
});

test("the chats of a server that the app loses and finds again stay open", async () => {
  for (const wait of [0, 3_000]) {
    const { chat, comeBack } = await open("box");
    await closed(chat, wait ? closeTab : () => void (app.spaces = []));
    await pass(wait);
    app.spaces = [];
    await pass(1_000);
    comeBack();
    await pass(5_000);
    assert.deepEqual([app.overlays, closes()], [[], []]);
  }
});

test("if the app refuses to close it, the window gives up", async () => {
  const { chat, comeBack } = await open();
  await closed(chat, closeTab);
  for (let i = 0; i < 20; i++) {
    comeBack();
    await pass(100);
  }
  assert.equal(closes().length, 5);
  assert.deepEqual(app.overlays, []);
});
