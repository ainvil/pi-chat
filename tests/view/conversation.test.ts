// The conversation as the chat draws it: messages, tool calls, what Pi is doing, and what a person can do with each.
import { test } from "node:test";
import assert from "node:assert/strict";
import { NOW, answer, app, dice, notice, openChat, pass, thinking, tool, user } from "./harness.ts";
import type { Chat } from "./harness.ts";

const { buildRows } = await import("../../herdr-app/mods/chat/rows.js");

test("tools: calls in a row fold into one line that says what they did, and a click opens it", async () => {
  const chat = await openChat({ items: [user("go"), thinking("hm"), tool("ls"), answer("", { stopReason: "toolUse" }), tool("cat a.txt"),
    ...[2, 1].map((added) => tool("a.ts", { name: "edit", detail: { type: "edit", path: "/work/a.ts", diff: null, added, removed: 1 } })), answer("Done.")] });
  assert.match(chat.text, /Ran 2 commands · edited 1 file /);
  assert.doesNotMatch(chat.text, /cat a\.txt/);
  await chat.click("Ran 2 commands · edited 1 file 1.2s");
  await pass(300);
  assert.match(chat.text, /Thought for 1s.*ls.*cat a\.txt.*Edit a\.ts \+2 −1/);
  await chat.click("Ran 2 commands · edited 1 file 1.2s");
  await pass(300);
  assert.doesNotMatch(chat.text, /cat a\.txt/);
});

test("tools: a group's time holds the wait of a call for the one before it", async () => {
  const waited = tool("make test", { ts: NOW, startedAt: NOW + 60_000, durationMs: 10_000 });
  const chat = await openChat({ items: [user("go"), tool("make", { ts: NOW, startedAt: NOW, durationMs: 60_000 }), waited, answer("Done.")] });
  assert.match(chat.text, /Ran 2 commands 1m10s Done/);
});

test("tools: a group in which a call failed is open from the start", async () => {
  const chat = await openChat({ items: [user("go"), tool("ls"), tool("make", { status: "error", detail: { type: "bash", command: "make", exitCode: 2 } })] });
  assert.match(chat.text, /Ran 2 commands.*make exit 2/);
  const marks = (icon: string) => chat.screen.all((el) => el.type === "svg" && el.args[0].endsWith(`/${icon}.svg`)).length;
  assert.deepEqual([marks("x"), marks("check")], [2, 0], "the group and the call that failed have a ✕, and the finished call has no mark");
  await chat.click("Ran 2 commands");
  await pass(300);
  assert.doesNotMatch(chat.text, /exit 2/);
});

test("tools: a group of thoughts alone says that Pi thought", async () => {
  const chat = await openChat({ items: [user("go"), thinking("hm"), thinking("so"), answer("Yes.")] });
  assert.match(chat.text, /go Thought 1\.2s Yes\./);
});

test("tools: a group names the tools that Pi doesn't bring itself", async () => {
  const other = (name: string, server?: string) => tool(name, { name, detail: { type: "generic", tool: name, ...(server ? { server } : {}) } });
  const says = async (...calls: ReturnType<typeof tool>[]) => {
    const chat = await openChat({ items: [user("go"), thinking("hm"), ...calls, answer("Done.")] });
    return /go (.*) 1\.2s Done\./.exec(chat.text)?.[1];
  };
  assert.equal(await says(other("todo")), "Used todo");
  assert.equal(await says(other("web_fetch"), other("search", "github"), tool("ls"), other("web_fetch")),
    "Ran 1 command · used web_fetch 2 times · used github search");
  assert.equal(await says(other("search"), other("search", "github"), other("search", "gitlab")),
    "Used search · used github search · used gitlab search", "the same tool name on another server is another tool");
  assert.equal(await says(...["a", "b", "c", "a", "d", "c", "e", "f"].map((name) => other(name))),
    "Used a 2 times · used b · used 4 other tools", "the rest is a number of tools, not of calls");
});

