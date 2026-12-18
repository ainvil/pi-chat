// Text that the host hands back goes to one chat view only: the one that it came from (host/editortext.ts, protocol.md "v3.13").
import { test } from "node:test";
import assert from "node:assert/strict";
import { Attachments } from "../../host/attachments.ts";
import { Chat } from "../../host/chat.ts";
import { EditorTexts } from "../../host/editortext.ts";
import { PiAdapter } from "../../host/providers/pi/adapter.ts";
import type { ChatClient } from "../../host/client.ts";
import { startHost, idle, sleep, tempDir, FAKE_PI } from "./harness.ts";
import type { Host } from "./harness.ts";

const SCENARIO = {
  prompts: [
    { match: "^crash", once: false, steps: [{ assistant: { text: "About to crash." } }, { wait: 1500 }, { crash: 1 }] },
    { match: "^long", once: false, steps: [{ tool: { name: "bash", until: "abort", every: 100, tick: "unit {n}\n" } }] },
  ],
  extensionCommands: { prefill: [{ ui: { method: "set_editor_text", text: "prefilled {args}" } }] },
};

const working = (x: ChatClient) => x.state.phase === "working";
const exited = (x: ChatClient) => x.state.phase === "exited";

/** A host with two clients, each a chat view of its own. */
async function twoMacs(name: string, run: (h: Host, a: ChatClient, b: ChatClient) => Promise<void>): Promise<void> {
  const h = await startHost({ name, scenario: SCENARIO, speed: 1 });
  try {
    const a = await h.connect("test", { view: "mac-a" });
    const b = await h.connect("test", { view: "mac-b" });
    await a.waitFor(idle, 10_000);
    await run(h, a, b);
    assert.deepEqual([...a.seqErrors, ...b.seqErrors], []);
  } finally {
    await h.stop();
  }
}

/** No record that this client got had text for its composer. */
function gotNoText(c: ChatClient): void {
  assert.deepEqual(c.records.map((r) => r.state?.editorText).filter(Boolean), []);
}

test("a failed run: each queued message goes back only to the client that sent it", async () => {
  await twoMacs("returned-failed", async (h, a, b) => {
    await b.req("send", { text: "crash soon" });
    await a.waitFor(working);
    await a.req("send", { text: "steer from a" });
    await a.req("send", { text: "follow-up from a", mode: "followUp" });
    await b.waitFor((x) => x.state.queue.followUp.length === 1 && x.state.queue.steering.length === 1);
    await b.waitFor(exited);
    await a.waitFor((x) => x.state.editorText === "steer from a\n\nfollow-up from a");
    // A client that connects now doesn't get it in its snapshot either.
    const late = await h.connect("test", { view: "mac-c" });
    await sleep(200);
    gotNoText(b);
    gotNoText(late);
    // Only the client that has the text can confirm it.
    await b.req("ack_editor_text");
    assert.equal(a.state.editorText, "steer from a\n\nfollow-up from a");
    await a.req("ack_editor_text");
    assert.equal(a.state.editorText, null);
  });
});

test("a failed run: two clients' messages go back to one each", async () => {
  await twoMacs("returned-both", async (_h, a, b) => {
    await a.req("send", { text: "crash soon" });
    await b.waitFor(working);
    await a.req("send", { text: "from a", mode: "followUp" });
    await b.req("send", { text: "from b", mode: "followUp" });
    await a.waitFor((x) => x.state.editorText);
    await b.waitFor((x) => x.state.editorText);
    assert.deepEqual([a.state.editorText, b.state.editorText], ["from a", "from b"]);
  });
});

test("the sender reconnects while its message waits: it still gets the text back", async () => {
  await twoMacs("returned-reconnect", async (h, a, b) => {
    await a.req("send", { text: "crash soon" });
    await b.waitFor(working);
    await a.req("send", { text: "from a", mode: "followUp" });
    a.close();
    await b.req("models"); // the last request is b's
    const again = await h.connect("test", { view: "mac-a" });
    await again.waitFor((x) => x.state.editorText === "from a");
    await sleep(200);
    gotNoText(b);
  });
});

test("the sender is gone: the client that sent the last request gets the text", async () => {
  await twoMacs("returned-gone", async (h, a, b) => {
    const c = await h.connect("test", { view: "mac-c" });
    await a.req("send", { text: "crash soon" });
    await b.waitFor(working);
    await a.req("send", { text: "from a", mode: "followUp" });
    await b.req("models");
    await c.req("set_theme", { colors: {}, dark: true }); // the view sends this by itself: it doesn't count
    a.close();
    await b.waitFor((x) => x.state.editorText === "from a");
    await sleep(200);
    gotNoText(c);
    // It leaves without confirming the text: the next one gets it.
    h.client.close(); // the client that startHost() opened
    b.close();
    await c.waitFor((x) => x.state.editorText === "from a");
  });
});

