// A chat on a server: the mod copies what is pasted or dropped on the Mac to the server first.
// Its shell commands run for real, with stand-ins for `hc put`, which refuses more than 8 MiB as hc does, and for `osascript`.
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { tmpdir } from "node:os";
import { app, later, openChat, refuse, settle } from "./harness.ts";

app.platform = "macos"; // the mods ask for it once, as they load

const HC = `#!/bin/sh
dir=$(dirname "$0")
[ "$1 $2 $3" = "put --json --" ] || exit 2
echo "$4" >> "$dir/terminals"
[ -e "$dir/away" ] && { echo '{"error":{"kind":"unreachable","message":"box is away"}}' >&2; exit 4; }
[ -f "$5" ] || { echo "{\\"error\\":{\\"kind\\":\\"usage\\",\\"message\\":\\"cannot read $5\\"}}" >&2; exit 2; }
[ "$(wc -c < "$5")" -le 8388608 ] || { echo '{"error":{"kind":"invalid_params","message":"at most 8 MB per put"}}' >&2; exit 6; }
to="$dir/server/$(basename "$5" | tr ' ' _)"
cp "$5" "$to" && echo "{\\"bytes\\":1,\\"path\\":\\"$to\\"}"
`;
// The clipboard's image is the file "clipboard". Without it, osascript fails as it does for a clipboard that holds text.
const OSASCRIPT = `#!/bin/sh
[ "$1" = -e ] && cp "$(dirname "$0")/clipboard" "$3"
`;
const LIMIT = 8 * 1024 * 1024;

let dir: string, mac: string, server: string, temp: string;
/** Each copy waits for this. */
let gate: Promise<unknown>;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pi-chat uploads-")); // with a space, as a folder of the person's can have
  [mac, server, temp] = ["mac", "server", "temp"].map((name) => join(dir, name)) as [string, string, string];
  for (const d of [mac, server, temp]) mkdirSync(d);
  for (const [name, script] of [["hc", HC], ["osascript", OSASCRIPT]] as const) {
    writeFileSync(join(dir, name), script);
    chmodSync(join(dir, name), 0o755);
  }
  gate = Promise.resolve();
  app.onExec = (command, args) => {
    if (!args[1]?.includes("hc put")) return undefined;
    return gate.then(() => {
      const r = spawnSync(command, args, { encoding: "utf8", env: { ...process.env, TMPDIR: temp, PATH: `${dir}:${process.env.PATH}` } });
      return { code: r.status ?? 1, stdout: r.stdout, stderr: r.stderr };
    });
  };
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function onMac(name: string, data: string | Buffer = name): string {
  writeFileSync(join(mac, name), data);
  return join(mac, name);
}
const attach = ({ path }: { path: string }) => ({ path: `/attachments/${basename(path)}`, size: null });
const open = () => openChat({ server: "box", answers: { attach_image: attach } });
/** Holds each copy until the function that this returns is called. */
function hold(): () => Promise<void> {
  const held = later();
  gate = held.reply;
  return async () => {
    held.give({});
    await settle();
    await settle();
  };
}

test("paste: the Mac's picture is copied to the server, and the host attaches that copy", async () => {
  const bytes = Buffer.from(Array.from({ length: 70_000 }, (_, i) => (i * 31) % 256));
  writeFileSync(join(dir, "clipboard"), bytes);
  const chat = await open();
  await chat.paste();
  await settle();
  assert.deepEqual(chat.host.requests("attach_image"), [{ path: join(server, "paste.png") }]);
  assert.deepEqual(chat.host.requests("clipboard_image"), [], "the server's clipboard isn't read");
  assert.deepEqual(readFileSync(join(server, "paste.png")), bytes);
  assert.deepEqual(readdirSync(temp), [], "nothing stays on the Mac");
  assert.match(readFileSync(join(dir, "terminals"), "utf8"), /^box\/t\d+\n$/, "beside the host's terminal");
  await chat.press("enter");
  assert.deepEqual(chat.host.requests("send"), [{ text: "", images: ["/attachments/paste.png"], mode: "auto" }]);
});

