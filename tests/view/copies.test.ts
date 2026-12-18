// A chat on a server: its diagrams and images are files there, and the view shows copies of them.
// The shell commands that copy and remove them run for real, with a stand-in for `hc exec` that cuts what it passes on after 8 MiB, as hc does.
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { answer, app, chatPane, openChat, pass, settle, tab, tool, user } from "./harness.ts";
import type { Chat, ChatOptions } from "./harness.ts";

const HC = `#!/bin/sh
dir=$(dirname "$0")
echo "$*" >> "$dir/calls"
[ -e "$dir/away" ] && { echo '{"error":{"kind":"unreachable","message":"box is away"}}' >&2; exit 4; }
while [ "$1" != -- ]; do shift; done
shift
"$@" > "$dir/out"; code=$?
head -c 8388608 "$dir/out"
exit $code
`;

let dir: string, images: string, copies: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pi-chat copies-")); // with a space, as a folder of the person's can have
  images = join(dir, "server", "images");
  app.appHome = join(dir, "app");
  copies = join(app.appHome, "data/pi-chat/copies");
  mkdirSync(images, { recursive: true });
  writeFileSync(join(dir, "hc"), HC);
  chmodSync(join(dir, "hc"), 0o755);
  app.onExec = (command, args) => {
    if (!args.some((a) => a.startsWith(copies))) return undefined;
    const r = spawnSync(command, args, { encoding: "utf8", env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } });
    for (const file of copied()) if (file.endsWith(".svg")) app.files.set(join(copies, file), readFileSync(join(copies, file), "utf8"));
    return { code: r.status ?? 1, stdout: r.stdout, stderr: r.stderr };
  };
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Every file in the folder of copies. */
const copied = (): string[] => (existsSync(copies) ? readdirSync(copies, { recursive: true, withFileTypes: true }) : [])
  .filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name).slice(copies.length + 1)).sort();
/** What the mod ran on the server. */
const calls = (): string[] => (existsSync(join(dir, "calls")) ? readFileSync(join(dir, "calls"), "utf8").trim().split("\n") : []);

/** A file that the host saved on the server. */
function saved(name: string, data: string | Buffer): string {
  writeFileSync(join(images, name), data);
  return join(images, name);
}

const onServer = (items: ChatOptions["items"], more: ChatOptions = {}) => openChat({ machine: "box", items: items!, ...more });
const pictures = (chat: Chat) => chat.screen.all((el) => el.type === "image").map(({ el }) => el.args[0]);
/** Lets the chat draw itself, copy what it drew, and draw the copies. */
async function look(chat: Chat): Promise<void> {
  for (let i = 0; i < 4; i++) {
    void chat.screen;
    await pass(500);
  }
}

const SVG = '<svg viewBox="0 0 400 200" xmlns="http://www.w3.org/2000/svg"></svg>';
const BYTES = Buffer.from(Array.from({ length: 70_000 }, (_, i) => (i * 31) % 256)); // each byte, also the ones that aren't text
const diagram = (svg: string) => answer("x", { blocks: [{ type: "mermaid", source: "graph TD", open: false, svg }] });

test("a diagram, a tool's image and a sent one show, and a click enlarges them", async () => {
  const chat = await onServer([
    user("look", { images: 1, imagePaths: [saved("u1-1.png", BYTES)], imageSizes: [{ w: 800, h: 400 }] }),
    tool("shot", { images: [saved("t2-1.png", "tool")], imageSizes: [{ w: 100, h: 100 }] }),
    diagram(saved("mermaid-1.svg", SVG)),
  ]);
  await look(chat);
  const at = (name: string) => `data/pi-chat/copies/box/c-1/4242-1000/${name}`;
  assert.deepEqual(pictures(chat).sort(), [at("mermaid-1.svg"), at("t2-1.png"), at("u1-1.png")]);
  assert.deepEqual(readFileSync(join(app.appHome, at("u1-1.png"))), BYTES);
  const [svg] = chat.screen.all((el) => el.type === "image" && String(el.args[0]).endsWith(".svg"));
  assert.deepEqual([svg!.el.props.w, svg!.el.props.h], [400, 200], "at the size that its copy says");

  await chat.click(`#img-${chat.host.items[0]!.id}-0`);
  assert.deepEqual(app.overlays.map((o) => o.spec.props.viewer), [{ path: at("u1-1.png"), w: 800, h: 400, want: [848, 480] }]);
  assert.equal(calls().length, 3, "each file is copied once");
});

