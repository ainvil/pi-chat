// The menus that open while the person types: "/" for commands and skills, "@" for files.
import { test } from "node:test";
import assert from "node:assert/strict";
import { answer, app, dice, openChat, pass, settle, user } from "./harness.ts";
import { Field } from "../fake-herdr/gpui-base.ts";
import type { Command } from "../../host/commands.ts";

const { slashItems } = await import("../../herdr-app/mods/chat/menus.js");
const { boxPx } = await import("../../herdr-app/mods/chat/sizes.js");

const command = (name: string, more: Partial<Command> = {}): Command => ({ name, description: `does ${name}`, source: "builtin", handler: "host", ...more });
const COMMANDS = [
  command("model", { handler: "client", args: "[provider/id]" }), command("thinking", { handler: "client", args: "[level]" }), command("compact"),
  command("copy", { handler: "client" }), command("name", { args: "<name>" }), command("skill:review", { source: "skill" }), command("skill:release", { source: "skill" }),
];

test("/ menu: it lists the commands, and typing narrows it", async () => {
  const chat = await openChat({ state: { commands: COMMANDS } });
  await chat.type("/");
  assert.match(chat.text, /\/model.*\/thinking.*\/compact.*7 commands/);
  await chat.type("com");
  assert.match(chat.text, /\/compact does compact 1 command /);
  assert.doesNotMatch(chat.text, /\/model/);
});

test("/ menu: ↑ ↓ choose a command and Enter runs it", async () => {
  const chat = await openChat({ state: { commands: COMMANDS } });
  await chat.type("/");
  await chat.press("down", "down", "down", "up", "enter");
  assert.deepEqual(chat.host.requests("send"), [{ text: "/compact", mode: "auto" }]);
  assert.equal(chat.typed, "");
});

test("/ menu: the chosen command stays in view, however far the keys go", async () => {
  const name = (i: number) => `c${String(i).padStart(2, "0")}`;
  const chat = await openChat({ state: { commands: Array.from({ length: 20 }, (_, i) => command(name(i))) } });
  await chat.type("/");
  const roll = dice(1);
  let at = 0;
  for (let step = 0; step < 60; step++) {
    const down = roll(3) > 0;
    at = (at + (down ? 1 : 19)) % 20;
    await chat.press(down ? "down" : "up");
    const [chosen, ...more] = chat.screen.all((el) => el.props.bg === app.theme.selected);
    assert.ok(chosen && !more.length && chat.screen.read(chosen.el).startsWith(`/${name(at)} `), `step ${step}: ${name(at)}`);
  }
  await chat.press("enter");
  assert.equal(chat.host.requests("send")[0]!.text, `/${name(at)}`);
});

test("/ menu: a click runs a command", async () => {
  const chat = await openChat({ state: { commands: COMMANDS } });
  await chat.type("/");
  await chat.click("/compact does compact");
  assert.deepEqual(chat.host.requests("send"), [{ text: "/compact", mode: "auto" }]);
});

test("/ menu: a command that needs an argument is completed, not sent", async () => {
  const chat = await openChat({ state: { commands: COMMANDS } });
  await chat.type("/na");
  await chat.press("enter");
  assert.equal(chat.typed, "/name ");
  assert.deepEqual(chat.host.requests("send"), []);
  await chat.type("Docs");
  await chat.press("enter");
  assert.deepEqual(chat.host.requests("send"), [{ text: "/name Docs", mode: "auto" }]);
});

test("/ menu: Tab completes the command", async () => {
  const chat = await openChat({ state: { commands: COMMANDS } });
  await chat.type("/com");
  await chat.press("tab");
  assert.equal(chat.typed, "/compact ");
});

test("/ menu: a name that no command has closes it", async () => {
  const chat = await openChat({ state: { commands: COMMANDS } });
  const open = () => chat.screen.all((el) => el.props.id === "menu-card").length > 0;
  await chat.type("/");
  assert.equal(open(), true);
  await chat.type("zzz");
  assert.equal(open(), false);
});

test("/ menu: Esc closes it and keeps the text", async () => {
  const chat = await openChat({ state: { commands: COMMANDS } });
  await chat.type("/com");
  await chat.press("escape");
  assert.equal(chat.typed, "/com");
  assert.doesNotMatch(chat.text, /does compact/);
});

