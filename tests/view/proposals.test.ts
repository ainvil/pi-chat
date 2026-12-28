// The cards of the chats that the agent proposes.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { ProposalDetail } from "../../host/timeline.ts";
import { Host, answer, app, chatPane, cx, openChat, pass, refuse, tab, tool, user } from "./harness.ts";
import { allPanes, failed } from "../fake-herdr/app.ts";

const proposal = (title: string, more: Partial<ProposalDetail> = {}) => tool(title, { name: "propose_chat", detail: {
  type: "proposal", state: "open", id: "11111111-1111-4111-8111-111111111111", title, reason: `Why ${title}.`, folder: "/work/api", message: `Do ${title}.`, ...more } });

test("several cards in one run, between other tool calls: each stands alone, and the calls around it still fold", async () => {
  const [one, two, three] = ["alpha", "beta", "gamma"].map((x) => proposal(x));
  const chat = await openChat({ items: [user("go"), tool("ls"), tool("pwd"), one!, two!, tool("cat a"), tool("cat b"), three!, answer("Done.")] });
  assert.match(chat.text, /Ran 2 commands alpha Why alpha\. First message Start Dismiss beta Why beta\. First message Start Dismiss Ran 2 commands gamma Why gamma\. First message Start Dismiss Done\./);
  await chat.click(`#proposal-start-${three!.id}`);
  await chat.click(`#proposal-dismiss-${one!.id}`);
  assert.deepEqual(chat.host.requests("start_proposal"), [{ item: three!.id }]);
  assert.deepEqual(chat.host.requests("dismiss_proposal"), [{ item: one!.id }]);
});

test("while Pi works on after a card, the last line says so, until a step has its own row", async () => {
  const card = proposal("alpha");
  const chat = await openChat({ items: [user("go"), tool("ls"), card], state: { phase: "working" } });
  assert.match(chat.text, /ls .*alpha Why alpha\. First message Start Dismiss Working/);
  await chat.host.patch({ upsert: [tool("npm test", { title: "$ npm test", status: "running" })] });
  assert.match(chat.text, /Start Dismiss Running npm test/);
  assert.doesNotMatch(chat.text, /Working/);
});

test("a card opens to the full first message", async () => {
  const message = `${"word ".repeat(2_000)}end`;
  const card = proposal("alpha", { message });
  const chat = await openChat({ items: [user("go"), card] });
  assert.doesNotMatch(chat.text, /word/);
  await chat.click("First message");
  assert.match(chat.text, /api Copy message (word )+end/);
  await chat.click("Copy message");
  assert.equal(app.clipboard, message);
});

test("a dismissed card is one line, which still opens to the message", async () => {
  const chat = await openChat({ items: [user("go"), proposal("alpha", { state: "dismissed" })] });
  assert.match(chat.text, /go Dismissed: alpha/);
  assert.doesNotMatch(chat.text, /Why alpha|Start/);
  await chat.click("Dismissed: alpha");
  assert.match(chat.text, /Do alpha\./);
});

test("a started card leads to the new chat, and opens it again if its tab was closed", async () => {
  const card = proposal("alpha", { state: "starting", chat: "c-9" });
  const chat = await openChat({ items: [user("go"), card] });
  assert.match(chat.text, /Starting…/);
  assert.equal(chat.screen.has("Go to the new chat"), false);
  await chat.host.patch({ upsert: [{ ...card, detail: { ...card.detail, state: "started" } } as never] });
  assert.match(chat.text, /Started/);
  await chat.click("First message");
  const went = () => app.ran.filter(([name]) => /^tab\.(new|select)$/.test(name)).length;
  assert.equal(went(), 0, "a click on the message stays in this chat");
  await chat.click("Go to the new chat");
  const [name, args] = app.ran.at(-1)!;
  assert.deepEqual([name, args.props.chat, args.props.cwd], ["tab.new", "c-9", "/work/api"]);
  app.spaces[0]!.tabs.push(tab("tab2", "new", chatPane("p9", "c-9")));
  await chat.click("Go to the new chat");
  assert.deepEqual(app.ran.slice(-2), [["tab.select", { id: "tab2" }], ["pane.focus", { pane: "p9" }]]);
});

