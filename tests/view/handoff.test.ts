// Pi's own terminal interface, opened over the chat: /tui for this session, /login and the like for themselves.
import { test } from "node:test";
import assert from "node:assert/strict";
import { app, cx, openChat, pass, refuse, settle, launcher } from "./harness.ts";
import { Screen } from "../fake-herdr/screen.ts";
import { endTerminal, failed, resetApp } from "../fake-herdr/app.ts";

const TUI = { handoff: { argv: ["env", "PI_DIR=/pi", "pi", "--session", "/sessions/s1.jsonl"] } };
const terminals = () => app.hc.filter(([command]) => command === "run").map((args) => args.slice(args.indexOf("--") + 1));
const tuiEnds = async () => {
  endTerminal(app.terminals.find((t) => t.labels["pi-chat.tui"])!.address);
  await pass(1_000);
};

test("/tui: the session opens in Pi's own interface, over the chat, and closes with it", async () => {
  const chat = await openChat({ answers: TUI });
  await chat.command("/tui");
  assert.deepEqual(terminals(), [["env", "PI_DIR=/pi", "pi", "--session", "/sessions/s1.jsonl"]]);
  const tui = app.terminals.at(-1)!;
  assert.equal(tui.labels["pi-chat.tui"], "c-1");
  assert.deepEqual(chat.host.requests("handoff_started"), [{ terminal: tui.address }]);
  const [bar, body] = app.overlays[0]!.spec.layout.children;
  assert.deepEqual(bar.content.props.termbar, { terminal: tui.address, mode: "session", title: "Pi · terminal UI" });
  assert.equal(body.content.terminal, tui.address);

  await pass(1_000);
  await tuiEnds();
  assert.equal(app.overlays.length, 0);
  assert.equal(chat.host.requests("resume").length, 0, "the host goes on by itself");
  await chat.type("hi");
  assert.equal(chat.typed, "hi");
});

test("/tui: the person's own command for Pi's interface replaces the program, not its arguments", async () => {
  app.files.set(`${app.appHome}/data/pi-chat/settings.json`, '{"pi": {"tui": ["nix", "run", "pi"]}}');
  const chat = await openChat({ answers: TUI });
  await chat.command("/tui");
  assert.deepEqual(terminals(), [["env", "PI_DIR=/pi", "nix", "run", "pi", "--session", "/sessions/s1.jsonl"]]);
});

test("/login: its own terminal, with the command typed once Pi is ready; then the chat's Pi starts again", async () => {
  const chat = await openChat();
  await chat.command("/login");
  assert.deepEqual(terminals(), [["pi", "--no-session"]]);
  const { address } = app.terminals.at(-1)!;
  assert.equal(chat.host.requests("handoff").length, 0, "the session stays with the chat");
  assert.deepEqual(app.hc.slice(-2), [["wait", address, "--timeout", "30", "--json"], ["send", address, "/login", "--if", "idle", "--json"]]);
  await pass(1_000);
  await tuiEnds();
  assert.equal(chat.host.requests("resume").length, 1);
});