test("tools: an open card shows the command and its output, and Show all fetches the rest", async () => {
  const chat = await openChat({ items: [user("go"), tool("seq 1000", { output: "999\n1000\n", outputTruncated: true })], answers: { tool_output: { text: "1\n2\n999\n1000\n" } } });
  const { id } = chat.host.items[1]!;
  await chat.click("seq 1000");
  assert.match(chat.text, /\$ seq 1000 … earlier output Show all 999 1000/);
  await chat.click("Show all");
  assert.deepEqual(chat.host.requests("tool_output"), [{ item: id }]);
  assert.match(chat.text, /\$ seq 1000 1 2 999 1000/);
  await chat.click("Copy output");
  assert.equal(app.clipboard, "1\n2\n999\n1000");
});

test("tools: an open card says how long a written file is, and what any other tool was asked", async () => {
  const chat = await openChat({ items: [user("go"), tool("a.txt", { name: "write", detail: { type: "write", path: "/work/a.txt", bytes: 2_048 } }), answer("Next."),
    tool("look up", { name: "look_up", args: '{"word": "pi"}', output: "3.14", detail: { type: "generic", tool: "look_up" } })] });
  await chat.click("Write a.txt");
  assert.match(chat.text, /Write a\.txt 2\.0k bytes Next\./);
  await chat.click("look up");
  assert.match(chat.text, /look up \{"word": "pi"\} 3\.14/);
});

test("tools: a click on a file's name opens the file, not the card", async () => {
  const chat = await openChat({ items: [user("go"), tool("a.ts", { name: "read", detail: { type: "read", path: "/work/src/a.ts", offset: 12 }, output: "x" })] });
  await chat.click("Open src/a.ts");
  assert.equal(chat.view.lastOpen.path, "/work/src/a.ts");
  assert.equal(chat.view.lastOpen.line, 12);
  assert.doesNotMatch(chat.text, /Copy output/);
});

test("working: the last line says what Pi does where no row of its work does", async () => {
  const chat = await openChat({ items: [user("go")], state: { phase: "working" } });
  assert.match(chat.text, /go Working/);
  await chat.host.patch({ upsert: [answer("It ", { streaming: true, stopReason: undefined })] });
  assert.match(chat.text, /It Writing/);
  await chat.host.patch({ state: { phase: "compacting" } });
  assert.match(chat.text, /Compacting…/);
  await chat.host.patch({ state: { phase: "idle" }, upsert: [{ ...chat.host.items[1]!, streaming: false, stopReason: "stop" } as never] });
  assert.doesNotMatch(chat.text, /Working|Writing|Compacting/);
});

/** The ids of the timeline's rows after the first message. */
const rowIds = (chat: Chat): string[] => {
  void chat.screen;
  return chat.view.rows.slice(1).map((r: { id: string }) => r.id);
};
/** The item with some of its fields changed, as a patch of the host has it. */
const changed = (chat: Chat, i: number, more: object) => ({ ...chat.host.items[i]!, ...more }) as never;

test("working: one row names each step in turn, then says what they did", async () => {
  const chat = await openChat({ items: [user("go"), thinking("hm", { streaming: true, durationMs: undefined })], state: { phase: "working" } });
  const row = `g-${chat.host.items[1]!.id}`;
  const shows = (text: RegExp) => {
    assert.match(chat.text, text);
    assert.deepEqual(rowIds(chat), [row], "the row keeps its id, and no other row comes");
  };
  await pass(8_000);
  shows(/go Thinking… 8s Message/);
  await chat.host.patch({ upsert: [changed(chat, 1, { streaming: false, durationMs: 8_000 })] });
  shows(/go Working Message/);
  await chat.host.patch({ upsert: [tool("npm test", { title: "$ npm test", status: "running" })] });
  await pass(2_000);
  shows(/go Running npm test · 2s Message/);
  await chat.host.patch({ upsert: [changed(chat, 2, { status: "done" })] });
  shows(/go Working Message/);
  await chat.host.patch({ upsert: [answer("", { stopReason: "toolUse" }), thinking("so", { streaming: true, durationMs: undefined })] });
  await pass(1_000);
  shows(/go Thinking… 1s Message/);
  await chat.host.patch({ upsert: [changed(chat, 4, { streaming: false }), tool("rows.js", { name: "read", status: "running", detail: { type: "read", path: "/work/src/rows.js" } })] });
  shows(/go Reading rows\.js Message/);
  await chat.host.patch({ upsert: [changed(chat, 5, { status: "done" }), answer("Done", { streaming: true, stopReason: undefined })] });
  assert.match(chat.text, /go Ran 1 command · read 1 file .*Done Writing/);
  await chat.host.patch({ state: { phase: "idle" }, upsert: [changed(chat, 6, { streaming: false, stopReason: "stop" })] });
  assert.match(chat.text, /go Ran 1 command · read 1 file .*Done/);
  assert.equal(rowIds(chat)[0], row);
});

