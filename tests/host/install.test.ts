// Tests of install.sh and bin/install, from the archive of a release and from a checkout. The releases are on a web server of this test, the server is
// a folder of this computer that a stand-in for ssh uses as the home folder, and Herdr and pi are stand-ins too.
// The workflow `release` packs a real archive (bin/pack), so this test puts one together from the working copy.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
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

const git = (...args: string[]) => execFileSync("git", ["-C", at("origin"), "-c", "user.name=t", "-c", "user.email=t@localhost", ...args], { encoding: "utf8" });
const commit = (message: string) => {
  git("add", "--all");
  git("commit", "--quiet", "--no-gpg-sign", "-m", message);
};

before(async () => {
  await new Promise<void>((done) => web.listen(0, "127.0.0.1", done));
  releases = `http://127.0.0.1:${(web.address() as AddressInfo).port}`;

  const tree = at("archive", NAME);
  // Like bin/pack's npm ci --omit=dev, include indirect dependencies too.
  const { packages } = JSON.parse(readFileSync(join(REPO, "package-lock.json"), "utf8"));
  const deps = Object.keys(packages).filter(path => path.startsWith("node_modules/") && !packages[path].dev);
  for (const part of ["bin", "host", "extension", "herdr-app/mods", "package.json", "install.sh", ...deps])
    cpSync(join(REPO, part), join(tree, part), { recursive: true });
  writeFileSync(join(tree, "VERSION"), `${VERSION}\n`);
  execFileSync("tar", ["-C", at("archive"), "-czf", at("archive.tar.gz"), NAME]);

  mkdirSync(at("bin"));
  script("herdr-app", 'echo "herdr-app 0.1.21"');
  script("pi", `case "$1" in --version) echo 1.10.0 ;; *) echo "$*" >>"${at("pi.log")}" ;; esac`);
  script("ssh", `shift; cd "${at("server")}" && HOME="${at("server")}" exec sh -c "$*"`);
  // An install from a release must not need these.
  for (const tool of ["git", "npm"]) script(tool, `echo ${tool} >>"${at("tools.log")}"; exit 1`);

  // The repo that a checkout comes from: a release, then a commit of main whose bin/install writes one more file.
  mkdirSync(at("npm"));
  writeFileSync(at("npm/npm"), `#!/bin/sh\ncp -R "${join(tree, "node_modules")}" .\n`, { mode: 0o755 });
  for (const part of ["bin", "host", "extension", "herdr-app/mods", "package.json", "install.sh"]) cpSync(join(REPO, part), at("origin", part), { recursive: true });
  git("init", "--quiet", "--initial-branch=main");
  commit("release");
  git("tag", `v${VERSION}`);
  const path = at("origin/bin/install");
  const before = readFileSync(path, "utf8");
  const later = before.replace('\nif [ -n "$SERVER" ]; then\n  echo "Installed', '\ntouch "$APP_HOME/later"$&');
  assert.notEqual(later, before);
  writeFileSync(path, later);
  commit("later");
});
after(() => void web.close());

beforeEach(() => {
  for (const name of ["server", "app", "tmp", "checkout", "pi.log", "tools.log"]) rmSync(at(name), { recursive: true, force: true });
  for (const name of ["server", "app", "tmp"]) mkdirSync(at(name));
  const archive = readFileSync(at("archive.tar.gz"));
  files.clear();
  files.set(`/download/v${VERSION}/${NAME}.tar.gz`, archive);
  files.set(`/download/v${VERSION}/SHA256SUMS`, `${createHash("sha256").update(archive).digest("hex")}  ${NAME}.tar.gz\n`);
  latest = `/tag/v${VERSION}`;
});

/** Runs install.sh as `curl … | sh -s -- <args>` does: sh reads the script from its standard input. */
const install = (...args: string[]) => run("sh", ["-s", "--", ...args], at("bin"), readFileSync(join(REPO, "install.sh")));

/** Runs bin/install in a checkout of `ref`, with the real git. */
function installFrom(ref: string, ...args: string[]) {
  execFileSync("git", ["clone", "--quiet", at("origin"), at("checkout")]);
  execFileSync("git", ["-C", at("checkout"), "checkout", "--quiet", ref]);
  return run(at("checkout/bin/install"), args, at("npm"));
}

