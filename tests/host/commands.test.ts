// The slash menu: the built-ins, terminal utilities with the adapter's argv,
// Pi's TUI-only commands, and what the chat types into a terminal it opens so
// the person lands on that screen.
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

test("menu: /thinking is offered only when there are levels to choose from", () => {
  const menu = (thinkingLevels: string[]) => commands.builtins({ thinkingLevels, utility: [], tuiCommands: [] }).map((c) => c.name);
  assert.deepEqual(menu(["low"]).filter((n) => !menu([]).includes(n)), ["thinking"]);
});

test("menu: an extension's command or a prompt with a built-in's name isn't listed", () => {
  const own = ["copy", "new"].map((name): commands.Command => ({ name, description: "", source: "builtin", handler: "client" }));
  const got = commands.mergeCommands(own, [
    { name: "copy", source: "extension" }, { name: "new", source: "prompt" },
    { name: "review", description: "Review a change", source: "prompt" },
  ]);
  assert.deepEqual(got.map((c) => [c.name, c.source]), [["copy", "builtin"], ["new", "builtin"], ["review", "prompt"]]);
});
