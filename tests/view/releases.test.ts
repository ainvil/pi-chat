// A new release of pi-chat, which a chat on a server offers and installs (releases.js).
import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { NOW, app, dice, openChat, pass } from "./harness.ts";
import type { Chat, ChatOptions } from "./harness.ts";
import { failed, ok } from "../fake-herdr/app.ts";

const { newer, offers } = await import("../../herdr-app/mods/chat/releases.js");
const CONFIG = "box:.local/state/pi-chat/config.json";
const SETTINGS = "/home/me/.config/herdr-app/data/pi-chat/settings.json";
const LOG = "/home/me/.config/herdr-app/data/pi-chat/install.log";
const VERSION = "/home/me/.config/herdr-app/mods/pi-chat/VERSION";
const HOUR = 3600_000;

type Setup = { latest?: string | null; commitAt?: number; config?: object; updates?: string; mods?: string } & ChatOptions;

/** The newest release on GitHub, or null if the Mac is offline. */
let github: { version: string; commitAt: number } | null = null;
const looks = () => app.exec.filter(([, args]) => args[1]?.includes("/releases/latest"));
/** The installs that were started: the arguments of the script. */
const started = () => app.exec.filter(([, args]) => args[1]?.includes("/install.sh")).map(([, args]) => args.slice(2));

/** Opens a chat on the server box, whose install is 1.0.0 unless `config` says otherwise. */
async function open({ latest = "1.1.0", commitAt = NOW, config = {}, updates, mods, ...options }: Setup = {}): Promise<Chat> {
  github = latest === null ? null : { version: latest, commitAt };
  if (updates) app.files.set(SETTINGS, JSON.stringify({ updates }));
  if (mods) app.files.set(VERSION, `${mods}\n`);
  const chat = await openChat({ server: "box", atRest: false, ...options });
  // (openChat has set how programs answer, and the chat hasn't run any yet that matters here.)
  const { onExec } = app;
  app.onExec = (command, args, on) => {
    if (!args[1]?.includes("/releases/latest")) return onExec(command, args, on);
    return github ? ok(JSON.stringify({ tag_name: `v${github.version}`, created_at: new Date(github.commitAt).toISOString() })) : failed("curl: (6) Could not resolve host");
  };
  app.files.set(CONFIG, JSON.stringify({ host: "/opt/pi-chat/bin/herdr-chat-host", node: "/opt/node", pi: "pi", version: "1.0.0", build: "b1", installedAt: NOW - HOUR, ...config }));
  await (chat.view.updater.load() as Promise<void>);
  await pass(1_500);
  return chat;
}

/** The installer ends, after it wrote `config` on the server. */
async function finish(code: number, output: string, config?: object): Promise<void> {
  if (config) app.files.set(CONFIG, JSON.stringify({ host: "/opt/new/bin/herdr-chat-host", ...config }));
  app.files.set(LOG, `${output}\nexit ${started().at(-1)![2]} ${code}\n`);
  await pass(2_500);
}
const INSTALLED = { version: "1.1.0", build: "b2", installedAt: NOW + HOUR };

test("releases: a newer one is offered, and none for the installed or an older one", async () => {
  assert.match((await open()).text, /pi-chat 1\.1\.0 is available\..*Update/);
  app.shared.clear();
  assert.doesNotMatch((await open({ latest: "1.0.0" })).text, /available/);
  app.shared.clear();
  assert.doesNotMatch((await open({ latest: "0.9.9" })).text, /available/);
});

test("releases: a click installs it for the chat's server, and the chat then restarts once Pi is done", async () => {
  const chat = await open({ config: { installOptions: ["--node", "/opt/node 24"] }, state: { phase: "working" } });
  await chat.click("Update");
  await pass(500);
  assert.match(chat.text, /Installing pi-chat 1\.1\.0…/);
  assert.deepEqual(started().map(([home, log, , ...rest]) => [home, log, ...rest]), [[app.appHome, LOG, "1.1.0", "--node", "/opt/node 24", "me@box"]]);

  await finish(0, "Installed pi-chat 1.1.0.", INSTALLED);
  assert.match(chat.text, /pi-chat 1\.1\.0: this chat restarts when Pi is done/);
  assert.equal(chat.host.requests("shutdown").length, 0);
  await chat.host.patch({ state: { phase: "idle" } });
  await pass(500);
  assert.equal(chat.host.requests("shutdown").length, 1);
});