async function run(command: string, args: string[], tools: string, input: Buffer | string = "") {
  const child = spawn(command, args, {
    env: {
      ...process.env, PATH: `${tools}:${process.env.PATH}`, TMPDIR: at("tmp"), PI_CHAT_RELEASES: releases, PI_CHAT_SSH: at("bin/ssh"),
      HERDR_APP_BIN: at("bin/herdr-app"), HERDR_APP_HOME: at("app"),
    },
  });
  child.stdin.end(input);
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  const code = await new Promise<number | null>((done) => child.on("close", done));
  return { code, out };
}
const server = ["--node", process.execPath, "--pi", at("bin/pi"), "box"];
const config = () => JSON.parse(readFileSync(at("server/.local/state/pi-chat/config.json"), "utf8"));
/** The releases whose chat views the app has. */
const views = () => readdirSync(at("app/mods/pi-chat/.views")).sort();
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
  const { build, release } = JSON.parse(execFileSync(config().host, ["build"], { encoding: "utf8", env: { ...process.env, HERDR_CHAT_NODE: process.execPath } }));
  assert.deepEqual([build, release], [config().build, VERSION]);
  assert.equal(config().release, VERSION);
  assert.deepEqual(views(), [VERSION]);
  assert.ok(existsSync(at("app/mods/pi-chat/.views", VERSION, "main.js")));
  assert.deepEqual(readdirSync(at("app/mods")).sort(), ["new-pi-chat", "pi-chat"]);
  assert.equal(readFileSync(at("app/mods/pi-chat/VERSION"), "utf8").trim(), VERSION);
  assert.match(readFileSync(at("pi.log"), "utf8"), /^install .*\/current\/extension\/herdr-chat-lock\.ts$/m);
  assert.match(readFileSync(at("pi.log"), "utf8"), /^install .*\/current\/extension\/ask-user$/m);
  assert.ok(existsSync(at("server/.local/share/pi-chat/current/extension/ask-user/package.json")));
  assert.ok(!existsSync(at("server/.pi")), "the install leaves pi's folder to pi");
  assert.ok(!existsSync(at("tools.log")), "the install ran git or npm");
  assert.deepEqual(readdirSync(at("tmp")), [], "the download is gone");
});

/** Runs the script that the launcher runs for a server without a host, from the files that an install left on this computer. */
const installHost = (...args: string[]) => run(at("app/mods/pi-chat/.host/bin/install-host"), args, at("bin"));

test("without a server, it installs only on this computer, and keeps what the launcher installs on a server", async () => {
  const { code, out } = await install();
  assert.equal(code, 0, out);
  assert.match(out, /Installed pi-chat 9\.8\.7\./);
  assert.deepEqual(readdirSync(at("server")), []);
  assert.deepEqual(views(), [VERSION]);
  assert.deepEqual(readdirSync(at("app/mods/pi-chat")).filter((f) => f.startsWith(".")).sort(), [".host", ".views"]);
  assert.deepEqual(readdirSync(at("tmp")), [], "the download is gone");

  const host = await installHost(...server);
  assert.equal(host.code, 0, host.out);
  assert.equal(config().release, VERSION);
  assert.deepEqual(config().installOptions, server.slice(0, 4));
  assert.equal(JSON.parse(execFileSync(config().host, ["build"], { encoding: "utf8", env: { ...process.env, HERDR_CHAT_NODE: process.execPath } })).release, VERSION);
});

test("a second install on this computer replaces the host that it keeps", async () => {
  assert.equal((await install()).code, 0);
  writeFileSync(at("app/mods/pi-chat/.host/old-file"), "");
  assert.equal((await install()).code, 0);
  assert.ok(!existsSync(at("app/mods/pi-chat/.host/old-file")));
  assert.deepEqual(readdirSync(at("app/mods/pi-chat")).filter((f) => f.startsWith(".")).sort(), [".host", ".views"]);
});

