// Tests of install.sh and bin/install, from the archive of a release. The releases are on a web server of this test, the server is
// a folder of this computer that a stand-in for ssh uses as the home folder, and Herdr and pi are stand-ins too.
// The workflow `release` packs a real archive (bin/pack), so this test puts one together from the working copy.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { tempDir } from "./harness.ts";

const REPO = resolve(import.meta.dirname, "../..");
const VERSION = "9.8.7";
const NAME = `pi-chat-${VERSION}`;
const dir = tempDir("pich-install-");
const at = (...names: string[]) => join(dir, ...names);

/** What the web server has, by path. A missing file is a 404, as on GitHub. */
const files = new Map<string, Buffer | string>();
let latest = "";
const web = createServer((req, res) => {
  const path = req.url ?? "";
  if (path === "/latest") return void res.writeHead(302, { location: latest }).end();
  const body = path.startsWith("/tag/") || path === "/" ? "a page" : files.get(path);
  res.writeHead(body === undefined ? 404 : 200).end(body);
});
let releases = "";

const script = (name: string, text: string) => writeFileSync(at("bin", name), `#!/bin/sh\n${text}\n`, { mode: 0o755 });

before(async () => {
  await new Promise<void>((done) => web.listen(0, "127.0.0.1", done));
  releases = `http://127.0.0.1:${(web.address() as AddressInfo).port}`;

  const tree = at("archive", NAME);
  // Like bin/pack's npm ci --omit=dev, include indirect dependencies too.
  const { packages } = JSON.parse(readFileSync(join(REPO, "package-lock.json"), "utf8"));
  const deps = Object.keys(packages).filter(path => path.startsWith("node_modules/") && !packages[path].dev);
  for (const part of ["bin", "host", "extension", "herdr-app/mods", "package.json", ...deps])
    cpSync(join(REPO, part), join(tree, part), { recursive: true });
  writeFileSync(join(tree, "VERSION"), `${VERSION}\n`);
  execFileSync("tar", ["-C", at("archive"), "-czf", at("archive.tar.gz"), NAME]);

  mkdirSync(at("bin"));
  script("herdr-app", 'echo "herdr-app 0.1.21"');
  script("pi", `case "$1" in --version) echo 1.10.0 ;; *) echo "$*" >>"${at("pi.log")}" ;; esac`);
  script("ssh", `shift; cd "${at("server")}" && HOME="${at("server")}" exec sh -c "$*"`);
  // An install from a release must not need these.
  for (const tool of ["git", "npm"]) script(tool, `echo ${tool} >>"${at("tools.log")}"; exit 1`);
});
after(() => void web.close());

beforeEach(() => {
  for (const name of ["server", "app", "tmp", "pi.log", "tools.log"]) rmSync(at(name), { recursive: true, force: true });
  for (const name of ["server", "app", "tmp"]) mkdirSync(at(name));
  const archive = readFileSync(at("archive.tar.gz"));
  files.clear();
  files.set(`/download/v${VERSION}/${NAME}.tar.gz`, archive);
  files.set(`/download/v${VERSION}/SHA256SUMS`, `${createHash("sha256").update(archive).digest("hex")}  ${NAME}.tar.gz\n`);
  latest = `/tag/v${VERSION}`;
});

/** Runs install.sh as `curl … | sh -s -- <args>` does: sh reads the script from its standard input. */
async function install(...args: string[]) {
  const child = spawn("sh", ["-s", "--", ...args], {
    env: {
      ...process.env, PATH: `${at("bin")}:${process.env.PATH}`, TMPDIR: at("tmp"), PI_CHAT_RELEASES: releases, PI_CHAT_SSH: at("bin/ssh"),
      HERDR_APP_BIN: at("bin/herdr-app"), HERDR_APP_HOME: at("app"),
    },
  });
  child.stdin.end(readFileSync(join(REPO, "install.sh")));
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  const code = await new Promise<number | null>((done) => child.on("close", done));
  return { code, out };
}
const server = ["--node", process.execPath, "--pi", at("bin/pi"), "box"];
const config = () => JSON.parse(readFileSync(at("server/.local/state/pi-chat/config.json"), "utf8"));
const nothingChanged = () => {
  assert.deepEqual(readdirSync(at("server")), []);
  assert.deepEqual(readdirSync(at("app")), []);
  assert.deepEqual(readdirSync(at("tmp")), [], "the download is gone");
};