test("until its copy is there, an image is a box of its size, and a diagram is its source", async () => {
  const chat = await onServer([user("look", { images: 1, imagePaths: [saved("u1-1.png", "x")], imageSizes: [{ w: 800, h: 400 }] }), diagram(saved("mermaid-1.svg", SVG))], { atRest: false });
  for (let i = 0; i < 40 && !chat.view.store.items.length; i++) await pass(50);
  const id = `img-${chat.host.items[0]!.id}-0`;
  const [box] = chat.screen.all((el) => el.props.id === id);
  assert.deepEqual([box!.el.props.w, box!.el.props.h, pictures(chat)], [320, 160, []]);
  assert.match(chat.text, /graph TD/);
});

test("a file that is there already isn't copied again, as after a restart of the app", async () => {
  const items = [user("look", { images: 1, imagePaths: [saved("u1-1.png", "x")] })];
  await look(await onServer(items));
  const again = await onServer(items);
  await look(again);
  assert.equal(pictures(again).length, 1);
  assert.equal(calls().length, 1);
});

test("a new host saves another image under the same name: the chat shows that one", async () => {
  const item = () => user("look", { id: "u1", images: 1, imagePaths: [join(images, "u1-1.png")] });
  saved("u1-1.png", "old");
  const chat = await onServer([item()]);
  await look(chat);
  saved("u1-1.png", "new");
  chat.host.startedAt = 2_000;
  chat.host.hangUp();
  await pass(5_000);
  await look(chat);
  assert.deepEqual(pictures(chat), ["data/pi-chat/copies/box/c-1/4242-2000/u1-1.png"]);
  assert.deepEqual(copied(), ["box/c-1/4242-2000/u1-1.png"], "the old host's copies are gone");
  assert.equal(readFileSync(join(copies, copied()[0]!), "utf8"), "new");
});

test("a new host: what still waited to be copied from the old one isn't copied any more", async () => {
  const run = app.onExec;
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  app.onExec = (command, args) => (args.some((a) => a.startsWith(copies)) ? held.then(async () => (await run(command, args))!) : run(command, args));
  const names = [1, 2, 3, 4, 5, 6].map((n) => `u1-${n}.png`);
  const chat = await onServer([user("look", { images: 6, imagePaths: names.map((name) => saved(name, name)) })]);
  await look(chat); // the first four are on their way, and two wait
  chat.host.startedAt = 2_000;
  chat.host.hangUp();
  await pass(5_000);
  release();
  await look(chat);
  assert.equal(pictures(chat).length, 6);
  assert.deepEqual(copied(), names.map((name) => `box/c-1/4242-2000/${name}`));
  assert.equal(calls().length, 10, "four from the old host, six from the new one");
});

test("a file of 8 MiB is copied whole, and a larger one shows only its name, with the reason on a click", async () => {
  const size = 8 * 1024 * 1024;
  const chat = await onServer([user("look", { images: 2, imagePaths: [saved("u1-1.png", Buffer.alloc(size, 1)), saved("u1-2.png", Buffer.alloc(size + 1, 1))] })]);
  await look(chat);
  assert.deepEqual(copied(), ["box/c-1/4242-1000/u1-1.png"]);
  assert.equal(readFileSync(join(copies, copied()[0]!)).length, size);
  await chat.click("u1-2.png");
  assert.match(chat.text, /u1-2\.png is larger than 8 MB/);
});

test("a copy that failed says why, and a click or a new connection tries again", async () => {
  writeFileSync(join(dir, "away"), "");
  const chat = await onServer([user("look", { images: 1, imagePaths: [saved("u1-1.png", "x")] }), diagram(saved("mermaid-1.svg", SVG))]);
  await look(chat);
  assert.match(chat.text, /mermaid · Can't copy mermaid-1\.svg from box: box is away/);
  assert.deepEqual([pictures(chat), copied()], [[], []], "and leaves no part of a file");

  rmSync(join(dir, "away"));
  await chat.click("u1-1.png");
  assert.match(chat.text, /Can't copy u1-1\.png from box: box is away/);
  await look(chat);
  assert.equal(pictures(chat).length, 1);

  chat.host.hangUp();
  await pass(5_000);
  await look(chat);
  assert.equal(pictures(chat).length, 2);
});

test("the copies of a closed chat go after a second look; those of an open one and of a server that can't be read stay", async () => {
  const chat = await onServer([user("look", { images: 1, imagePaths: [saved("u1-1.png", "x")] })]);
  await look(chat);
  app.spaces[0]!.tabs.push(tab("box/tab2", "pi", chatPane("box/p9", "c-open")));
  for (const other of ["box/c-open", "box/c-closed", "away/c-9"]) {
    mkdirSync(join(copies, other, "1-1"), { recursive: true });
    writeFileSync(join(copies, other, "1-1", "a.png"), "x");
  }
  await pass(31_000);
  assert.equal(copied().length, 4);
  await pass(31_000);
  await settle();
  assert.deepEqual(copied(), ["away/c-9/1-1/a.png", "box/c-1/4242-1000/u1-1.png", "box/c-open/1-1/a.png"]);
});