test("a server without a new enough Node or pi gets no files", async () => {
  assert.equal((await install()).code, 0);
  script("old-node", "echo v22.1.0");
  const { code, out } = await installHost("--node", at("bin/old-node"), "--pi", at("no-pi"), "box");
  assert.equal(code, 1, out);
  assert.match(out, /Node on box .* is version 22\.1\.0\. pi-chat needs 24 or later\./);
  assert.match(out, /pi on box .* is version unknown\./);
  assert.deepEqual(readdirSync(at("server")), []);
});

test("--node and --pi need a server", async () => {
  const { code, out } = await install("--node", process.execPath);
  assert.equal(code, 1, out);
  assert.match(out, /name the server too/);
  nothingChanged();
});

/** Pi's folder on the server, as an older install left it: our three copies, a file of the user's own, and these settings. */
function oldInstall(settings: object) {
  mkdirSync(at("server/.pi/agent/extensions"), { recursive: true });
  for (const name of ["pi-chat-subagents-processes.ts", "pi-chat-suggestions.ts", "pi-chat-ask-user.ts", "mine.ts"])
    writeFileSync(at("server/.pi/agent/extensions", name), `// ${name}`);
  writeFileSync(at("server/.pi/agent/settings.json"), JSON.stringify(settings));
}
const piSettings = () => JSON.parse(readFileSync(at("server/.pi/agent/settings.json"), "utf8"));

test("removes the extensions that an older install copied into pi's folder, and nothing else there", async () => {
  const settings = { theme: "dark", packages: ["npm:a"], extensions: ["-extensions/mine.ts"] };
  oldInstall(settings);
  const { code, out } = await install(...server);
  assert.equal(code, 0, out);
  assert.deepEqual(readdirSync(at("server/.pi/agent/extensions")), ["mine.ts"]);
  assert.equal(readFileSync(at("server/.pi/agent/extensions/mine.ts"), "utf8"), "// mine.ts");
  assert.deepEqual(piSettings(), settings);
});

test("ask_user stays off if it was turned off in an older install", async () => {
  oldInstall({ theme: "dark", packages: ["npm:a"], extensions: ["-extensions/mine.ts", "-extensions/pi-chat-ask-user.ts"] });
  assert.equal((await install(...server)).code, 0);
  const { packages, ...rest } = piSettings();
  assert.deepEqual(rest, { theme: "dark", extensions: ["-extensions/mine.ts"] });
  assert.equal(packages.length, 2);
  assert.equal(packages[0], "npm:a");
  assert.deepEqual(packages[1].extensions, ["-pi-chat-ask-user.ts"]);
  assert.equal(realpathSync(packages[1].source), realpathSync(at("server/.local/share/pi-chat/current/extension/ask-user")));

  const after = piSettings();
  assert.equal((await install(...server)).code, 0);
  assert.deepEqual(piSettings(), after, "a second install changes nothing");
});

test("ask_user stays off if pi fails during the install", async () => {
  oldInstall({ extensions: ["-extensions/pi-chat-ask-user.ts"] });
  script("failing-pi", '[ "$1" = --version ] && echo 1.10.0');
  const { code, out } = await install("--node", process.execPath, "--pi", at("bin/failing-pi"), "box");
  assert.equal(code, 1, out);
  assert.ok(!existsSync(at("server/.pi/agent/extensions/pi-chat-ask-user.ts")));
  assert.deepEqual(piSettings().packages[0].extensions, ["-pi-chat-ask-user.ts"]);
});

test("an empty settings.json, which pi accepts, doesn't stop the install", async () => {
  oldInstall({});
  writeFileSync(at("server/.pi/agent/settings.json"), "");
  const { code, out } = await install(...server);
  assert.equal(code, 0, out);
});