test("a second terminal isn't opened over the first", async () => {
  const chat = await openChat({ answers: TUI });
  await chat.command("/tui");
  await chat.command("/tui");
  assert.match(chat.text, /Pi's terminal is already open/);
  assert.equal(terminals().length, 1);
});

test("a terminal that can't open: the chat says why, and takes the session back if Pi had let go of it", async () => {
  const chat = await openChat({ answers: { handoff: refuse("no session yet") } });
  await chat.command("/tui");
  assert.match(chat.text, /\/tui: no session yet/);
  chat.host.answers.handoff = TUI.handoff;
  await chat.host.patch({ state: { phase: "handoff" } });
  app.onHc = ([command]) => (command === "run" ? failed("no room") : undefined);
  chat.view.startHandoff("session", "tui", cx);
  await settle();
  assert.match(chat.text, /\/tui: no room/);
  assert.equal(chat.host.requests("resume").length, 1);
});

test("a chat that was reopened during a hand-off shows the terminal again, and closes it only if told to", async () => {
  const chat = await openChat({ state: { phase: "handoff", handoff: { terminal: "t2" } as never } });
  app.terminals.push({ address: "t2", state: "live", labels: { "pi-chat.tui": "c-1" } });
  await chat.click("Show it");
  assert.equal(app.overlays[0]!.spec.layout.children[1].content.terminal, "t2");
  await chat.click("Return to chat");
  assert.match(chat.text, /Close Pi's terminal UI\? What it's doing there stops\./);
  await chat.click("Cancel");
  await chat.click("Return to chat");
  await chat.click("Close it");
  assert.equal(app.terminals.some((t) => t.address === "t2"), false);
  assert.equal(app.overlays.length, 0);
  assert.equal(chat.host.requests("resume").length, 1);
});

test("a chat that was reopened after Pi's interface had ended goes on by itself", async () => {
  const chat = await openChat({ state: { phase: "handoff", handoff: { terminal: "t2" } as never } });
  await pass(2_500);
  assert.equal(chat.host.requests("resume").length, 1);
});

// ---- in a chat on a server: the host names its terminals without the server's name -------

const ON_SERVER = { phase: "handoff", handoff: { terminal: "t2" } as never } as const;
const tuiOnServer = () => app.terminals.push({ address: "box/t2", state: "live", labels: { "pi-chat.tui": "c-1" } });
const resumes = (chat: Awaited<ReturnType<typeof openChat>>) => chat.host.requests("resume").length;

test("on a server, /tui: the terminal runs there, with the server's settings, and the host gets its address there", async () => {
  app.files.set(`${app.appHome}/data/pi-chat/settings.json`, '{"pi": {"tui": ["/Users/me/pi"]}}');
  app.files.set("box:.local/state/pi-chat/settings.json", '{"pi": {"tui": ["/srv/pi"]}}');
  const chat = await openChat({ server: "box", answers: TUI });
  await chat.command("/tui");
  const run = app.hc.find(([command]) => command === "run")!;
  assert.deepEqual(run.slice(0, 3), ["run", "--on", "box"]);
  assert.equal(run[run.indexOf("--cwd") + 1], "/work");
  assert.deepEqual(terminals(), [["env", "PI_DIR=/pi", "/srv/pi", "--session", "/sessions/s1.jsonl"]]);
  const { address } = app.terminals.at(-1)!;
  assert.match(address, /^box\//);
  assert.deepEqual(chat.host.requests("handoff_started"), [{ terminal: address.slice("box/".length) }]);
  assert.equal(app.overlays[0]!.spec.layout.children[1].content.terminal, address);
  await pass(1_000);
  await tuiEnds();
  assert.equal(app.overlays.length, 0);
});

test("on a server, /login, /settings and /scoped-models: each is typed into a terminal there, and the chat's Pi then starts again", async () => {
  for (const name of ["/login", "/settings", "/scoped-models"]) {
    resetApp();
    const chat = await openChat({ server: "box" });
    await chat.command(name);
    assert.deepEqual(app.hc.find(([command]) => command === "run")!.slice(0, 3), ["run", "--on", "box"]);
    const { address } = app.terminals.at(-1)!;
    assert.match(address, /^box\//);
    assert.deepEqual(app.hc.filter(([command]) => command === "send"), [["send", address, name, "--if", "idle", "--json"]]);
    await pass(1_000);
    await tuiEnds();
    assert.equal(resumes(chat), 1);
    chat.view.close(cx);
  }
});

test("on a server, a chat that was reopened during a hand-off shows the terminal again, and closes it only if told to", async () => {
  const chat = await openChat({ server: "box", state: ON_SERVER });
  tuiOnServer();
  await pass(2_500);
  assert.equal(resumes(chat), 0, "the terminal still runs");
  assert.deepEqual(chat.host.requests("handoff_started"), [{ terminal: "t2" }]);
  await chat.click("Show it");
  await pass(1_000);
  assert.equal(app.overlays[0]!.spec.layout.children[1].content.terminal, "box/t2");
  await chat.click("Return to chat");
  assert.match(chat.text, /Close Pi's terminal UI\?/);
  await chat.click("Close it");
  assert.equal(app.terminals.some((t) => t.address === "box/t2"), false);
  assert.equal(resumes(chat), 1);
});

test("on a server, a chat that was reopened after Pi's interface had ended goes on by itself", async () => {
  const chat = await openChat({ server: "box", state: ON_SERVER });
  await pass(2_500);
  assert.equal(resumes(chat), 1);
});

test("while Herdr doesn't list the server's terminals, the chat doesn't take Pi's interface for ended", async () => {
  const chat = await openChat({ server: "box", state: ON_SERVER });
  tuiOnServer();
  const listed = app.terminals;
  app.terminals = [];
  await pass(2_500);
  assert.equal(resumes(chat), 0, "reopened before the app lists them");
  await chat.click("Return to chat");
  assert.match(chat.text, /Herdr doesn't list the terminals of box now/);
  assert.deepEqual([resumes(chat), app.ran.filter(([name]) => name === "terminal.kill").length], [0, 0], "it may still run, so Pi doesn't start a second time");
  app.terminals = listed;
  await chat.click("Show it");
  await pass(1_000);
  app.terminals = [];
  await pass(1_000);
  assert.equal(app.overlays.length, 1, "the dialog stays");
  app.terminals = listed;
  await tuiEnds();
  assert.equal(app.overlays.length, 0);
});

// ---- the bar over the terminal ---------------------------------------------------------

/** The bar, as the overlay shows it. */
async function openBar(mode: "session" | "utility"): Promise<() => Screen> {
  resetApp();
  app.overlays = [{ id: "overlay-1", spec: {} }];
  app.terminals = [{ address: "t2", state: "live", labels: {} }];
  app.props = { overlay: "overlay-1", termbar: { terminal: "t2", mode, title: "Pi · terminal UI" } };
  const { default: HerdrChat } = await import("../../herdr-app/mods/chat/main.js");
  const view = new HerdrChat();
  view.init({ launcher: launcher() }, cx);
  return () => new Screen(view.render(cx));
}

test("the bar: Done ends a terminal that was opened for one task", async () => {
  const bar = await openBar("utility");
  bar().click("Done");
  assert.deepEqual([app.terminals.length, app.overlays.length], [0, 0]);
});

test("the bar: Back to chat asks before it ends Pi's interface", async () => {
  const bar = await openBar("session");
  bar().click("Back to chat");
  assert.match(bar().text, /Quit Pi's terminal UI\?/);
  bar().click("Cancel");
  assert.equal(app.terminals.length, 1);
  bar().click("Back to chat");
  bar().click("Quit it");
  assert.deepEqual([app.terminals.length, app.overlays.length], [0, 0]);
});

test("the bar: Open as tab keeps Pi's interface, in a tab of its own", async () => {
  const bar = await openBar("session");
  bar().click("↗ Open as tab");
  assert.deepEqual(app.ran.at(-1), ["terminal.keep", { terminal: "t2", place: "tab" }]);
  assert.deepEqual([app.terminals.length, app.overlays.length], [1, 0]);
});

// ---- a terminal that another computer opened: its name is taken while it runs ----------

const otherComputers = (server = "") => app.terminals.push({ address: `${server}t9`, name: "chat-tui-c-1", state: "live", argv: ["pi", "--no-session"],
  labels: { "pi-chat.tui": "c-1", "pi-chat.tui.command": "settings" } });

test("/login while another computer's /settings still runs: the chat asks, and Open it shows that terminal here", async () => {
  const chat = await openChat();
  otherComputers();
  await chat.command("/login");
  assert.equal(terminals().length, 0);
  assert.match(chat.text, /Pi's \/settings is still open, maybe from another computer\. \/login can start once it ends\./);
  await chat.click("Open it");
  const [bar, body] = app.overlays[0]!.spec.layout.children;
  assert.deepEqual(bar.content.props.termbar, { terminal: "t9", mode: "utility", title: "Pi · /settings" });
  assert.equal(body.content.terminal, "t9");
  await pass(1_000);
  await tuiEnds();
  assert.equal(app.overlays.length, 0);
  assert.equal(chat.host.requests("resume").length, 1, "the chat's Pi reads what the terminal changed");
});

test("/login while another computer's terminal still runs: End it and start again ends it, then opens /login", async () => {
  const chat = await openChat();
  otherComputers();
  await chat.command("/login");
  await chat.click("End it and start again");
  await settle();
  assert.equal(app.terminals.some((t) => t.address === "t9"), false);
  assert.deepEqual(terminals(), [["pi", "--no-session"]]);
  const tui = app.terminals.at(-1)!;
  assert.equal(tui.labels["pi-chat.tui.command"], "login");
  assert.equal(app.overlays[0]!.spec.layout.children[1].content.terminal, tui.address);
});

test("/tui while another computer's terminal still runs: Cancel leaves it, and the session stays with the chat", async () => {
  const chat = await openChat({ answers: TUI });
  otherComputers();
  await chat.command("/tui");
  assert.equal(chat.host.requests("handoff").length, 0, "Pi keeps the session while the chat asks");
  await chat.click("Cancel");
  assert.doesNotMatch(chat.text, /still open/);
  assert.equal(terminals().length, 0);
  assert.equal(app.terminals.some((t) => t.address === "t9"), true);
});

test("on a server, /login while another computer's terminal still runs there: the chat finds it by its name there", async () => {
  const chat = await openChat({ server: "box" });
  otherComputers("box/");
  await chat.command("/login");
  assert.ok(app.hc.some((args) => args[0] === "get" && args[1] === "box/chat-tui-c-1"));
  await chat.click("Open it");
  assert.equal(app.overlays[0]!.spec.layout.children[1].content.terminal, "box/t9");
  await chat.command("/login");
  assert.match(chat.text, /Pi's terminal is already open/);
});
