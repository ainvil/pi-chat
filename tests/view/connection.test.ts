// How the chat starts its host, loses it and finds it again.
import { test } from "node:test";
import assert from "node:assert/strict";
import { answer, app, chatPane, openChat, pass, settle, tab, user } from "./harness.ts";
import { failed } from "../fake-herdr/app.ts";

const SETTINGS = `${app.appHome}/data/pi-chat/settings.json`;
const hosts = () => app.hc.filter(([command]) => command === "run");
const after = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

test("a new chat starts a host in its folder, with the settings of the person and of the install", async () => {
  app.files.set(SETTINGS, '{"pi": {"args": ["--no-extensions"], "env": {"PI_REGION": "eu"}}, "env": {"HTTPS_PROXY": "http://proxy"}}');
  const chat = await openChat({ running: false, props: { session: "/sessions/old.jsonl", hostEnv: { FROM_PANE: "1" } } });
  assert.equal(hosts().length, 1);
  const args = hosts()[0]!;
  assert.equal(after(args, "--cwd"), "/work");
  assert.equal(after(args, "--label"), "pi-chat.chat=c-1");
  const program = args.slice(args.indexOf("--") + 1);
  const bin = program.indexOf("/opt/pi-chat/bin/herdr-chat-host");
  assert.deepEqual(new Set(program.slice(0, bin)), new Set(["/usr/bin/env", "HTTPS_PROXY=http://proxy", "PI_REGION=eu", "FROM_PANE=1", "HERDR_CHAT_NODE=/opt/node"]));
  assert.equal(after(program, "--session"), "/sessions/old.jsonl");
  assert.deepEqual(program.slice(program.indexOf("--pi")), ["--pi", "pi", "--", "--no-extensions"]);

  assert.match(chat.text, /Starting Pi…/);
  chat.host.start("t1");
  await pass(300);
  assert.doesNotMatch(chat.text, /Starting Pi…/);
  await chat.type("hi");
  await chat.press("enter");
  assert.equal(chat.host.requests("send").length, 1);
});

test("a slow start is waited for, and no second host is started meanwhile", async () => {
  const chat = await openChat({ running: false });
  await pass(20_000);
  assert.equal(hosts().length, 1);
  assert.match(chat.text, /Starting Pi…/);
  chat.host.start("t1");
  await pass(2_500);
  assert.doesNotMatch(chat.text, /Starting Pi…/);
});

test("a host that couldn't start: the chat says why, and starts one again only on Retry", async () => {
  const error = { kind: "spawn_failed", message: "cannot start /usr/bin/env: No such file or directory (os error 2)" };
  app.onHc = ([command]) => (command === "run" ? failed(JSON.stringify({ error })) : undefined);
  const chat = await openChat({ running: false });
  await pass(10_000);
  assert.match(chat.text, /The chat's folder \/work doesn't exist/);
  assert.equal(hosts().length, 1);
  app.onHc = () => undefined;
  await chat.click("Retry");
  await pass(2_500);
  assert.equal(hosts().length, 2);
  assert.match(chat.text, /Starting Pi…/);
});

