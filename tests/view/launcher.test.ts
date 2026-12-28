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

const KEPT_HOST = `${app.appHome}/mods/pi-chat/.host`;
const CONFIG = ".local/state/pi-chat/config.json";
const installs = () => app.exec.filter(([command]) => command === `${KEPT_HOST}/bin/install-host`);
/**
 * This computer keeps the host of `version`. The function that it returns ends the install that runs on the server box: with an
 * error, or with the host there.
 */
function keepsHost(version = "2.0.0") {
  app.files.set(`${KEPT_HOST}/VERSION`, `${version}\n`);
  const release = version.replace(/^main \((.*)\)$/, "main-$1");
  have(release);
  let end = (_r: ReturnType<typeof ok>) => {};
  app.onExec = (command) => command.endsWith("/install-host") ? new Promise((resolve) => (end = resolve)) : undefined;
  return async (error?: string) => {
    if (!error) app.files.set(`box:${CONFIG}`, JSON.stringify({ host: "/opt/new/bin/herdr-chat-host", ...build(release) }));
    end(error ? failed(error) : ok());
    await pass(1_500);
  };
}
/** Opens a chat on the server box, which has no pi-chat. */
const onEmptyServer = (chat = "c-1") => launch(undefined, { chat, server: "box", running: false, installed: { host: null } as never });

test("launcher: a chat on a server without a host installs this computer's release there, and then starts", async () => {
  const end = keepsHost();
  const chat = await onEmptyServer();
  assert.match(chat.text, /Installing pi-chat 2\.0\.0 on box…/);
  assert.deepEqual(installs(), [[`${KEPT_HOST}/bin/install-host`, ["me@box"]]]);
  await end();
  assert.deepEqual(shows(chat), ["2.0.0"]);
  assert.equal(installs().length, 1);
});

test("launcher: a build of main is installed on a server too", async () => {
  const end = keepsHost("main (1a2b3c4)");
  const chat = await onEmptyServer();
  assert.match(chat.text, /Installing pi-chat main \(1a2b3c4\) on box…/);
  await end();
  assert.deepEqual(shows(chat), ["main-1a2b3c4"]);
});

test("launcher: a failed install shows the installer's message, and runs again only after a click", async () => {
  const end = keepsHost();
  const chat = await onEmptyServer();
  await end("install: me@box has no Node in a login shell's PATH. Name it with --node.\ninstall: Nothing was changed.\n");
  assert.match(chat.text, /Couldn't install pi-chat 2\.0\.0 on box\. me@box has no Node in a login shell's PATH\. Name it with --node\. .*install\.sh \| sh -s -- --node <path> --pi <path> me@box Try again/);
  await pass(10_000);
  assert.equal(installs().length, 1);
  await chat.click("Try again");
  await pass(500);
  assert.match(chat.text, /Installing pi-chat 2\.0\.0 on box…/);
  await end();
  assert.deepEqual(shows(chat), ["2.0.0"]);
  assert.equal(installs().length, 2);
});

/** Opens two chats on the empty server box, the second while the first one installs. */
async function twoChats() {
  const end = keepsHost();
  const first = await onEmptyServer("c-1");
  const second = await onEmptyServer("c-2");
  return { end, first, second };
}

test("launcher: two chats that open at once on a server without a host lead to one install", async () => {
  const { end, first, second } = await twoChats();
  for (const chat of [first, second]) assert.match(chat.text, /Installing pi-chat 2\.0\.0 on box…/);
  assert.equal(installs().length, 1);
  await end();
  assert.equal(installs().length, 1);
  assert.deepEqual([shows(first), shows(second)], [["2.0.0"], ["2.0.0"]]);
});

test("launcher: if the one install fails, both chats say why", async () => {
  const { end, first, second } = await twoChats();
  await end("install: Copying the host to me@box failed. Nothing was changed.\n");
  for (const chat of [first, second]) assert.match(chat.text, /Couldn't install pi-chat 2\.0\.0 on box\. Copying the host to me@box failed\. Try again/);
  assert.equal(installs().length, 1);
});

test("launcher: a chat takes over from one that was closed during its install", async () => {
  const end = keepsHost();
  const lost = { beat: Date.now(), ended: false, error: null };
  (globalThis as any)[Symbol.for("pi-chat.hostInstalls")].set("box", lost);
  const chat = await onEmptyServer();
  assert.equal(installs().length, 0);
  await pass(10_500);
  assert.equal(installs().length, 1);
  await end();
  assert.deepEqual(shows(chat), ["2.0.0"]);
});

test("launcher: a server whose pi-chat names no release gets this computer's, and an open chat then offers a restart", async () => {
  const end = keepsHost();
  const chat = await launch(undefined, { server: "box", installed: build() });
  assert.match(chat.text, /Installing pi-chat 2\.0\.0 on box…/);
  await end();
  assert.match(chat.text, /host runs an older pi-chat.*Restart/);
});

test("launcher: a server can't name a file or an argument in place of a release", async () => {
  for (const [i, bad] of ["../../../tmp/x", "1.0.0/../x", "--main", "1.0.0; id", "main-xyz", ""].entries()) {
    const chat = await launch(bad, { chat: `c-${i}`, server: "box", installed: build(bad) });
    assert.match(chat.text, /this computer's pi-chat can't install it there/, bad);
  }
  assert.deepEqual(downloads(), []);
});

const PROGRAMS = `${app.appHome}/programs.json`;
/** What the launcher wrote to programs.json, or null. */
const written = () => {
  const write = app.exec.find(([, args]) => args[2] === PROGRAMS);
  return write ? JSON.parse(write[1][3]!) : null;
};
let loads = 0;
/** Opens a chat in a new load of the mod, on a computer with this programs.json (null: none). */
async function loadAgain(programs: string | null) {
  if (programs !== null) app.files.set(PROGRAMS, programs);
  app.props = { chat: "c-1" };
  const { default: Launcher } = await import(`../../herdr-app/mods/launcher/main.js?load=${++loads}`);
  new Launcher().init({}, cx);
  await pass(100);
}

test("launcher: the icons for pull requests join the person's programs.json, and what is there stays", async () => {
  const own = { shells: ["xonsh"], programs: { mytool: { name: "My Tool" }, "pi-pr-open": { name: "Mine" } } };
  await loadAgain(JSON.stringify(own));
  const { shells, programs } = written();
  assert.deepEqual(shells, own.shells);
  assert.deepEqual(Object.keys(programs).sort(), ["mytool", "pi-pr-closed", "pi-pr-draft", "pi-pr-merged", "pi-pr-open", "pi-pr-queued"]);
  assert.deepEqual([programs.mytool, programs["pi-pr-open"]], [own.programs.mytool, own.programs["pi-pr-open"]]);
  assert.deepEqual(programs["pi-pr-draft"], { name: "Pi", icon: "mods/pi-chat/icons/pr/draft.svg", tint: false });

  app.exec.length = 0;
  await loadAgain(JSON.stringify({ shells, programs }));
  assert.equal(written(), null, "nothing is missing");
});

test("launcher: without a programs.json, the app gets one, and one that isn't JSON stays as it is", async () => {
  await loadAgain(null);
  assert.equal(Object.keys(written().programs).length, 5);
  app.exec.length = 0;
  await loadAgain("{ oops");
  assert.equal(written(), null);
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
