// The slash menu: built-ins named after the agent, offered only when it
// supports them, terminal utilities with the adapter's argv, the agent's
// TUI-only commands, and what the chat types into a terminal it opens so the
// person lands on that screen.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startHost, idle, FAKE_PI } from "./harness.ts";

// The protocol's contract is the name and handler table (protocol.md "Built-in slash commands"), in menu order.
const builtins = (state: any) => state.commands.filter((c: any) => c.source === "builtin")
  .map((c: any) => [c.name, c.handler, ...(c.argv ? [c.argv] : []), ...(c.input ? [{ input: c.input }] : [])]);

test("menu: Pi's built-ins, named for it, with its terminal utilities", async () => {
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
  } finally {
    await pi.stop();
  }
});