test("/ menu: the mouse wheel moves a long list, and a click elsewhere closes it", async () => {
  const chat = await openChat({ state: { commands: Array.from({ length: 20 }, (_, i) => command(`c${String(i).padStart(2, "0")}`)) } });
  await chat.type("/");
  assert.match(chat.text, /\/c00 .*\/c07 .*1–8 of 20/);
  chat.screen.wheel("#menu-card", -boxPx(28) * 5);
  assert.match(chat.text, /6–13 of 20/);
  assert.doesNotMatch(chat.text, /\/c00 /);
  chat.screen.clickOutside("#menu-card");
  assert.doesNotMatch(chat.text, /of 20/);
  assert.equal(chat.typed, "/");
});

test("/model and /thinking with a value set it without a list", async () => {
  const chat = await openChat({ state: { commands: COMMANDS } });
  for (const line of ["/model openai/gpt-5/mini", "/model haiku", "/thinking high"]) {
    await chat.type(line);
    await chat.press("enter");
  }
  assert.deepEqual(chat.host.requests("set_model"), [{ provider: "openai", modelId: "gpt-5/mini" }, { model: "haiku" }]);
  assert.deepEqual(chat.host.requests("set_thinking"), [{ level: "high" }]);
  assert.deepEqual(chat.host.requests("send"), []);
});

test("/copy copies Pi's last answer", async () => {
  const chat = await openChat({ state: { commands: COMMANDS } });
  await chat.type("/copy");
  await chat.press("enter");
  assert.match(chat.text, /Nothing to copy yet/);
  await chat.host.patch({ upsert: [answer("It is **done**."), user("Thanks.")] });
  await chat.type("/copy");
  await chat.press("enter");
  assert.equal(app.clipboard, "It is **done**.");
});

test("skills: one picked from the menu becomes a pill, and the message starts with its command", async () => {
  const chat = await openChat({ state: { commands: COMMANDS } });
  await chat.type("please /rev");
  assert.match(chat.text, /\/skill:review .* 1 skill/);
  assert.doesNotMatch(chat.text, /\/model/, "only skills work inside a message");
  await chat.press("enter");
  await chat.type("the last commit");
  await chat.press("enter");
  assert.deepEqual(chat.host.requests("send"), [{ text: "/skill:review please review the last commit", mode: "auto" }]);
});

test("skills: one typed out in full becomes a pill too, and backspace takes the whole pill", async () => {
  const chat = await openChat({ state: { commands: COMMANDS } });
  await chat.type("/skill:review ");
  const field = app.focus as Field;
  assert.deepEqual(field.tokens().map((t) => t.token.label), ["review"]);
  await chat.press("backspace", "backspace");
  assert.equal(chat.typed, "");
});

test("@ menu: the host looks the files up, and the picked one's path goes into the text", async () => {
  const files = ["src/main.ts", "src/main.test.ts"];
  const chat = await openChat({ answers: { files: ({ query }: { query: string }) => ({ files: files.filter((f) => f.includes(query)) }) } });
  await chat.type("look at @main");
  assert.equal(chat.host.requests("files").at(-1)!.query, "main");
  assert.match(chat.text, /main\.ts src.*main\.test\.ts src.*2 files/);
  await chat.press("down", "enter");
  assert.equal(chat.typed, "look at @src/main.test.ts ");
});

test("@ menu: a late answer to an earlier query changes nothing", async () => {
  const answers: Record<string, (files: string[]) => void> = {};
  const chat = await openChat({ answers: { files: ({ query }: { query: string }) => new Promise((resolve) => (answers[query] = (files) => resolve({ files }))) } });
  await chat.type("@abx");
  await chat.press("backspace");
  answers.ab!(["ab.ts"]);
  await settle();
  answers.a!(["a.ts", "ab.ts"]);
  answers.abx!([]);
  await settle();
  assert.match(chat.text, /ab\.ts 1 file /);
});

test("@ menu: nothing found closes it", async () => {
  const chat = await openChat({ answers: { files: { files: [] } } });
  await chat.type("@zzz");
  await pass(100);
  assert.doesNotMatch(chat.text, /Searching files|0 files/);
});

test("ranking: what starts with the query comes first, then a later word, then any part, then its letters in order", () => {
  const commands = ["lag-of-gaps", "the-catalogue", "git-log", "log", "other"].map((name) => command(name));
  assert.deepEqual(slashItems(commands, "log").map((c: Command) => c.name), ["log", "git-log", "the-catalogue", "lag-of-gaps"]);
});