test("paste: without a picture, or with one over 8 MB, the chat says so, and nothing stays on the Mac", async () => {
  const chat = await open();
  await chat.paste();
  await settle();
  assert.match(chat.text, /The clipboard has no image/);
  writeFileSync(join(dir, "clipboard"), Buffer.alloc(LIMIT + 1));
  await chat.paste();
  await settle();
  assert.match(chat.text, /Can't copy the pasted image to box: it is larger than 8 MB/);
  assert.deepEqual([chat.view.composer.chips, readdirSync(temp), chat.host.requests("attach_image")], [[], [], []]);
});

test("drop: pictures are attached, and other files are named by their paths on the server, in the order of the drop", async () => {
  const chat = await open();
  await chat.type("compare");
  await chat.drop(onMac("my notes.txt"), onMac("shot.PNG"), onMac("b.log"));
  await settle();
  assert.equal(chat.typed, `compare @${join(server, "my_notes.txt")} @${join(server, "b.log")} `);
  assert.equal(readFileSync(join(server, "my_notes.txt"), "utf8"), "my notes.txt");
  await chat.press("enter");
  assert.deepEqual(chat.host.requests("send").map((m) => m.images), [["/attachments/shot.PNG"]]);
});

test("a message waits for a picture that is still on its way to the server", async () => {
  const chat = await open();
  const release = hold();
  await chat.drop(onMac("shot.png"));
  await chat.type("see this");
  await chat.press("enter");
  assert.match(chat.text, /Attaching the image…/);
  assert.deepEqual([chat.typed, chat.host.requests("send")], ["see this", []]);
  await release();
  await chat.press("enter");
  assert.deepEqual(chat.host.requests("send"), [{ text: "see this", images: ["/attachments/shot.png"], mode: "auto" }]);
});

test("a message waits for a file that is still on its way, and keeps what is typed meanwhile", async () => {
  const chat = await open();
  const release = hold();
  await chat.drop(onMac("a.txt"));
  await chat.type("read");
  await chat.press("enter");
  assert.match(chat.text, /Copying a\.txt to box…/);
  assert.deepEqual([chat.typed, chat.host.requests("send")], ["read", []]);
  await release();
  assert.equal(chat.typed, `read @${join(server, "a.txt")} `);
  assert.doesNotMatch(chat.text, /Copying a\.txt/);
  await chat.press("enter");
  assert.equal(chat.host.requests("send").length, 1);
});

test("a picture taken off while it is on its way: the host drops its copy", async () => {
  const chat = await open();
  const release = hold();
  await chat.drop(onMac("shot.png"));
  await chat.click("#chip-x-0");
  await release();
  assert.deepEqual(chat.host.requests("detach_image"), [{ path: "/attachments/shot.png" }]);
  assert.deepEqual(chat.view.composer.chips, []);
});

test("a file of 8 MiB is copied, and for a larger one the chat names the limit", async () => {
  const chat = await open();
  await chat.drop(onMac("fits.bin", Buffer.alloc(LIMIT)), onMac("large.bin", Buffer.alloc(LIMIT + 1)));
  await settle();
  assert.equal(chat.typed, `@${join(server, "fits.bin")} `);
  assert.match(chat.text, /Can't copy large\.bin to box: it is larger than 8 MB, the most that Herdr copies/);
  await chat.drop(onMac("large.png", Buffer.alloc(LIMIT + 1)));
  await settle();
  assert.match(chat.text, /Can't copy large\.png to box: it is larger than 8 MB/);
  assert.deepEqual(chat.view.composer.chips, []);
});

test("a copy that fails says why, and the next message isn't held up", async () => {
  const chat = await open();
  writeFileSync(join(dir, "away"), "");
  await chat.drop(onMac("a.txt"), onMac("shot.png"));
  await settle();
  assert.match(chat.text, /Can't copy (a\.txt|shot\.png) to box: box is away/);
  rmSync(join(dir, "away"));
  await chat.drop(mac); // a folder
  await settle();
  assert.match(chat.text, /Can't copy mac to box: cannot read/);
  await chat.type("go on");
  await chat.press("enter");
  assert.deepEqual(chat.host.requests("send"), [{ text: "go on", mode: "auto" }]);
});

test("a picture that the host refuses leaves no chip, and the chat says why", async () => {
  const chat = await openChat({ server: "box", answers: { attach_image: refuse("Not a valid PNG file") } });
  await chat.drop(onMac("fake.png"));
  await settle();
  assert.match(chat.text, /Not a valid PNG file/);
  assert.deepEqual(chat.view.composer.chips, []);
});

test("a chat on this computer gets the dropped file itself", async () => {
  const chat = await openChat({ answers: { attach_image: attach } });
  await chat.drop(onMac("a.txt"), onMac("shot.png"));
  await settle();
  assert.equal(chat.typed, `@${join(mac, "a.txt")} `);
  assert.deepEqual(chat.host.requests("attach_image"), [{ path: join(mac, "shot.png") }]);
  assert.equal(existsSync(join(dir, "terminals")), false, "nothing is copied");
});