test("a start that went wrong says so", async () => {
  const chat = await openChat({ items: [user("go"), proposal("alpha", { state: "started", chat: "c-9", problem: "The first message wasn't sent. No host." }), proposal("beta")],
    answers: { start_proposal: refuse("The folder /work/api doesn't exist.") } });
  assert.match(chat.text, /The first message wasn't sent\. No host\. The message is still on this card\. Started/);
  await chat.click("Start");
  assert.match(chat.text, /The folder \/work\/api doesn't exist\./);
});

test("a card whose outcome the host can't read has no buttons", async () => {
  const chat = await openChat({ items: [user("go"), proposal("alpha", { problem: "The host can't read it." })] });
  assert.match(chat.text, /Why alpha\. First message The host can't read it\./);
  assert.doesNotMatch(chat.text, /Start|Dismiss|still on this card/);
});

const background = (more: object) => ({ t: "open_chat", chat: "c-9", cwd: "/work/api", ...more });

test("the host's request for a tab says whether the person stays in this chat", async () => {
  const chat = await openChat();
  for (const more of [{ background: true }, {}]) {
    chat.host.send(background(more));
    await chat.host.patch({});
  }
  assert.deepEqual(app.ran.filter(([name]) => name === "tab.new").map(([, a]) => a.focus), [false, undefined]);
});

test("a chat opened in the background gets its host from this chat, since Herdr runs its own view only once it shows", async () => {
  const chat = await openChat();
  const hosts = () => app.hc.filter(([command]) => command === "run");
  chat.host.send(background({ background: true }));
  await pass(1_000);
  assert.equal(hosts().length, 0, "no host before the tab is there");
  app.spaces[0]!.tabs.push(tab("tab2", "pi", chatPane("p9", "c-9")));
  await pass(1_000);
  assert.equal(hosts().length, 1);
  const args = hosts()[0]!;
  assert.equal(args[args.indexOf("--label") + 1], "pi-chat.chat=c-9");
  assert.equal(args[args.indexOf("--cwd") + 1], "/work/api");
  const other = new Host({ chat: "c-9" });
  other.port = 4200;
  other.start(app.terminals.at(-1)!.address);
  await pass(5_000);
  assert.equal(other.connections, 1);
  other.stop();
  await pass(70_000);
  assert.equal(hosts().length, 1, "this chat let go of it");
});

test("after an update, the host of a chat opened in the background is of a newer release: this chat lets go of it once it answers", async () => {
  const chat = await openChat();
  chat.host.send(background({ background: true }));
  await pass(1_000);
  app.spaces[0]!.tabs.push(tab("tab2", "pi", chatPane("p9", "c-9")));
  await pass(1_000);
  const other = new Host({ chat: "c-9", build: { version: "2.0.0", release: "2.0.0", build: "b2" } });
  other.port = 4200;
  other.start(app.terminals.at(-1)!.address);
  await pass(5_000);
  const log = (chat.view.logLines as string[]).join("\n");
  assert.doesNotMatch(log, /c-9: connection:/);
  await pass(70_000);
  assert.doesNotMatch((chat.view.logLines as string[]).join("\n"), /gave up on its host/);
});

/** Opens a chat in a background tab of this one's space, up to the point where its host has registered. */
async function openInBackground(options: Parameters<typeof openChat>[0] = {}) {
  const chat = await openChat(options);
  const here = (id: string) => (options.server ? `${options.server}/${id}` : id);
  chat.host.send(background({ background: true }));
  await pass(1_000);
  app.spaces[0]!.tabs.push(tab(here("tab2"), "pi", chatPane(here("p9"), "c-9")));
  await pass(1_000);
  const terminal = app.terminals.at(-1)!;
  const host = new Host({ chat: "c-9", ...(options.server ? { server: options.server } : {}) });
  host.port = 4200;
  host.start(terminal.address.replace(/^.*\//, ""));
  return { terminal, log: () => (chat.view.logLines as string[]).join("\n"), panes: () => [...allPanes()].filter(({ node }) => node.content?.terminal === terminal.address).map(({ node, tab: at }) => [at.id, node.hidden]) };
}

for (const server of [undefined, "box"]) {
  test(`a chat opened in the background ${server ? "on a server " : ""}counts among Herdr's agents before its tab is shown`, async () => {
    // Herdr shows a labeled terminal that has no pane yet as a pane of its own, so the hidden pane has to come first.
    const atLabel: unknown[] = [];
    const chat = await openInBackground({ ...(server ? { server } : {}) });
    const { onHc } = app;
    app.onHc = (args) => {
      if (args[0] === "label" && args.some((x) => x.startsWith("herdr.tab="))) atLabel.push(chat.panes());
      return onHc(args);
    };
    await pass(8_000);
    const tab2 = server ? `${server}/tab2` : "tab2";
    assert.deepEqual(chat.panes(), [[tab2, true]]);
    assert.deepEqual([chat.terminal.labels["herdr.space"], chat.terminal.labels["herdr.tab"]], ["s1", "tab2"]);
    assert.deepEqual(atLabel, [[[tab2, true]]]);
    const version = app.docVersion;
    await pass(70_000);
    assert.equal(app.docVersion, version, "once is enough");
  });
}

test("a background chat's host gets no labels while its hidden pane can't be written", async () => {
  const chat = await openInBackground();
  app.onExec = (_command, args) => (args.at(-1)!.includes("doc.set") ? failed("read-only") : undefined);
  await pass(8_000);
  assert.deepEqual([chat.panes(), chat.terminal.labels["herdr.tab"]], [[], undefined]);
  app.onExec = () => undefined;
  await pass(5_000);
  assert.deepEqual([chat.panes(), chat.terminal.labels["herdr.tab"]], [[["tab2", true]], "tab2"]);
});

test("if hc can't label a background chat's host, the chat tries again and logs it once", async () => {
  const chat = await openInBackground();
  app.onHc = (args) => (args[0] === "label" && args.some((x) => x.startsWith("herdr.tab=")) ? failed("busy") : undefined);
  await pass(20_000);
  assert.equal(chat.log().match(/hc label/g)?.length, 1);
  app.onHc = () => undefined;
  await pass(3_000);
  assert.equal(chat.terminal.labels["herdr.tab"], "tab2");
});

test("a background tab that the person already closed gets no pane", async () => {
  const chat = await openInBackground();
  app.spaces[0]!.tabs.pop();
  await pass(3_000);
  assert.match(chat.log(), /c-9: its tab was closed/);
  await pass(70_000);
  assert.deepEqual([chat.panes(), chat.terminal.labels["herdr.tab"]], [[], undefined]);
});

test("the card of an earlier turn, reached by a jump, leads to the new chat too", async () => {
  const [asked, card] = [user("go"), proposal("alpha", { state: "started", chat: "c-9" })];
  const more = (n: number) => Array.from({ length: n }, (_, i) => answer(`answer ${i}.`));
  const page = [asked, card, ...more(98)];
  const chat = await openChat({ items: more(200), hasOlder: true, answers: { history: () => ({ items: page, hasOlder: false }) } });
  chat.view.jumpTo(asked.id, cx);
  await pass(100);
  assert.ok(chat.view.store.page, "the earlier turn is a page of its own");
  await chat.click("Go to the new chat");
  const [name, args] = app.ran.at(-1) ?? [];
  assert.deepEqual([name, args?.props.chat], ["tab.new", "c-9"]);
});
