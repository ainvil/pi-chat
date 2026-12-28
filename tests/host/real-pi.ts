// Starts a chat with the real pi, for the tests that need it: real-pi.test.ts and real-extensions.test.ts.
// A scripted model answers (tests/real-pi/scripted-model.ts), so these tests need neither a login nor the network.
// CI installs the version of pi that tests/real-pi/package.json names.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Host, ROOT, type HostOptions } from "./harness.ts";

export const PI = process.env.PI_BIN ?? "pi";
export const agentDir = (dir: string) => join(dir, "home", ".pi", "agent");
/** Pi gets a home of its own in the test's folder, so it doesn't see the user's settings, extensions and sessions. */
export const piEnv = (dir: string) => ({ HOME: join(dir, "home"), PI_CODING_AGENT_DIR: agentDir(dir), PI_CODING_AGENT_SESSION_DIR: "", PI_OFFLINE: "1" });

/** Why a test that needs pi can't run here, or false if it can. In CI, the tests run anyway, and fail. */
export function piMissing(): string | false {
  if (process.env.CI) return false;
  const version = spawnSync(PI, ["--version"], { env: { ...process.env, ...piEnv(tmpdir()) }, encoding: "utf8" });
  return version.status === 0 ? false : `pi doesn't run here: ${version.error?.message ?? version.stderr.trim()}`;
}

export const extension = (...path: string[]) => ["-e", join(ROOT, ...path)];
export const PI_ARGS = [...extension("tests", "real-pi", "scripted-model.ts"), ...extension("tests", "real-pi", "extension.ts"), "--provider", "fake", "--model", "scripted"];

/** Starts a chat with the real pi, and waits for pi. Pi's agent directory holds these `files`, named by their path in it. */
export async function start(name: string, files: Record<string, string> = {}, opts: Partial<HostOptions> = {}): Promise<Host> {
  const h = new Host({ name: `real-${name}`, pi: PI, piArgs: [...PI_ARGS, "--thinking", "off"], ...opts });
  h.opts.env = { ...piEnv(h.dir), ...opts.env };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(agentDir(h.dir), path)), { recursive: true });
    writeFileSync(join(agentDir(h.dir), path), text);
  }
  await h.start();
  await h.client.waitFor((x) => x.state.phase !== "starting", 30_000, "pi's start");
  assert.equal(h.client.state.error, null);
  return h;
}
