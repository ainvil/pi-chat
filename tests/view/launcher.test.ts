// The launcher (herdr-app/mods/launcher): which release's view a chat gets, and what the chat says while it can't have it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Screen, answer, app, cx, launchChat, pass, user } from "./harness.ts";
import type { Build, Chat, ChatOptions } from "./harness.ts";
import { failed, ok, startTerminal } from "../fake-herdr/app.ts";

const viewFile = (release: string) => `${app.appHome}/mods/pi-chat/.views/${release}/main.js`;
/** This computer has the views of these releases. */
const have = (...releases: string[]) => releases.forEach((r) => app.files.set(viewFile(r), "// a view"));
/** The release of the view that shows, by the folder of its icons. */
const shows = (chat: Chat) => [...new Set(chat.screen.all((el) => el.type === "svg").map(({ el }) => /\.views\/([^/]+)\//.exec(el.args[0])?.[1]))];
const downloads = () => app.exec.filter(([, args]) => args[0]?.endsWith("/install.sh"));
const hosts = () => app.hc.filter(([command]) => command === "run");
/** The host ends with its terminal. */
const endsWithTerminal = (chat: Chat) => (app.onHc = ([command]) => void (command === "kill" && chat.host.stop()));
const build = (release?: string): Build => ({ version: release ?? "0.1.0", ...(release ? { release } : {}), build: `build of ${release}` });
/** Opens a chat whose host runs `release`. */
const launch = (release: string | undefined, options: ChatOptions = {}) => launchChat({ items: [user("the plan"), answer("Here it is.")], build: build(release), ...options });

test("launcher: a chat gets the view of the release that its host runs, not of the installed one", async () => {
  have("1.0.0", "2.0.0");
  const chat = await launch("1.0.0", { installed: build("2.0.0") });
  assert.match(chat.text, /the plan Here it is\./);
  assert.deepEqual(shows(chat), ["1.0.0"]);
  assert.equal(chat.host.connections, 1);
  assert.deepEqual(downloads(), []);
});

test("launcher: a chat without a host gets the view of the installed release, also on a server", async () => {
  for (const server of [undefined, "box"]) {
    have("1.0.0", "2.0.0");
    const chat = await launch("1.0.0", { chat: `c-${server}`, installed: build("2.0.0"), running: false, ...(server ? { server } : {}) });
    assert.deepEqual(shows(chat), ["2.0.0"]);
  }
});

test("launcher: this computer downloads a view that it lacks, and the chat then shows it", async () => {
  let arrive = () => {};
  app.onExec = (_command, args) => args[0]?.endsWith("/install.sh")
    ? new Promise((resolve) => (arrive = () => (have("1.0.0"), resolve(ok())))) : undefined;
  const chat = await launch("1.0.0", { server: "box" });
  assert.match(chat.text, /Downloading the chat view of pi-chat 1\.0\.0…/);
  // It runs on this computer: a server never says what runs here.
  assert.deepEqual(downloads(), [["/bin/sh", [`${app.appHome}/mods/pi-chat/install.sh`, "--version", "1.0.0", "--view", app.appHome]]]);
  arrive();
  await pass(1_000);
  assert.match(chat.text, /the plan Here it is\./);
  assert.deepEqual(shows(chat), ["1.0.0"]);
});

test("launcher: a download with a wrong checksum is not loaded, and the chat says why", async () => {
  let answer = failed("install: The download pi-chat-1.0.0.tar.gz doesn't match its checksum. Nothing was changed.\n");
  app.onExec = (_command, args) => args[0]?.endsWith("/install.sh") ? answer : undefined;
  const chat = await launch("1.0.0");
  assert.match(chat.text, /Couldn't get the chat view of pi-chat 1\.0\.0\. The download pi-chat-1\.0\.0\.tar\.gz doesn't match its checksum\. Try again/);
  assert.equal(chat.host.connections, 0);
  await pass(10_000);
  assert.equal(downloads().length, 1, "it waits for the person");

  have("1.0.0");
  answer = ok();
  await chat.click("Try again");
  await pass(1_000);
  assert.match(chat.text, /the plan Here it is\./);
});

test("launcher: a build of main has no download, so the chat names the command that brings its view", async () => {
  const chat = await launch("main-1a2b3c4", { server: "box" });
  assert.match(chat.text, /lacks the chat view of pi-chat main-1a2b3c4, .*Run bin\/install --main with the SSH address of box in a checkout/);
  assert.doesNotMatch(chat.text, /Restart/);
  have("main-1a2b3c4");
  await pass(4_000);
  assert.deepEqual(shows(chat), ["main-1a2b3c4"]);
  assert.deepEqual(downloads(), []);
});

test("launcher: a chat on a build of main without a view here can restart on the installed release", async () => {
  have("2.0.0");
  const chat = await launch("main-1a2b3c4", { installed: build("2.0.0") });
  endsWithTerminal(chat);
  await chat.click("Restart");
  await pass(3_000);
  assert.deepEqual(shows(chat), ["2.0.0"]);
  assert.deepEqual(hosts().map((args) => args[args.indexOf("--session") + 1]), ["/sessions/s1.jsonl"]);
});

test("launcher: a host that names no release restarts on the installed one, and keeps the conversation", async () => {
  have("2.0.0");
  const chat = await launch(undefined, { installed: build("2.0.0") });
  endsWithTerminal(chat);
  const [old] = app.terminals;
  assert.match(chat.text, /host runs an older pi-chat.*Restart it to go on; the conversation stays\./);
  assert.equal(hosts().length, 0);
  await chat.click("Restart");
  await pass(3_000);
  assert.ok(!app.terminals.includes(old!));
  assert.deepEqual(hosts().map((args) => args[args.indexOf("--session") + 1]), ["/sessions/s1.jsonl"]);
  assert.deepEqual(shows(chat), ["2.0.0"]);
});

test("launcher: the chat says what a restart of its old host would stop", async () => {
  const idle = await launch(undefined, { installed: build("2.0.0") });
  assert.doesNotMatch(idle.text, /subagents|working/);
  startTerminal({ parent: `t${app.terminalsStarted + 2}` }); // (the next chat's host)
  const chat = await launch(undefined, { chat: "c-2", installed: build("2.0.0") });
  assert.match(chat.text, /subagents, still run, and a restart loses their reports/);
});

test("launcher: the entry of a host that crashed doesn't count, so the chat starts on the installed release", async () => {
  have("2.0.0");
  for (const [i, release] of [undefined, "1.0.0", "main-1a2b3c4"].entries()) {
    const chat = await launch(release, { chat: `c-${i}`, installed: build("2.0.0"), crashed: true });
    assert.deepEqual(shows(chat), ["2.0.0"]);
  }
  assert.deepEqual(downloads(), []);
});

test("launcher: a host that can't be ended: the chat says why", async () => {
  const chat = await launch(undefined, { installed: build("2.0.0") });
  app.onHc = ([command]) => (command === "kill" ? failed("the server is away") : undefined);
  await chat.click("Restart");
  await pass(1_000);
  assert.match(chat.text, /can't end its old host: the server is away Try again/);
});

test("launcher: an install that names no release is too old, and a restart wouldn't help", async () => {
  const chat = await launch(undefined, { server: "box", installed: build() });
  assert.match(chat.text, /The pi-chat on box is too old for this computer's\. To install it, run this on your computer: curl .*install\.sh \| sh -s -- me@box/);
  assert.doesNotMatch(chat.text, /Restart/);
});

test("launcher: a server can't name a file or an argument in place of a release", async () => {
  for (const [i, bad] of ["../../../tmp/x", "1.0.0/../x", "--main", "1.0.0; id", "main-xyz", ""].entries()) {
    const chat = await launch(bad, { chat: `c-${i}`, server: "box", installed: build(bad) });
    assert.match(chat.text, /too old/, bad);
  }
  assert.deepEqual(downloads(), []);
});

test("launcher: once the host runs another release, its view goes on with the draft", async () => {
  have("1.0.0", "2.0.0");
  const chat = await launch("1.0.0", { installed: build("2.0.0") });
  await chat.type("half a sentence");
  chat.view.view.composer.addChip("/state/attachments/c-1/shot.png");
  chat.host.stop();
  Object.assign(chat.host, { build: build("2.0.0"), pid: 5151, port: 4101 });
  const [terminal] = app.terminals.filter((t) => t.labels["pi-chat.chat"] === "c-1");
  chat.host.start(terminal?.address ?? "t9");
  await pass(6_000);
  assert.deepEqual(shows(chat), ["2.0.0"]);
  assert.match(chat.text, /the plan Here it is\./);
  assert.equal(chat.typed, "half a sentence");
  assert.deepEqual(chat.view.view.composer.chips.map((c: { path: string }) => c.path), ["/state/attachments/c-1/shot.png"]);
});

test("launcher: an overlay gets the view of the chat that opened it", async () => {
  have("1.0.0", "2.0.0");
  const { default: Launcher } = await import("../../herdr-app/mods/launcher/main.js");
  app.props = { release: "1.0.0", viewer: { path: "data/x.png", w: 10, h: 10, want: [400, 300] } };
  const view: any = new Launcher();
  view.init({}, cx);
  await pass(500);
  assert.equal(view.release, "1.0.0");
  assert.equal(new Screen(view.render(cx)).all((el) => el.props.id === "viewer-frame").length, 1);
});
