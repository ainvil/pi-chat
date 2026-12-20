// The line of controls in the composer, and what Pi's extensions show around it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { app, openChat } from "./harness.ts";

const USAGE = { contextTokens: 84_000, contextWindow: 200_000, percent: 42, cost: 1.25 };
const status = (key: string, text: string) => ({ key, spans: [{ text }] });

test("footer: the model, the level, how full the context is, and the cost", async () => {
  const chat = await openChat({ state: { usage: USAGE } });
  assert.match(chat.text, /Claude Haiku medium 42% \$1\.25/);
  assert.equal(chat.screen.all((el) => el.props.tooltip === "42% of the context window · 84k / 200k tokens · $1.25 this session").length, 1);
});

test("footer: a narrower chat drops the cost, then the words, and never the model", async () => {
  const chat = await openChat({ state: { usage: USAGE, statuses: [status("ci", "CI green")] } });
  const shown: string[] = [];
  for (chat.width of [900, 500, 320, 240]) {
    const { screen } = chat;
    const bar = screen.all((el) => el.props.id === "chip-model")[0]!.around.at(-1)!;
    shown.push(screen.read(bar));
  }
  assert.deepEqual(shown, ["Claude Haiku medium 42% $1.25 CI green", "Claude Haiku medium 42% CI green", "Haiku medium +1", "+1"]);
});

test("statuses: the list under them hides one from the footer, for later chats too", async () => {
  const state = { statuses: [status("ci", "CI green"), status("plan", "Plan mode"), status("empty", "  ")] };
  app.files.set(`${app.appHome}/data/pi-chat/settings.json`, '{"columnWidth": 800}'); // room for all three
  const chat = await openChat({ state: { statuses: [...state.statuses, status("long", "A status that says a lot more than fits")] } });
  assert.match(chat.text, /CI green Plan mode A status that says a lot mo… /);
  await chat.host.patch({ state });
  assert.match(chat.text, /CI green Plan mode/);
  await chat.openStatuses();
  assert.match(chat.text, /Extension status ci CI green plan Plan mode/);
  await chat.click("#st-hide-ci");
  await chat.openStatuses();
  assert.doesNotMatch(chat.text, /CI green/);
  assert.match(chat.text, /Plan mode \+1/);

  const { storage } = app;
  const next = await openChat({ chat: "c-2", state });
  assert.equal(app.storage, storage);
  assert.doesNotMatch(next.text, /CI green/);
  await next.openStatuses();
  await next.click("Show hidden (1)");
  await next.click("Show in the footer");
  await next.openStatuses();
  assert.match(next.text, /CI green Plan mode/);
});

test("widgets: closed, each is one line that says something; a click opens its lines", async () => {
  const lines = ["── queue ──", "  ", "3 jobs left", "build", "test"].map((text) => [{ text }]);
  const chat = await openChat({ state: { widgets: [{ key: "jobs", placement: "aboveEditor", lines }] } });
  assert.match(chat.text, /3 jobs left Message Pi…/);
  assert.doesNotMatch(chat.text, /build/);
  await chat.click("3 jobs left");
  assert.match(chat.text, /jobs ── queue ── 3 jobs left build test Message Pi…/);
});

test("branch: it shows under the composer, and a click copies its name", async () => {
  const chat = await openChat({ state: { git: { name: "fix-login", detached: false } } });
  await chat.click("fix-login");
  assert.equal(app.clipboard, "fix-login");
  assert.match(chat.text, /Copied fix-login/);
});
