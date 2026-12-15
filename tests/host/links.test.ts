// A link clicked in an answer (herdr-app/mods/chat/links.js): a web page, a local file (with its line), or refused.
import { test } from "node:test";
import assert from "node:assert/strict";
import { linkTarget } from "../../herdr-app/mods/chat/links.js";

const file = (path: string, line: number | null = null) => ({ kind: "file", path, line });

test("links: web pages stay web pages", () => {
  assert.deepEqual(linkTarget("https://example.com/a?b#c"), { kind: "web", url: "https://example.com/a?b#c" });
  assert.deepEqual(linkTarget("HTTP://example.com"), { kind: "web", url: "HTTP://example.com" });
});

test("links: file:// URLs become local paths, decoded, with a line anchor", () => {
  assert.deepEqual(linkTarget("file:///tmp/x/notes.md"), file("/tmp/x/notes.md"));
  assert.deepEqual(linkTarget("file://localhost/tmp/a%20b.md"), file("/tmp/a b.md"));
  assert.deepEqual(linkTarget("file:///home/me/src/a.ts#L12"), file("/home/me/src/a.ts", 12));
  assert.deepEqual(linkTarget("file:///home/me/src/a.ts#L12-L20"), file("/home/me/src/a.ts", 12));
  assert.deepEqual(linkTarget("file:///tmp/100%.md"), file("/tmp/100%.md"), "a bad escape is kept, not thrown");
});

test("links: bare paths, as Claude Code and Codex write them, open relative to the chat", () => {
  assert.deepEqual(linkTarget("/abs/path.ts#L5"), file("/abs/path.ts", 5));
  assert.deepEqual(linkTarget("src/rel.ts"), file("src/rel.ts"));
  assert.deepEqual(linkTarget("./src/rel.ts:42"), file("./src/rel.ts", 42));
  assert.deepEqual(linkTarget("src/rel.ts:42:7"), file("src/rel.ts", 42));
  assert.deepEqual(linkTarget("main.js:42"), file("main.js", 42), "a file name with a line is not a scheme");
  assert.deepEqual(linkTarget("README.md:10:3"), file("README.md", 10));
  assert.deepEqual(linkTarget("Makefile:12"), file("Makefile", 12));
});

test("links: a fragment that isn't a line is dropped, not kept in the path", () => {
  assert.deepEqual(linkTarget("docs/setup.md#install"), file("docs/setup.md"));
  assert.deepEqual(linkTarget("file:///tmp/a.md#intro"), file("/tmp/a.md"));
  assert.deepEqual(linkTarget("file:///tmp/a%23b.md#L3"), file("/tmp/a#b.md", 3), "an escaped # is part of the name");
});

test("links: paths on another server, other schemes and in-page anchors are refused", () => {
  for (const url of ["file://server/share/a.md", "file:////server/share/a.md", "//server/a.md",
    "mailto:a@b.c", "javascript:alert(1)", "vscode://file/x", "ftp://example.com/a", "#section", "", "file://"]) {
    assert.equal(linkTarget(url).kind, "refused", url);
  }
});