test("abort: a client gets its own queued messages back, and the others go to their senders", async () => {
  await twoMacs("returned-abort", async (_h, a, b) => {
    await a.req("send", { text: "long build" });
    await b.waitFor(working);
    await a.req("send", { text: "steer from a" });
    await a.req("send", { text: "from a", mode: "followUp" });
    await b.req("send", { text: "from b", mode: "followUp" });
    assert.deepEqual(await b.req("abort"), { restored: ["from b"] });
    await a.waitFor((x) => x.state.editorText === "steer from a\n\nfrom a");
    gotNoText(b);
  });
});

test("text from an extension goes to the client that sent the last request", async () => {
  await twoMacs("returned-extension", async (_h, a, b) => {
    await b.req("models");
    await a.req("send", { text: "/prefill draft" });
    await a.waitFor((x) => x.state.editorText === "prefilled draft");
    await sleep(200);
    gotNoText(b);
  });
});

test("a confirmation that arrives together with new text: the host sends the new text before it clears anything", async () => {
  const cwd = tempDir("pich-ack-");
  const chat = new Chat({
    chat: "c-a", cwd, session: null, log: () => {},
    adapter: new PiAdapter({ cwd, command: FAKE_PI, args: [] }), attachments: new Attachments(cwd),
  });
  const sent: (string | null)[] = [];
  chat.sinks.push({ patch: () => sent.push(chat.editorTextFor("mac-a")), snapshot() {}, toast() {}, bye() {} });
  chat.viewConnected("mac-a");
  chat["returnToComposer"]([{ text: "first", view: "mac-a" }]);
  chat.flush();
  // The confirmation of the first text comes in before the host has sent the second one.
  chat["returnToComposer"]([{ text: "second", view: "mac-a" }]);
  await chat.op("ack_editor_text", {}, "mac-a");
  chat.flush();
  assert.deepEqual(sent, ["first", "first\n\nsecond", null]);
});

/** Random whole numbers below n, the same ones in each run (as in tests/view/harness.ts, which loads the stand-in app). */
function dice(seed: number): (n: number) => number {
  let x = seed * 7919;
  return (n) => (x = (x * 48_271) % 2_147_483_647) % n;
}

test("random orders of connects, requests, returns and confirmations: each text is with one view, none is lost, and each view only gains text at the end", () => {
  for (let seed = 1; seed <= 500; seed++) {
    const pick = dice(seed);
    const views = ["a", "b", "c", "d"].slice(0, 1 + pick(4));
    const t = new EditorTexts();
    const links = new Map<string, number>(views.map((v) => [v, 0]));
    const open = new Set<string>(); // returned, and not confirmed
    let n = 0;
    const steps: string[] = [];
    for (let i = 0; i < 60; i++) {
      const v = views[pick(views.length)]!;
      const up = links.get(v)! > 0;
      const before = new Map(views.map((x) => [x, t.for(x)]));
      const op = ["connect", "disconnect", "ask", "return", "ack"][pick(5)]!;
      steps.push(`${op} ${v}`);
      if (op === "connect") {
        t.connected(v);
        links.set(v, links.get(v)! + 1);
      } else if (op === "disconnect" && up) {
        t.disconnected(v);
        links.set(v, links.get(v)! - 1);
      } else if (op === "ask" && up) t.asked(v);
      else if (op === "return") {
        const text = `t${++n}`;
        open.add(text);
        const from = pick(4) ? v : null;
        t.add([{ text, view: from }]);
        if (from && up) assert.ok(t.for(from)?.split("\n\n").includes(text), `seed ${seed}: ${from} is connected, and did not get its own text`);
      } else if (op === "ack" && up) {
        for (const x of t.for(v)?.split("\n\n") ?? []) open.delete(x);
        t.ack(v);
      }
      const why = `seed ${seed}: ${steps.join(", ")}`;
      const connected = views.filter((x) => links.get(x)! > 0);
      const shown = connected.flatMap((x) => t.for(x)?.split("\n\n") ?? []);
      assert.equal(new Set(shown).size, shown.length, `a text is with two views. ${why}`);
      if (connected.length) assert.deepEqual([...shown].sort(), [...open].sort(), `a text is lost. ${why}`);
      for (const x of connected) {
        const had = before.get(x);
        if (had && !(op === "ack" && x === v)) assert.ok(t.for(x) === had || t.for(x)?.startsWith(`${had}\n\n`), `${x}'s text changed. ${why}`);
      }
    }
  }
});