test("working: the row says what each kind of tool does, with the names of the summary", async () => {
  const says = async (more: Parameters<typeof tool>[1]) => {
    const chat = await openChat({ items: [user("go"), tool("", { status: "running", ...more })], state: { phase: "working" } });
    return /go (.*?) Message/.exec(chat.text)?.[1];
  };
  assert.equal(await says({ title: "$ make …", detail: { type: "bash", command: "make\nmake install" } }), "Running make …");
  assert.equal(await says({ title: "$ ", status: "pending", detail: { type: "bash", command: "" } }), "Running a command");
  assert.equal(await says({ detail: { type: "edit", path: "/work/a.ts", diff: null } }), "Editing a.ts");
  assert.equal(await says({ detail: { type: "write", path: "/work/b.ts" } }), "Writing b.ts");
  assert.equal(await says({ status: "pending", detail: { type: "write", path: "" } }), "Writing a file");
  assert.equal(await says({ detail: { type: "search", tool: "grep", query: "TODO", path: "src" } }), "Searching for TODO");
  assert.equal(await says({ detail: { type: "search", tool: "ls", path: "/work/src" } }), "Searching src");
  assert.equal(await says({ detail: { type: "search", tool: "ls" } }), "Searching");
  assert.equal(await says({ detail: { type: "generic", tool: "web_fetch" } }), "Using web_fetch");
  assert.equal(await says({ detail: { type: "generic", server: "github", tool: "search" } }), "Using github search");
});

test("working: of several tools at once, the row names the one that started last", async () => {
  const chat = await openChat({ items: [user("go"), tool("slow", { status: "running", startedAt: NOW }), tool("late", { status: "pending" })], state: { phase: "working" } });
  await pass(2_400); // the chat opened 600 ms ago
  assert.match(chat.text, /go Running slow · 3s Message/, "one that waits for its turn hasn't started");
  await chat.host.patch({ upsert: [changed(chat, 2, { status: "running", startedAt: Date.now() })] });
  await pass(1_000);
  assert.match(chat.text, /go Running late · 1s Message/, "its time counts from its start, not from when Pi wrote the call");
  await chat.host.patch({ upsert: [changed(chat, 2, { status: "done" })] });
  assert.match(chat.text, /go Running slow · 4s Message/);
});

test("working: a single call has the row until the work is done, then its card", async () => {
  const chat = await openChat({ items: [user("go"), tool("make", { status: "running" })], state: { phase: "working" } });
  const { id } = chat.host.items[1]!;
  assert.deepEqual(rowIds(chat), [`g-${id}`]);
  await chat.host.patch({ upsert: [changed(chat, 1, { status: "done" })] });
  assert.deepEqual(rowIds(chat), [`g-${id}`], "Pi may go on with another step");
  await chat.host.patch({ upsert: [answer("Done.")] });
  assert.equal(rowIds(chat)[0], id);
  await chat.click("make");
  assert.match(chat.text, /\$ make/);
});

test("working: a command that runs for 3 seconds shows its last lines until it ends", async () => {
  const chat = await openChat({ items: [user("go"), tool("make", { status: "running", output: "1\n2\n3\n4\n5\n" })], state: { phase: "working" } });
  await pass(1_000);
  assert.match(chat.text, /Running make · 1s Message/);
  await pass(2_000);
  assert.match(chat.text, /Running make · 3s 2 3 4 5 Message/);
  await chat.host.patch({ upsert: [changed(chat, 1, { status: "done" })] });
  assert.match(chat.text, /go Working Message/);
  await chat.host.patch({ upsert: [tool("a.txt", { name: "read", status: "running", output: "text\n", detail: { type: "read", path: "/work/a.txt" } })] });
  await pass(4_000);
  assert.match(chat.text, /Reading a\.txt · 4s Message/, "only a command shows its output");
});

