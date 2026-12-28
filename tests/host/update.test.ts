// What an update needs from the host (protocol.md "v3.5: updates"): the welcome
// says which build it runs, the same as `herdr-chat-host build`, also once an
// install has changed the files; and a restart's shutdown ends the process even
// when a client keeps its socket open (the chat then starts the new host).
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, cpSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import net from "node:net";
import { join } from "node:path";
import { startHost, idle, sleep, Host, ROOT, tempDir } from "./harness.ts";

const buildOf = (entry: string) => JSON.parse(execFileSync(process.execPath, [entry, "build"], { encoding: "utf8" }));

test("the build: the welcome says what `herdr-chat-host build` said when the host started, whatever an install changed since", async () => {
  const dir = realpathSync(tempDir("pich-update-build-"));
  const install = join(dir, "install");
  cpSync(join(ROOT, "host"), join(install, "host"), { recursive: true });
  cpSync(join(ROOT, "package.json"), join(install, "package.json"));
  symlinkSync(join(ROOT, "node_modules"), join(install, "node_modules"));
  writeFileSync(join(install, "VERSION"), "main (1a2b3c4)\n");
  const entry = join(install, "host", "main.ts");
  const started = buildOf(entry);
  assert.equal(started.release, "main-1a2b3c4");
  assert.match(started.build, /^[0-9a-f]{12}$/);
  assert.match(started.version, /^\d+\.\d+\.\d+$/);
  const h = new Host({ name: "update-build", dir, entry }).spawn();
  try {
    await h.registered();
    appendFileSync(join(install, "host", "build.ts"), "\n// an install with other host code\n");
    assert.notEqual(buildOf(entry).build, started.build);
    h.client = await h.connect();
    const { build, release, version } = h.client.records.find((r) => r.t === "welcome").host;
    assert.deepEqual({ build, release, version }, started);
    h.artifact("update-build", { started });
  } finally {
    await h.stop();
  }
});

test("shutdown ends the host even when a client never closes its side", async () => {
  const h = await startHost({ name: "update-shutdown" });
  try {
    await h.client.waitFor(idle, 10_000);
    // A client that keeps its half of the socket open after the host's FIN.
    const reg = h.registry!;
    const raw = net.connect({ port: reg.port!, host: "127.0.0.1", allowHalfOpen: true });
    await new Promise<void>((r) => raw.once("connect", () => r()));
    raw.write(JSON.stringify({ t: "hello", v: 2, token: reg.token, client: "test" }) + "\n");
    raw.on("data", () => {});
    raw.on("end", () => {}); // and never end() back
    await sleep(300);
    const t0 = Date.now();
    await h.client.req("shutdown").catch(() => {});
    const code = await Promise.race([h.exited, sleep(5000).then(() => "still running")]);
    assert.notEqual(code, "still running", "the host exited");
    assert.ok(Date.now() - t0 < 3000, `exited in ${Date.now() - t0} ms`);
    assert.equal(h.registry?.pid, null);
    raw.destroy();
    h.artifact("update-shutdown", { exitedMs: Date.now() - t0 });
  } finally {
    await h.stop();
  }
});
