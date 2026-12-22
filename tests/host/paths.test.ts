// The inline code of an answer that names a file is a link (herdr-app/mods/chat/paths.js); all else stays as the agent wrote it.
import test from "node:test";
import assert from "node:assert/strict";
import { isPath, linkPaths } from "../../herdr-app/mods/chat/paths.js";
import { linkTarget } from "../../herdr-app/mods/chat/links.js";

const same = (...texts: string[]) => texts.forEach((text) => assert.equal(linkPaths(text), text));

test("which inline code is a path", () => {
  for (const path of ["host/sessions.ts", "rows.js", "README.md", "./a.ts", "../lib/b.py", "~/notes/x.md", "/etc/app.toml", ".github/workflows/ci.yml",
    ".eslintrc.js", "app/(auth)/[id]/page.tsx", "docs/übersicht.md", "R/board.R", "@scope/pkg/index.mjs",
    "host/sessions.ts:107", "host/sessions.ts:107-129", "rows.js:12:3", "rows.js#L12", "rows.js#L12-L20"]) assert.equal(isPath(path), true, path);
  for (const code of ["/resume", "process.env", "console.log", "npm test", "cat a.ts", "a.ts b.ts", "1.2.3", "v0.4.0", "https://example.com/a.js", "file:///tmp/a.md",
    "//server/a.ts", "*.ts", "src/**/a.ts", "{a,b}.ts", ".ts", "ts", "src/", "host/files", "foo.sh()", "a.ts:", "a.ts:x", "x = a.ts", "", "a/.ts"]) assert.equal(isPath(code), false, code);
});

test("a path becomes a link around the same code, and its address leads to the file and the line", () => {
  assert.equal(linkPaths("See `host/a.ts:107-129` and ``b.js``, not `/resume`."), "See [`host/a.ts:107-129`](<host/a.ts:107-129>) and [``b.js``](<b.js>), not `/resume`.");
  const address = (md: string) => linkTarget(/\(<(.*)>\)/.exec(linkPaths(md))![1]);
  assert.deepEqual(address("`rows.js:107-129`"), { kind: "file", path: "rows.js", line: 107 });
  assert.deepEqual(address("`app/(auth)/[id]/page.tsx#L4`"), { kind: "file", path: "app/(auth)/[id]/page.tsx", line: 4 });
});

test("paths in lists, tables, headings and quotes are links", () => {
  for (const text of ["- `a.ts`\n- `b.ts`", "| f | g |\n|---|---|\n| `a.ts` | `b.ts` |", "# `a.ts`\n`b.ts`", "> `a.ts`\n> `b.ts`", "1. x\n\n    `a.ts`\n\n   `b.ts`", "- [ ] `a.ts` [x] `b.ts`"]) {
    assert.equal(linkPaths(text), text.replaceAll("`a.ts`", "[`a.ts`](<a.ts>)").replaceAll("`b.ts`", "[`b.ts`](<b.ts>)"));
  }
});

test("code blocks and links stay as they are", () => {
  same("```\n`a.ts`\n```", "~~~md\n`a.ts`\n```\n`a.ts`\n~~~", "- x\n  ```\n  `a.ts`\n  ```", "> ```\n> `a.ts`\n> ```", "````\n```\n`a.ts`\n````",
    "```ts\n`a.ts`", "text\n\n    `a.ts`\n\n    `b.ts`", "- x\n\n      `a.ts`",
    "[`a.ts`](https://example.com)", "[see `a.ts` here](b.md)", "[`a.ts`][1]\n\n[1]: b.md", "[`a.ts`]\n\n[`a.ts`]: b.md", "[x](<`a.ts`>)", "![`a.ts`](a.svg)");
});

test("ticks that open no inline code don't hide a path after them", () => {
  assert.equal(linkPaths("an odd ` tick\n\n`a.ts`"), "an odd ` tick\n\n[`a.ts`](<a.ts>)");
  assert.equal(linkPaths("- odd `\n- `a.ts`"), "- odd `\n- [`a.ts`](<a.ts>)");
  assert.equal(linkPaths("\\`x `a.ts`"), "\\`x [`a.ts`](<a.ts>)");
  same("`` `a.ts` ``", "\\`a.ts`");
});

test("in any mix of these, only the paths outside code blocks and links change", () => {
  const code = "[`a.ts`](<a.ts>)";
  // Each piece with what it becomes. A piece is a block of its own, so its neighbours change nothing in it.
  const pieces: [string, string][] = [["`a.ts`", code], ["- `a.ts`\n- `x`", `- ${code}\n- \`x\``], ["```\n`a.ts`\n```", "```\n`a.ts`\n```"], ["odd ` tick", "odd ` tick"],
    ["# H `a.ts`", `# H ${code}`], ["[`a.ts`](b.md) `a.ts`", `[\`a.ts\`](b.md) ${code}`], ["~~~\n```\n~~~", "~~~\n```\n~~~"], ["open [ `a.ts`", `open [ ${code}`],
    ["| `a.ts` | ` |", `| ${code} | \` |`], ["> `a.ts`", `> ${code}`], ["plain", "plain"]];
  let x = 7;
  const roll = (n: number) => (x = (x * 48_271) % 2_147_483_647) % n;
  for (let run = 0; run < 500; run++) {
    const mix = Array.from({ length: 1 + roll(8) }, () => pieces[roll(pieces.length)]!);
    assert.equal(linkPaths(mix.map(([from]) => from).join("\n\n")), mix.map(([, to]) => to).join("\n\n"));
  }
});