test("working: a click opens the row, and it stays open for the steps that follow and the summary", async () => {
  const chat = await openChat({ items: [user("go"), tool("ls"), tool("make", { status: "running", output: "cc\n" })], state: { phase: "working" } });
  await pass(4_000);
  await chat.click("Running make · 4s");
  await pass(300);
  assert.match(chat.text, /Running make · \d+s ls .*make cc Message/, "the cards show the output, so the row doesn't");
  await chat.host.patch({ upsert: [changed(chat, 2, { status: "done" }), tool("cat a.txt", { status: "running" })] });
  assert.match(chat.text, /Running cat a\.txt ls .*make cat a\.txt Message/);
  await chat.host.patch({ state: { phase: "idle" }, upsert: [changed(chat, 3, { status: "done" })] });
  assert.match(chat.text, /Ran 3 commands .*ls .*make .*cat a\.txt/);
});

test("working: a step that fails opens the row only once the work is done", async () => {
  const chat = await openChat({ items: [user("go"), tool("make", { status: "error" }), tool("ls", { status: "running" })], state: { phase: "working" } });
  assert.match(chat.text, /go Running ls Message/);
  await chat.host.patch({ state: { phase: "idle" }, upsert: [changed(chat, 2, { status: "done" })] });
  assert.match(chat.text, /Ran 2 commands make ls/);
});

test("working: whatever the steps and their order, exactly one place says what Pi does, and a live row keeps its id", async () => {
  const kinds = new Set<string>();
  for (let seed = 1; seed <= 40; seed++) {
    const roll = dice(seed);
    const items: any[] = [user("go")];
    let live: string | null = null;
    for (let step = 0; step < 40; step++) {
      const open = items.filter((it) => it.status === "running" || it.status === "pending" || it.streaming);
      const it = open[roll(open.length || 1)];
      if (it && roll(2)) Object.assign(it, it.kind === "tool" ? { status: it.status === "pending" ? "running" : roll(4) ? "done" : "error" } : { streaming: false, text: it.text || (roll(2) ? "So." : "") });
      else if (!open.some((x) => x.streaming)) {
        items.push([() => tool("ls", { status: "pending" }), () => tool("ls", { status: "running" }), () => thinking("hm", { streaming: true }),
          () => answer("", { streaming: true, stopReason: undefined }), () => answer("It is", { streaming: true, stopReason: undefined })][roll(5)]!());
      }
      const rows = buildRows(items, { phase: "working", dialog: null });
      const says = rows.filter((r) => r.live || r.kind === "activity");
      const atWork = items.filter((x) => x.status === "running" || x.status === "pending" || (x.kind === "thinking" && x.streaming));
      for (const x of atWork) assert.ok(rows.some((r) => r.live && r.items.includes(x)), `seed ${seed}, step ${step}: a step at work has no live row`);
      // An answer can come while a call still runs: then the call's row and that of the steps after the answer are both live.
      assert.ok(says.length === 1 || (says.length > 1 && says.every((r) => r.live)), `seed ${seed}, step ${step}: ${says.length} places say it`);
      if (live && rows.some((r) => r.kind === "group" && r.items.includes(items.find((x) => `g-${x.id}` === live)) && r.items.length > 1)) {
        assert.ok(rows.some((r) => r.id === live), `seed ${seed}, step ${step}: the row ${live} changed its id`);
      }
      live = rows.find((r) => r.live)?.id ?? live;
      kinds.add(says.length > 1 ? "several" : says[0].kind);
      const done = buildRows(items.map((x) => (x.kind === "tool" ? { ...x, status: "done" } : { ...x, streaming: false })), { phase: "idle", dialog: null });
      assert.ok(!done.some((r) => r.live || r.kind === "activity"), `seed ${seed}, step ${step}: the run ended`);
    }
  }
  assert.deepEqual([...kinds].sort(), ["activity", "group", "several"]);
});

test("working: a question for the person comes below the row of the tool that waits for it", async () => {
  const chat = await openChat({ items: [user("go"), tool("rm a.txt", { status: "running" })],
    state: { phase: "working", dialog: { id: "d1", method: "confirm", title: "Remove it?" } as never } });
  assert.match(chat.text, /go Running rm a\.txt Waiting for you/);
});