test("releases: the click outlives the reload of the mod during the install", async () => {
  const before = await open();
  await before.click("Update");
  await pass(500);
  before.host.stop();
  before.view.updater.releases.tick = () => false; // the old view is gone
  const script = started().at(-1)!;

  const chat = await openChat({ server: "box" }); // the same chat, in the new code
  assert.match(chat.text, /Installing pi-chat 1\.1\.0…/);
  app.files.set(CONFIG, JSON.stringify({ host: "/opt/new/bin/herdr-chat-host", ...INSTALLED }));
  app.files.set(LOG, `exit ${script[2]} 0\n`);
  await pass(3_000);
  assert.equal(chat.host.requests("shutdown").length, 1);
});

test("releases: another chat's install only offers a restart here", async () => {
  const chat = await open();
  await chat.click("Update");
  await pass(500);
  const install = app.shared.get("pi-chat.install") as { running: object };
  app.shared.set("pi-chat.install", { ...install, running: { ...install.running, by: "c-other" } });
  await finish(0, "", INSTALLED);
  assert.match(chat.text, /pi-chat 1\.1\.0 is installed.*Restart/);
  assert.equal(chat.host.requests("shutdown").length, 0);
});

test("releases: a failed install shows the installer's message, and the chat goes on", async () => {
  const chat = await open();
  await chat.click("Update");
  await pass(500);
  await finish(1, "Downloading pi-chat 1.1.0\ninstall: Node on box (/opt/node) is version 22.1.0. pi-chat needs 24 or later. Name another with --node.\ninstall: Nothing was changed.");
  assert.match(chat.text, /Couldn't install pi-chat 1\.1\.0\. Node on box \(\/opt\/node\) is version 22\.1\.0\. .* Nothing was changed\..*Try again/);
  assert.equal(chat.host.requests("shutdown").length, 0);

  await chat.click("Try again");
  await pass(500);
  assert.equal(started().length, 2);
  assert.match(chat.text, /Installing/);
});

test("releases: a failed install also shows what ssh or pi said before the installer's message", async () => {
  const chat = await open();
  await chat.click("Update");
  await pass(500);
  await finish(1, "Installing pi-chat 1.1.0 on me@box and in /home/me\ntar: No space left on device\ninstall: Copying the host to me@box failed. Nothing was changed.");
  assert.match(chat.text, /Couldn't install pi-chat 1\.1\.0\. tar: No space left on device Copying the host to me@box failed\./);
});

test("releases: a warning of an install that worked is a notice of the app", async () => {
  const chat = await open();
  await chat.click("Update");
  await pass(500);
  await finish(0, "install: Could not add the icons for pull requests.\nInstalled pi-chat 1.1.0. A chat that is open now offers a restart.", INSTALLED);
  assert.deepEqual(app.notices.map((n) => n.body), ["Could not add the icons for pull requests."]);
});

test("releases: while another server's install runs, the bar says so, and has no button", async () => {
  app.shared.set("pi-chat.install", { running: { at: NOW, server: "other", version: "1.1.0", by: "c-9" }, ended: {} });
  const chat = await open();
  assert.match(chat.text, /Installing pi-chat 1\.1\.0 for other\./);
  await assert.rejects(chat.click("Update"));
  assert.equal(started().length, 0);
});

test("releases: a click doesn't go back to an older pi-chat that another Mac has replaced on the server", async () => {
  for (const now of [{ version: "1.2.0", installedAt: NOW }, { installedAt: NOW + HOUR }]) {
    app.shared.clear();
    const chat = await open();
    app.files.set(CONFIG, JSON.stringify({ host: "/opt/new/bin/herdr-chat-host", build: "b3", ...now }));
    await chat.click("Update");
    await pass(1_500);
    assert.equal(started().length, 0);
    assert.doesNotMatch(chat.text, /available|Installing/);
  }
});

test("releases: a click for a release with the same host is used up, so a later install asks again", async () => {
  const chat = await open();
  await chat.click("Update");
  await pass(500);
  await finish(0, "", { version: "1.1.0", build: "b1", installedAt: NOW + HOUR });
  assert.equal(chat.host.requests("shutdown").length, 0);
  app.files.set(CONFIG, JSON.stringify({ host: "/opt/new/bin/herdr-chat-host", ...INSTALLED, version: "1.2.0" }));
  chat.host.hangUp();
  await pass(2_000);
  assert.match(chat.text, /pi-chat 1\.2\.0 is installed.*Restart/);
  assert.equal(chat.host.requests("shutdown").length, 0);
});

test("releases: an install that never says how it ended counts as failed", async () => {
  const chat = await open();
  await chat.click("Update");
  await pass(500);
  mockDate(31 * 60_000);
  await pass(2_500);
  assert.match(chat.text, /The installer didn't finish\./);
});

test("releases: with auto, the chat installs without a click, once per release, and still asks before it restarts", async () => {
  const chat = await open({ updates: "auto" });
  assert.equal(started().length, 1);
  await finish(1, "install: Can't reach me@box with ssh.");
  await pass(5_000);
  assert.equal(started().length, 1);
  assert.match(chat.text, /Can't reach me@box/);
  await chat.click("Try again");
  await pass(500);
  // (The button makes it this chat's install. So start again, to see an install that nobody clicked.)
  app.shared.clear();
  const other = await open({ updates: "auto", chat: "c-2" });
  await finish(0, "", INSTALLED);
  assert.match(other.text, /pi-chat 1\.1\.0 is installed.*Restart/);
  assert.equal(other.host.requests("shutdown").length, 0);
});

test("releases: with off, the chat doesn't look, and offers nothing", async () => {
  const chat = await open({ updates: "off" });
  assert.equal(looks().length, 0);
  assert.doesNotMatch(chat.text, /available/);
});

test("releases: a build of main gets only a release with a later commit", async () => {
  const main = { version: undefined, installedAt: NOW - HOUR };
  assert.doesNotMatch((await open({ config: main, commitAt: NOW - 2 * HOUR })).text, /available/);
  app.shared.clear();
  assert.match((await open({ config: main, commitAt: NOW - HOUR / 2 })).text, /pi-chat 1\.1\.0 is available/);
});

test("releases: a Mac whose mods are older than the server's install is offered the release too", async () => {
  assert.match((await open({ latest: "1.0.0", mods: "0.9.0" })).text, /pi-chat 1\.0\.0 is available/);
  app.shared.clear();
  assert.doesNotMatch((await open({ latest: "1.0.0", mods: "1.0.0" })).text, /available/);
});

test("releases: an open chat looks once a day, and an hour after a look that failed", async () => {
  const chat = await open({ latest: null });
  assert.equal(looks().length, 1);
  assert.doesNotMatch(chat.text, /available|resolve/);
  github = { version: "1.1.0", commitAt: NOW };
  mockDate(HOUR);
  await pass(1_000);
  assert.equal(looks().length, 2);
  assert.match(chat.text, /1\.1\.0 is available/);
  mockDate(23 * HOUR);
  await pass(1_000);
  assert.equal(looks().length, 2);
  mockDate(HOUR);
  await pass(1_000);
  assert.equal(looks().length, 3);
});

test("releases: a chat on this computer doesn't look", async () => {
  await openChat();
  await pass(1_000);
  assert.equal(looks().length, 0);
});

test("releases: whatever the versions, an offer never goes back to an older one", () => {
  const roll = dice(7);
  const version = () => Array.from({ length: 3 }, () => roll(12));
  const num = (v: number[]) => v[0]! * 1e6 + v[1]! * 1e3 + v[2]!;
  for (let i = 0; i < 2000; i++) {
    const [a, b, c] = [version(), version(), version()];
    assert.equal(newer(a.join("."), b.join(".")), num(a) > num(b));
    if (offers({ version: a.join(".") }, { version: b.join(".") }, c.join("."))) assert.ok(num(a) >= num(b) && (num(a) > num(b) || num(a) > num(c)));
    else assert.ok(num(a) < num(b) || (num(a) === num(b) && num(a) <= num(c)));
  }
});

/** The clock jumps, as when the Mac slept. */
function mockDate(ms: number): void {
  mock.timers.setTime(Date.now() + ms);
}
