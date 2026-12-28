// How the chat starts its host, loses it and finds it again.
import { test } from "node:test";
import assert from "node:assert/strict";
import { answer, app, chatPane, openChat, pass, settle, tab, user } from "./harness.ts";
import type { Chat } from "./harness.ts";
import { failed, ok, startTerminal } from "../fake-herdr/app.ts";
import type { Terminal } from "../fake-herdr/app.ts";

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
  assert.deepEqual(new Set(program.slice(0, bin)), new Set(["/usr/bin/env", "HTTPS_PROXY=http://proxy", "PI_REGION=eu", "FROM_PANE=1", "HERDR_CHAT_NODE=/opt/node",
    "PI_CHAT_HOST_ENV=HTTPS_PROXY,PI_REGION,FROM_PANE,HERDR_CHAT_NODE"]));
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

/** herdr-core lost the host in a restart, and runs a shell in its terminal. The shell may become the host again (host/resume.ts). */
function restartCore(chat: Chat): Terminal {
  const terminal = app.terminals.find((t) => t.labels["pi-chat.chat"] === chat.host.chat)!;
  Object.assign(terminal, { argv: ["/bin/bash"], pid: 90 });
  chat.host.pid = null;
  chat.host.start(terminal.address.replace(/^box\//, "")); // the host cleared its pid on its way out
  app.servers.clear();
  chat.host.hangUp();
  return terminal;
}

for (const server of [undefined, "box"]) {
  test(`the ${server ? "server" : "computer"} restarts: the chat goes on with the host that herdr-core started again, without a click`, async () => {
    const chat = await openChat({ items: [user("the plan")], ...(server ? { server } : {}) });
    const terminal = restartCore(chat);
    await pass(3_000);
    chat.host.pid = 90;
    chat.host.start(terminal.address.replace(/^box\//, ""));
    await pass(2_500);
    assert.equal(chat.host.connections, 2);
    assert.match(chat.text, /the plan/);
    assert.doesNotMatch(chat.text, /stopped|Reconnecting/);
    app.servers.clear(); // busy: the chat waits for this host, as for any other that runs
    chat.host.hangUp();
    await pass(100_000);
    assert.match(chat.text, /Reconnecting…/);
    assert.ok(app.terminals.includes(terminal), "the sweep leaves the host alone");
    assert.deepEqual(hosts(), []);
  });
}

test("the computer restarts, and herdr-core has only a shell in the host's place: the chat offers Restart, and the shell goes", async () => {
  const chat = await openChat();
  const terminal = restartCore(chat);
  await pass(100_000);
  assert.match(chat.text, /The chat's host stopped\. .*Restart/);
  assert.ok(!app.terminals.includes(terminal));
  assert.deepEqual(hosts(), []);
});

test("the sweep leaves the host of a chat in a background tab alone after a restart, and ends a shell there", async () => {
  await openChat();
  const terminals = ["c-8", "c-9"].map((id, i) => {
    app.spaces[0]!.tabs.push(tab(`tab-${id}`, id, chatPane(`pane-${id}`, id)));
    const terminal = startTerminal({ argv: ["/bin/bash"], pid: 90 + i, labels: { "pi-chat.chat": id } });
    app.files.set(`${app.appHome}/data/pi-chat/chats/${id}.json`, JSON.stringify({ chat: id, pid: id === "c-8" ? 90 : null, terminal: terminal.address }));
    return terminal;
  });
  await pass(100_000);
  assert.deepEqual(terminals.map((t) => app.terminals.includes(t)), [true, false]);
});

test("somebody ends the host with hc kill: the chat offers Restart, whatever the exit code", async () => {
  const chat = await openChat();
  const terminal = app.terminals.find((t) => t.labels["pi-chat.chat"] === "c-1")!;
  app.onHc = ([command, address]) => (command === "get" && address === terminal.address
    ? ok(JSON.stringify({ ...terminal, state: "finished", exit_code: 129, reason: "killed" })) : undefined);
  chat.host.stop();
  await pass(60_000);
  assert.match(chat.text, /The chat's host stopped\. .*Restart/);
  assert.deepEqual(hosts(), []);
});

test("the sweep doesn't end what may be another chat's host while it can't read that chat's registry", async () => {
  const chat = await openChat();
  app.spaces[0]!.tabs.push(tab("tab2", "other", chatPane("p9", "c-9")));
  const other = startTerminal({ argv: ["/bin/bash"], pid: 91, labels: { "pi-chat.chat": "c-9" } });
  app.files.set(`${app.appHome}/data/pi-chat/chats/c-9.json`, "{");
  await pass(100_000);
  assert.ok(app.terminals.includes(other));
  assert.equal(chat.host.connections, 1);
});

test("the computer restarts, and the host can't start again: the chat says why, and starts one on Retry", async () => {
  const chat = await openChat({ items: [user("the plan")] });
  const terminal = restartCore(chat);
  await pass(1_000);
  app.terminals = app.terminals.filter((t) => t !== terminal);
  let asked = 0;
  app.onHc = ([command, address]) => {
    if (address !== terminal.address) return undefined;
    if (command === "read") return ok("Cannot find module 'ws'\n");
    return command === "get" ? (asked++, ok(JSON.stringify({ ...terminal, state: "finished", exit_code: 1, reason: "exited" }))) : undefined;
  };
  await pass(60_000);
  assert.match(chat.text, /The chat's host failed to start \(code 1\):\s+Cannot find module 'ws' Retry/);
  assert.match(chat.text, /the plan/);
  assert.equal(asked, 1);
  assert.deepEqual(hosts(), []);
  await chat.click("Retry");
  await pass(2_500);
  assert.equal(hosts().length, 1);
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
  // The view of another release has modules of its own.
  const after: typeof before = await import("../../herdr-app/mods/chat/transport.js?release=2.0.0" as string);
  const load = async (release: string, number: number) => (await import(`../../herdr-app/mods/chat/util.js${release}`)).setOwn({ release, load: number });
  await load("", 1);
  await load("?release=2.0.0", 1);
  await before.openLink({ wsPort: 4100 });
  await before.openLink({ wsPort: 4100 });
  await after.openLink({ wsPort: 4100 });
  assert.deepEqual(closed, [], "chats of two releases are open side by side");
  await load("?release=2.0.0", 2);
  await after.openLink({ wsPort: 4100 });
  assert.equal(closed.length, 3);
});