test("streaming: an answer grows as the host sends what is new in it", async () => {
  const chat = await openChat({ items: [user("go")], state: { phase: "working" } });
  const part = answer("", { streaming: true, stopReason: undefined, blocks: [] });
  for (const text of ["The answer", "The answer is", "The answer is\n\n42."]) await chat.host.patch({ upsert: [{ ...part, text, blocks: [{ type: "markdown", text }] }] });
  assert.match(chat.text, /The answer is 42\./);
  assert.equal(chat.host.connections, 1, "each part followed the one before");
  await chat.host.patch({ state: { phase: "idle" }, upsert: [{ ...part, text: "The answer is\n\n42.", streaming: false, stopReason: "stop", blocks: [{ type: "markdown", text: "The answer is\n\n42." }] }] });
  await chat.command("/copy");
  assert.equal(app.clipboard, "The answer is\n\n42.");
});

test("tool calls: only a running or a failed one has a status icon, and a failed one is red", async () => {
  const chat = await openChat({ items: [user("go"), tool("ls"), answer("One."), tool("make", { status: "error" }), answer("Two."), tool("sleep 9", { status: "running" })], state: { phase: "working" } });
  await chat.click("Running sleep 9");
  const line = (i: number) => chat.screen.all((el) => el.props.id === `tool-${chat.host.items[i]!.id}`)[0]!.el;
  const inside = (i: number) => chat.screen.all(() => true).filter(({ around }) => around.includes(line(i))).map(({ el }) => el);
  const reds = (i: number) => inside(i).filter((el) => el.props.text_color === app.theme.ansi1).length;
  assert.deepEqual([1, 3, 5].map((i) => line(i).kids.length), [2, 3, 3], "the kind's icon and the command, then the status");
  assert.deepEqual([1, 3, 5].map(reds), [0, 3, 0], "both icons and the command");
});

test("a group of finished calls shows no checkmark", async () => {
  const chat = await openChat({ items: [user("go"), tool("ls"), tool("pwd"), answer("One."), tool("make", { status: "error" }), tool("ls")] });
  const heads = chat.screen.all((el) => String(el.props.id).startsWith("grp-g-")).map(({ el }) => el.kids.length);
  assert.deepEqual(heads, [2, 3], "the chevron and the summary, then the status");
});

test("thinking: it counts its seconds while it lasts, and opens on a click", async () => {
  const chat = await openChat({ items: [user("go"), thinking("Let me see.", { streaming: true, durationMs: undefined })], state: { phase: "working" } });
  await pass(3_000);
  assert.match(chat.text, /Thinking… 3s/);
  await chat.host.patch({ upsert: [{ ...chat.host.items[1]!, streaming: false, durationMs: 6_700 } as never, answer("Yes.")] });
  assert.doesNotMatch(chat.text, /Let me see/);
  await chat.click("Thought for 6s");
  assert.match(chat.text, /Let me see\./);
});

const ANSWERED = { model: "anthropic/claude-haiku", durationMs: 65_000, usage: { input: 10, output: 1_234, cacheRead: 0, cacheWrite: 0, cost: 0.031 } };

test("after a run: the model, the time, the tokens and the cost of all its answers", async () => {
  const items = [user("go"), answer("First.", ANSWERED), tool("ls"), answer("Done.", ANSWERED), user("and"), answer("That too.", { model: ANSWERED.model })];
  const chat = await openChat({ items });
  assert.match(chat.text, /First\. ls Done\. and That too\. Message Pi/, "it shows only while the pointer is over the answer");
  chat.screen.hover(`#msg-${items[3]!.id}`, true);
  assert.match(chat.text, /Done\. Claude Haiku · 2m10s · 2\.5k tok · \$0\.06 .*and That too\. Message Pi/);
  chat.screen.hover(`#msg-${items[5]!.id}`, true);
  assert.match(chat.text, /Done\. and That too\. Claude Haiku /);
});

test("after a run that ends with tool calls, its line follows them", async () => {
  const chat = await openChat({ items: [user("go"), answer("Let me look.", ANSWERED), tool("ls"), tool("cat a.txt")] });
  assert.match(chat.text, /Let me look\. Ran 2 commands Message Pi/);
  const { items } = chat.host;
  for (const row of [`#msg-${items[1]!.id}`, `#msg-g-${items[2]!.id}`, `#msg-f-${items[1]!.id}`]) {
    chat.screen.hover(row, true);
    assert.match(chat.text, /Let me look\. .*Ran 2 commands Claude Haiku · 1m5s · 1\.2k tok · \$0\.03 Message Pi/, row);
    chat.screen.hover(row, false);
    assert.match(chat.text, /Ran 2 commands Message Pi/, row);
  }
});