test("installs the newest release on the server and in the app, without git or npm", async () => {
  const { code, out } = await install(...server);
  assert.equal(code, 0, out);
  assert.match(out, /Installed pi-chat 9\.8\.7\./);
  assert.equal(config().version, VERSION);
  assert.equal(JSON.parse(execFileSync(config().host, ["build"], { encoding: "utf8", env: { ...process.env, HERDR_CHAT_NODE: process.execPath } })).build, config().build);
  assert.deepEqual(readdirSync(at("app/mods")).sort(), ["new-pi-chat", "pi-chat"]);
  assert.ok(existsSync(at("server/.pi/agent/extensions/pi-chat-subagents-processes.ts")));
  assert.ok(existsSync(at("server/.pi/agent/extensions/pi-chat-suggestions.ts")));
  assert.ok(existsSync(at("server/.pi/agent/extensions/pi-chat-ask-user.ts")));
  assert.equal(JSON.parse(readFileSync(at("app/programs.json"), "utf8")).programs["pi-pr-open"].icon, "mods/pi-chat/icons/pr/open.svg");
  assert.match(readFileSync(at("pi.log"), "utf8"), /^install .*herdr-chat-lock\.ts$/m);
  assert.ok(!existsSync(at("tools.log")), "the install ran git or npm");
  assert.deepEqual(readdirSync(at("tmp")), [], "the download is gone");
});

test("the icons for pull requests join the user's programs.json, and a second install changes nothing", async () => {
  const path = at("app/programs.json");
  const own = { shells: ["xonsh"], programs: { mytool: { name: "My Tool" }, "pi-pr-open": { name: "Mine" } } };
  writeFileSync(path, JSON.stringify(own));
  assert.equal((await install(...server)).code, 0);
  const text = readFileSync(path, "utf8");
  const { shells, programs } = JSON.parse(text);
  assert.deepEqual(shells, own.shells);
  assert.deepEqual(Object.keys(programs).sort(), ["mytool", "pi-pr-closed", "pi-pr-draft", "pi-pr-merged", "pi-pr-open", "pi-pr-queued"]);
  assert.deepEqual([programs.mytool, programs["pi-pr-open"]], [own.programs.mytool, own.programs["pi-pr-open"]]);
  for (const state of ["draft", "queued", "merged", "closed"]) {
    assert.equal(programs[`pi-pr-${state}`].name, "Pi");
    assert.ok(existsSync(at("app", programs[`pi-pr-${state}`].icon)), state);
  }
  assert.equal((await install(...server)).code, 0);
  assert.equal(readFileSync(path, "utf8"), text);
});

test("a programs.json that isn't JSON stays as it is, and the install says so", async () => {
  writeFileSync(at("app/programs.json"), "{ oops");
  const { code, out } = await install(...server);
  assert.equal(code, 0, out);
  assert.match(out, /Could not add the icons for pull requests to .*programs\.json/);
  assert.equal(readFileSync(at("app/programs.json"), "utf8"), "{ oops");
});

test("--version takes that release", async () => {
  latest = "/tag/v99.0.0";
  const { code, out } = await install("--version", VERSION, ...server);
  assert.equal(code, 0, out);
  assert.equal(config().version, VERSION);
});

test("a download that doesn't match its checksum changes nothing", async () => {
  files.set(`/download/v${VERSION}/${NAME}.tar.gz`, Buffer.concat([readFileSync(at("archive.tar.gz")), Buffer.from("x")]));
  const { code, out } = await install(...server);
  assert.equal(code, 1, out);
  assert.match(out, /doesn't match its checksum/);
  nothingChanged();
});

test("a checksum file without the archive's name changes nothing", async () => {
  files.set(`/download/v${VERSION}/SHA256SUMS`, "");
  const { code, out } = await install(...server);
  assert.equal(code, 1, out);
  assert.match(out, /doesn't match its checksum/);
  nothingChanged();
});

test("a release without an archive, such as 0.1.0, says to install from a checkout", async () => {
  latest = "/tag/v0.1.0";
  const { code, out } = await install(...server);
  assert.equal(code, 1, out);
  assert.match(out, /Can't download pi-chat-0\.1\.0\.tar\.gz .*from a checkout/);
  nothingChanged();
});

test("no release at all", async () => {
  latest = "/"; // GitHub then shows the list of releases
  const { code, out } = await install(...server);
  assert.equal(code, 1, out);
  assert.match(out, /pi-chat has no release that this script can install/);
  nothingChanged();
});

test("--main needs a checkout", async () => {
  const { code, out } = await install("--main", ...server);
  assert.equal(code, 1, out);
  assert.match(out, /--main needs a checkout/);
  nothingChanged();
});
