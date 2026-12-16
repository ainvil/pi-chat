// Tool cards: the title that a tool call gets, and what its card opens to.
import { test } from "node:test";
import assert from "node:assert/strict";
import { presentTool } from "../../host/tools.ts";
import { PI_TOOLS } from "../../host/providers/pi/tools.ts";

const card = (name: string, args: unknown) => presentTool(PI_TOOLS, name, args, "/w");

test("tool cards: a path in the chat's folder is shown relative to it, any other in full", () => {
  assert.equal(card("read", { path: "/w/src/a.ts", offset: 5, limit: 10 }).title, "Read src/a.ts:5-14");
  assert.equal(card("write", { path: "/w/src/a.ts", content: "x" }).title, "Write src/a.ts");
  assert.equal(card("grep", { pattern: "todo", path: "/w/src" }).title, "Grep todo in src");
  assert.equal(card("ls", { path: "/w" }).title, "List .");
  assert.equal(card("read", { path: "/etc/hosts" }).title, "Read /etc/hosts");
});

test("tool cards: an edit shows its change before Pi's patch arrives", () => {
  const change = "--- a.ts\n+++ a.ts\n@@ -? +? @@\n-one\n+two\n";
  const calls: [string, object][] = [
    ["edit", { path: "/w/a.ts", edits: [{ oldText: "one", newText: "two" }] }],
    ["edit", { path: "/w/a.ts", oldText: "one", newText: "two" }], // how older sessions have it
    ["str_replace", { file_path: "/w/a.ts", old_string: "one", new_string: "two" }], // an extension's
  ];
  for (const [name, args] of calls) assert.deepEqual(card(name, args), { title: "Edit a.ts", detail: { type: "edit", path: "/w/a.ts", diff: change } });
});

test("tool cards: a command of several lines, an extension's tool and an MCP call have titles that fit a line", () => {
  assert.equal(card("bash", { command: "npm ci\nnpm test" }).title, "$ npm ci …");
  assert.deepEqual(card("web_search", { max: 3, query: "herdr mods" }), { title: "web_search herdr mods", detail: { type: "generic", tool: "web_search" } });
  assert.deepEqual(card("mcp", { server: "github", tool: "search_issues", args: "{}" }), { title: "mcp github · search_issues", detail: { type: "generic", server: "github", tool: "search_issues" } });
  assert.deepEqual(card("todo", {}), { title: "todo", detail: { type: "generic", tool: "todo" } });
});
