import { test } from "node:test";
import assert from "node:assert/strict";
import { PiProcess } from "../../host/providers/pi/rpc.ts";

// A stand-in for pi that closes its stdout first and exits with code 2.
// The command `background` runs in the background and keeps stderr open.
function standIn(background: string): PiProcess {
  const script = `exec 1>&-; (${background}) & exit 2`;
  return new PiProcess({ command: "sh", args: ["-c", script], cwd: process.cwd(), env: process.env });
}

test("rpc: the exit info holds a stderr line written after stdout closed and pi exited", async () => {
  const pi = standIn("sleep 0.1; echo 'Error: no model' >&2");
  const info = await pi.waitExit();
  assert.equal(info.code, 2);
  assert.equal(info.stderr, "Error: no model\n");
});

test("rpc: a grandchild that holds stderr open delays the exit info by at most the fallback", async (t) => {
  const pi = standIn("sleep 5");
  t.after(() => {
    try {
      process.kill(-pi.pid!, "SIGKILL");
    } catch {}
  });
  const started = Date.now();
  const info = await pi.waitExit();
  assert.equal(info.code, 2);
  assert.ok(Date.now() - started < 2000, `the exit info took ${Date.now() - started} ms`);
});