test("the host stops: the conversation stays, and Restart goes on with its session", async () => {
  const chat = await openChat({ items: [user("the plan"), answer("Here it is.")] });
  chat.host.stop();
  await pass(5_000);
  assert.match(chat.text, /The chat's host stopped\. The session is kept\. Restart .*the plan Here it is\./);
  assert.equal(hosts().length, 0);
  await chat.click("Restart");
  await pass(2_500);
  assert.equal(after(hosts()[0]!, "--session"), "/sessions/s1.jsonl");
});

test("the link breaks: the chat links up again, and shows what it missed", async () => {
  const chat = await openChat({ items: [user("the plan")] });
  chat.host.hangUp();
  await settle();
  assert.match(chat.text, /Reconnecting…/);
  chat.host.items.push(answer("Said meanwhile."));
  await pass(300);
  assert.doesNotMatch(chat.text, /Reconnecting…/);
  assert.match(chat.text, /the plan Said meanwhile\./);
  assert.equal(chat.host.connections, 2);
  for (let again = 3; again < 10; again++) {
    chat.host.hangUp();
    await pass(300);
    assert.equal(chat.host.connections, again, "as fast as the first time");
  }
});

test("the host learns the app's colors for the diagrams it draws, and again when they change", async () => {
  const chat = await openChat();
  const colors = (theme: Record<string, string>) =>
    Object.fromEntries(["background", "foreground", "muted", "border", "accent", ...Array.from({ length: 16 }, (_, i) => `ansi${i}`)].map((name) => [name, theme[name]]));
  const dark = app.theme;
  const light = { ...dark, background: "#ffffff", ansi3: "#886600" };
  await pass(1_000);
  Object.assign(app, { theme: light, settings: { ...app.settings, dark: false } });
  await pass(1_000);
  assert.deepEqual(chat.host.requests("set_theme"), [{ colors: colors(dark), dark: true }, { colors: colors(light), dark: false }]);
});

test("a host that doesn't answer for a while is waited for, and no second one is started", async () => {
  const chat = await openChat();
  app.servers.clear();
  chat.host.hangUp();
  await pass(20_000);
  assert.match(chat.text, /Reconnecting…/);
  assert.deepEqual(hosts(), []);
  chat.host.start("t1");
  await pass(5_000);
  assert.doesNotMatch(chat.text, /Reconnecting…/);
});

test("a change that got lost: the chat asks for everything again", async () => {
  const chat = await openChat({ items: [user("the plan")] });
  chat.host.items.push(answer("This one got lost."));
  chat.host.send({ t: "patch", seq: 7, upsert: [] });
  await pass(300);
  assert.match(chat.text, /This one got lost\./);
  assert.equal(chat.host.connections, 2);
});

test("a record that can't be read is skipped", async () => {
  const chat = await openChat({ items: [user("the plan")] });
  chat.host.sendText('{"t": "patch"');
  await chat.host.patch({ upsert: [answer("And on.")] });
  assert.match(chat.text, /And on\./);
  assert.equal(chat.host.connections, 1);
});

test("a restarted host that still reads the session doesn't blank the chat", async () => {
  const items = [user("the plan"), answer("Here it is.")];
  const chat = await openChat({ items });
  Object.assign(chat.host, { items: [], state: { ...chat.host.state, historyPending: true } });
  chat.host.hangUp();
  await pass(300);
  assert.match(chat.text, /the plan Here it is\./);
  await chat.host.patch({ state: { historyPending: false }, upsert: [] });
  Object.assign(chat.host, { items: [...items, answer("And more.")] });
  chat.host.hangUp();
  await pass(300);
  assert.match(chat.text, /the plan Here it is\. .*And more\./);
});

test("another chat took the session over: this one says so, and can take it back", async () => {
  const chat = await openChat({ items: [user("the plan")] });
  chat.host.send({ t: "bye", reason: "shutdown" });
  chat.host.stop();
  await pass(5_000);
  assert.match(chat.text, /This chat was closed: its session moved to another chat/);
  await chat.click("Reopen here");
  await pass(2_500);
  assert.equal(hosts().length, 1);
});

test("Pi itself ended: Restart Pi starts it on the host that still runs", async () => {
  const chat = await openChat({ items: [user("go")], state: { phase: "exited", error: "Pi exited with code 1" } });
  assert.match(chat.text, /Pi exited with code 1/);
  await chat.click("Restart Pi");
  assert.equal(chat.host.requests("resume").length, 1);
  assert.equal(hosts().length, 0);
});

test("the session is open in another chat: this one leads there, or takes it over", async () => {
  const chat = await openChat({ state: { phase: "conflict", conflict: { pid: 77, chat: "c-9", terminal: "t9" } as never } });
  assert.match(chat.text, /This session is open in another chat\. Two writers would corrupt it\./);
  app.spaces[0]!.tabs.push(tab("tab2", "other", chatPane("p9", "c-9")));
  await chat.click("Go to that chat");
  assert.deepEqual(app.ran.slice(-2), [["tab.select", { id: "tab2" }], ["pane.focus", { pane: "p9" }]]);
  await chat.click("Take over");
  assert.equal(chat.host.requests("take_over").length, 1);
});

test("the session is open in Pi in a terminal: this chat leads there, and without a terminal it can't", async () => {
  const chat = await openChat({ state: { phase: "conflict", conflict: { pid: 77, chat: null, terminal: "t44" } as never } });
  assert.match(chat.text, /This session is open in another Pi \(terminal t44, pid 77\)\. Quit it there, then check again\./);
  await chat.click("Go to that terminal");
  assert.deepEqual(app.ran.at(-1), ["agent.focus", { terminal: "t44" }]);
  await chat.host.patch({ state: { conflict: { pid: 78, chat: null, terminal: null } } });
  assert.match(chat.text, /open in another Pi \(pid 78\)\. Quit it there, then check again\. Check again/);
  assert.doesNotMatch(chat.text, /Go to that terminal/);
});

test("on a server, the session is open in Pi in a terminal there: the chat leads to it", async () => {
  const chat = await openChat({ server: "box", state: { phase: "conflict", conflict: { pid: 77, chat: null, terminal: "t44" } as never } });
  assert.match(chat.text, /This session is open in another Pi \(terminal box\/t44, pid 77\)/);
  await chat.click("Go to that terminal");
  assert.deepEqual(app.ran.at(-1), ["agent.focus", { terminal: "box/t44" }]);
});

test("after an install, the new version of the mod closes the links that the one before left open", async () => {
  const closed: string[] = [];
  app.servers.set("ws://127.0.0.1:4100/", (socket) => (socket.onClose = () => closed.push("a link")));
  const before = await import("../../herdr-app/mods/chat/transport.js");
  const after: typeof before = await import("../../herdr-app/mods/chat/transport.js?installed" as string);
  await before.openLink({ wsPort: 4100 });
  await before.openLink({ wsPort: 4100 });
  assert.deepEqual(closed, []);
  await after.openLink({ wsPort: 4100 });
  assert.equal(closed.length, 2);
});