test("after a run: the cost is hidden if the person's settings say so", async () => {
  app.files.set(`${app.appHome}/data/pi-chat/settings.json`, '{"cost": false}');
  const chat = await openChat({ items: [user("go"), answer("Done.", ANSWERED)] });
  chat.screen.hover(`#msg-${chat.host.items[1]!.id}`, true);
  assert.match(chat.text, /Claude Haiku · 1m5s · 1\.2k tok/);
  assert.doesNotMatch(chat.text, /\$/);
});

test("an answer that ended early says so", async () => {
  const chat = await openChat({ items: [user("a"), answer("One", { stopReason: "aborted" }), user("b"), answer("Two", { stopReason: "length" }),
    user("c"), answer("", { stopReason: "error", error: "Overloaded" })] });
  assert.match(chat.text, /One Stopped .*Two Stopped at the length limit .*c Overloaded/);
});

test("messages: the pointer over one shows when it was, Copy, and Edit and resend", async () => {
  const chat = await openChat({ items: [user("the last commit", { skills: [{ name: "review", command: "skill:review" }], ts: NOW - 120_000 }), answer("Done.")] });
  const { id } = chat.host.items[0]!;
  assert.doesNotMatch(chat.text, /2m/);
  chat.screen.hover(`#msg-${id}`, true);
  assert.match(chat.text, /2m .*review the last commit/);
  await chat.click("Edit and resend");
  assert.equal(chat.typed, "/skill:review the last commit");
  await chat.click("Copy");
  assert.equal(app.clipboard, "/skill:review the last commit");
  chat.screen.hover(`#msg-${id}`, false);
  assert.equal(chat.screen.has("Edit and resend"), false);
});

test("messages: one from another agent names it, folds when long, and can't be resent", async () => {
  const text = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join("\n");
  const chat = await openChat({ items: [user(text, { source: "external", from: "t7 review" })] });
  assert.match(chat.text, /from t7 review 30 lines line 1 .*line 10 … Show all/);
  await chat.click("Show all");
  assert.match(chat.text, /line 30/);
  chat.screen.hover(`#msg-${chat.host.items[0]!.id}`, true);
  assert.equal(chat.screen.has("Edit and resend"), false);
  assert.equal(chat.screen.has("Copy"), true);
});

test("links: web pages open in the browser, files in the editor, and anything else is refused aloud", async () => {
  app.files.set("/work/notes.md", "hello");
  const chat = await openChat({ items: [user("go"), answer("See the [notes](notes.md)")], answers: { find_file: { files: [] } } });
  const follow = async (url: string) => {
    chat.screen.followLink(url);
    await pass(50);
  };
  await follow("https://example.com/a");
  assert.deepEqual(app.opened, ["https://example.com/a"]);
  await follow("notes.md:3");
  assert.deepEqual([chat.view.lastOpen.path, chat.view.lastOpen.line], ["/work/notes.md", 3]);
  await follow("missing.md");
  assert.match(chat.text, /Not opening missing\.md: no such file/);
  await follow("mailto:me@example.com");
  assert.match(chat.text, /Not opening mailto:me@example\.com: only web pages and local files open/);
});

test("notices: an extension's warning shows once, however often it comes, and its small talk not at all", async () => {
  const chat = await openChat({ items: [user("go"), notice("No API key"), notice("No API key"), notice("Loaded 3 rules", { level: "info" }), answer("ok")] });
  assert.equal(chat.text.match(/No API key/g)?.length, 1);
  assert.doesNotMatch(chat.text, /Loaded 3 rules/);
});

test("toasts: what the host wants to tell becomes a notification of the app", async () => {
  const chat = await openChat();
  chat.host.send({ t: "toast", level: "warning", text: "The session is large" });
  await pass(50);
  assert.deepEqual(app.notices, [{ title: "Pi", body: "The session is large", level: "warning" }]);
});

test("a new chat names its folder, and shows what went wrong at the start under the composer", async () => {
  const chat = await openChat({ items: [notice("The proxy extension failed to load")] });
  assert.match(chat.text, /Pi \/work Message Pi… .*The proxy extension failed to load/);
});
