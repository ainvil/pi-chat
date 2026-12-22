// The files that a path in an answer can mean (protocol.md `find_file`): in a git repo and outside one.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative } from "node:path";
import { FileIndex } from "../../host/files.ts";
import { idle, startHost, tempDir } from "./harness.ts";

const FILES = ["README.md", "host/rows.js", "app/rows.js", "app/deep/rows.js", "app/arrows.js", "app/one.ts", "docs/übersicht.md"];

function folder(git: boolean): { cwd: string; add: (path: string) => string } {
  const cwd = realpathSync(tempDir("pich-find-"));
  const add = (path: string) => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), "x\n");
    return join(cwd, path);
  };
  FILES.forEach(add);
  if (git) {
    execFileSync("git", ["init", "-q"], { cwd });
    writeFileSync(join(cwd, ".gitignore"), "ignored/\n");
  }
  return { cwd, add };
}

for (const git of [true, false]) {
  test(`find_file ${git ? "in a git repo" : "outside git"}: the file as written, else each file whose path ends in it`, async () => {
    const { cwd, add } = folder(git);
    const index = new FileIndex(cwd);
    const find = async (path: string, ...touched: string[]) => (await index.find(path, touched.map((p) => join(cwd, p)))).files.map((p) => relative(cwd, p));
    assert.deepEqual(await find("host/rows.js"), ["host/rows.js"]);
    assert.deepEqual(await find("one.ts"), ["app/one.ts"]);
    assert.deepEqual(await find("übersicht.md"), ["docs/übersicht.md"]);
    assert.deepEqual(await find("./deep/rows.js"), ["app/deep/rows.js"]);
    assert.deepEqual(await find("../deep/rows.js"), ["app/deep/rows.js"]);
    assert.deepEqual(await find("/deep/rows.js"), ["app/deep/rows.js"], "from the top of the repo");
    assert.deepEqual(await find("rows.js"), ["app/rows.js", "host/rows.js", "app/deep/rows.js"], "whole names only: not arrows.js");
    assert.deepEqual(await find("none.js"), []);
    assert.deepEqual(await find("app"), [], "a folder is no file");

    // What the agent read or changed decides, if it is one of them.
    assert.deepEqual(await find("rows.js", "app/one.ts", "host/rows.js", "host/rows.js"), ["host/rows.js"]);
    assert.deepEqual(await find("rows.js", "host/rows.js", "app/deep/rows.js"), ["host/rows.js", "app/deep/rows.js", "app/rows.js"]);
    add("ignored/build.js");
    assert.deepEqual(await find("build.js", "ignored/build.js"), ["ignored/build.js"], "also one that the list lacks");

    // The list is as old as the click, not as the last search.
    await index.search("one");
    add("app/new.ts");
    rmSync(join(cwd, "app/one.ts"));
    assert.deepEqual(await find("new.ts"), ["app/new.ts"]);
    assert.deepEqual(await find("one.ts", "app/one.ts"), []);
  });
}

test("find_file: a path from the home folder", async () => {
  const { cwd, add } = folder(false);
  const file = add("app/one.ts");
  const home = process.env.HOME;
  process.env.HOME = cwd;
  try {
    assert.equal(homedir(), cwd);
    assert.deepEqual(await new FileIndex(tempDir("pich-find-")).find("~/app/one.ts", []), { files: [file], partial: false });
  } finally {
    process.env.HOME = home;
  }
});

test("find_file: the host knows which files the agent read or wrote in this conversation; a call that failed doesn't count", async () => {
  const { cwd } = folder(true);
  const call = (name: string, path: string, isError = false) => ({
    match: `^${name} ${path}$`,
    steps: [{ assistant: { tools: [{ name, args: name === "write" ? { path, content: "x\n" } : { path } }] } }, { tool: { name, output: isError ? "no" : "x", isError } }, { assistant: { text: "ok" } }],
  });
  const h = await startHost({ name: "find-file", cwd, speed: 4, scenario: { prompts: [call("read", "app/rows.js", true), call("read", "host/rows.js"), call("write", "app/deep/rows.js")] } });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    const turn = async (text: string) => {
      const answers = c.items.filter((i: any) => i.kind === "assistant" && i.text).length;
      await c.req("send", { text });
      await c.waitFor((x) => idle(x) && x.items.filter((i: any) => i.kind === "assistant" && i.text).length > answers, 5000, text);
      return (await c.req("find_file", { path: "rows.js" })).files.map((p: string) => relative(cwd, p));
    };
    const all = ["app/rows.js", "host/rows.js", "app/deep/rows.js"];
    assert.deepEqual(await turn("read app/rows.js"), all);
    assert.deepEqual(await turn("read host/rows.js"), ["host/rows.js"]);
    assert.deepEqual(await turn("write app/deep/rows.js"), ["host/rows.js", "app/deep/rows.js", "app/rows.js"]);
  } finally {
    await h.stop();
  }
});