test("config.json keeps the options --node and --pi, and only those that were given", async () => {
  assert.equal((await install(...server)).code, 0);
  assert.deepEqual(config().installOptions, server.slice(0, 4));

  // Without options, the script finds node and pi in a login shell.
  script("login-shell", `case "$2" in *node) echo "${process.execPath}" ;; *pi) echo "${at("bin/pi")}" ;; esac`);
  const { SHELL } = process.env;
  process.env.SHELL = at("bin/login-shell");
  try {
    const { code, out } = await install("box");
    assert.equal(code, 0, out);
  } finally {
    if (SHELL === undefined) delete process.env.SHELL;
    else process.env.SHELL = SHELL;
  }
  assert.equal(config().installOptions, undefined);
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

test("a checkout of main installs the newest release with the release's own script", async () => {
  const { code, out } = await installFrom("main", ...server);
  assert.equal(code, 0, out);
  assert.match(out, /Installed pi-chat 9\.8\.7\./);
  assert.equal(config().version, VERSION);
  assert.ok(!existsSync(at("app/later")));
  assert.deepEqual(readdirSync(at("app/mods")).sort(), ["new-pi-chat", "pi-chat"]);
  assert.deepEqual(readdirSync(at("tmp")), [], "the build is gone");
});

test("--main in an older checkout installs main with main's own script", async () => {
  const { code, out } = await installFrom(`v${VERSION}`, "--main", ...server);
  assert.equal(code, 0, out);
  assert.ok(out.includes(`Installed main (${git("rev-parse", "--short", "main").trim()}).`), out);
  assert.equal(config().version, undefined);
  assert.equal(config().release, `main-${git("rev-parse", "--short", "main").trim()}`);
  assert.deepEqual(views(), [config().release]);
  assert.match(config().host, /\/installs\/main-\d+\/bin\/herdr-chat-host$/);
  assert.ok(existsSync(at("app/later")));
  assert.deepEqual(config().installOptions, server.slice(0, 4));
  assert.deepEqual(readdirSync(at("tmp")), [], "the build is gone");
});

test("an install over one from before the launcher removes the view that was in the mod's own folder", async () => {
  cpSync(join(REPO, "herdr-app/mods/chat"), at("app/mods/pi-chat"), { recursive: true });
  writeFileSync(at("app/mods/pi-chat/config.json"), "{}");
  assert.equal((await install(...server)).code, 0);
  assert.deepEqual(readdirSync(at("app/mods/pi-chat"), { withFileTypes: true }).filter((f) => f.isFile()).map((f) => f.name).sort(),
    ["VERSION", "config.json", "install.sh", "main.js", "mod.json"]);
  assert.equal(readFileSync(at("app/mods/pi-chat/main.js"), "utf8"), readFileSync(join(REPO, "herdr-app/mods/launcher/main.js"), "utf8"));
});

test("--view puts only the chat view of a release into the app, next to the views that are there", async () => {
  mkdirSync(at("app/mods/pi-chat/.views/1.0.0"), { recursive: true });
  const { code, out } = await install("--version", VERSION, "--view", at("app"));
  assert.equal(code, 0, out);
  assert.deepEqual(views(), ["1.0.0", VERSION]);
  assert.deepEqual(readdirSync(at("app/mods/pi-chat")), [".views"]);

  // The launcher removes old views by the date of their folder, so an install makes it new.
  const view = at("app/mods/pi-chat/.views", VERSION);
  const age = () => Date.now() - statSync(view).mtimeMs;
  assert.ok(age() < 60_000);
  utimesSync(view, 0, 0);
  assert.equal((await install("--version", VERSION, "--view", at("app"))).code, 0);
  assert.ok(age() < 60_000);
  assert.deepEqual(readdirSync(at("server")), []);
  assert.deepEqual(readdirSync(at("tmp")), [], "the download is gone");
});

test("--view with a download that doesn't match its checksum changes nothing", async () => {
  files.set(`/download/v${VERSION}/${NAME}.tar.gz`, Buffer.concat([readFileSync(at("archive.tar.gz")), Buffer.from("x")]));
  const { code, out } = await install("--version", VERSION, "--view", at("app"));
  assert.equal(code, 1, out);
  assert.match(out, /doesn't match its checksum/);
  nothingChanged();
});

test("a failed install from a checkout exits with an error and removes the build", async () => {
  const { code, out } = await installFrom("main", "--node", at("no-node"), "--pi", at("bin/pi"), "box");
  assert.equal(code, 1, out);
  assert.match(out, /Node on box .*is version unknown/);
  nothingChanged();
});
