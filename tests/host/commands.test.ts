// The slash menu: built-ins named after the agent, offered only when it
// supports them, terminal utilities with the adapter's argv, the agent's
// TUI-only commands, and what the chat types into a terminal it opens so the
// person lands on that screen.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startHost, idle, FAKE_PI } from "./harness.ts";
import * as commands from "../../host/commands.ts";

// The protocol's contract is the name and handler table (protocol.md "Built-in slash commands"), in menu order.
const builtins = (state: any) => state.commands.filter((c: any) => c.source === "builtin")
  .map((c: any) => [c.name, c.handler, ...(c.argv ? [c.argv] : []), ...(c.input ? [{ input: c.input }] : [])]);

test("menu: Pi's built-ins, with descriptions that name Pi, and its terminal utilities", async () => {
  const pi = await startHost({ name: "menu-pi", speed: 4 });
  try {
    await pi.client.waitFor(idle, 10_000);
    const utility = [FAKE_PI, "--no-session"];
    assert.deepEqual(builtins(pi.client.state), [
      ["model", "client"], ["thinking", "client"], ["compact", "host"], ["new", "host"], ["clear", "host"], ["name", "host"],
      ["resume", "client"], ["reload", "host"], ["copy", "client"], ["transcript", "client"], ["tui", "client"],
      ["login", "client", utility, { input: "/login" }], ["settings", "client", utility, { input: "/settings" }],
      ["scoped-models", "client", utility, { input: "/scoped-models" }],
      ["fork", "client"],
      ...["tree", "export", "import", "share", "clone", "session", "changelog", "hotkeys", "trust", "logout", "bug"].map((n) => [n, "client", { input: `/${n}` }]),
    ]);
    const desc = (name: string) => pi.client.state.commands.find((c: any) => c.source === "builtin" && c.name === name).description;
    assert.match(desc("reload"), /^Restart Pi on this session/);
    assert.match(desc("tui"), /in Pi's terminal UI$/);
    assert.deepEqual(await pi.client.req("utility", { name: "scoped-models" }), { argv: utility });
    await assert.rejects(pi.client.req("utility", { name: "nope" }), /Pi has no \/nope/);
  } finally {
    await pi.stop();
  }
});

test("menu: a built-in that the agent doesn't support isn't offered", () => {
  const menu = (on: boolean) => commands.builtins({
    name: "Agent", utility: () => null, tuiCommands: [{ name: "tree", description: "" }],
    capabilities: { steer: on, followUp: on, thinkingLevels: on ? ["low"] : [], extensionUi: on, compact: on, compactInstructions: on, rename: on, fork: on, images: on, cost: on, tui: on },
  }).map((c) => c.name);
  const always = ["model", "new", "clear", "resume", "reload", "copy", "transcript"];
  assert.deepEqual(menu(false), always);
  assert.deepEqual(menu(true).filter((n) => !always.includes(n)), ["thinking", "compact", "name", "tui", "fork", "tree"], "each needs its capability");
});

test("menu: an extension's command or a prompt with a built-in's name isn't listed", () => {
  const own: commands.Command[] = [{ name: "copy", description: "Copy the last answer", source: "builtin", handler: "client" }];
  const got = commands.mergeCommands(own, [
    { name: "copy", source: "extension" }, { name: "new", source: "prompt" }, // one that the menu offers, one that it doesn't
    { name: "review", description: "Review a change", source: "prompt" },
  ]);
  assert.deepEqual(got.map((c) => [c.name, c.source]), [["copy", "builtin"], ["review", "prompt"]]);
});
