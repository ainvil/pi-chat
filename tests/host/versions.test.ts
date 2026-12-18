// Clients of another protocol version (protocol.md "Versions"): the host serves a client within one version of its
// own, and refuses one further away with a reason.
import { test } from "node:test";
import assert from "node:assert/strict";
import { connect } from "node:net";
import { once } from "node:events";
import { LineFramer } from "../../host/framing.ts";
import { PROTOCOL_VERSION as N } from "../../host/server.ts";
import { startHost } from "./harness.ts";

/** The host's first answer to a hello that says `v`, and whether the host then closed the connection. */
async function hello(port: number, token: string, v: number): Promise<{ first: any; closed: boolean }> {
  const s = connect(port, "127.0.0.1");
  const framer = new LineFramer();
  const lines: string[] = [];
  framer.onLine = (line) => lines.push(line);
  s.on("data", (d) => framer.push(d));
  let closed = false;
  s.on("close", () => (closed = true));
  await once(s, "connect");
  s.write(JSON.stringify({ t: "hello", v, token, client: "test" }) + "\n");
  for (let i = 0; i < 100 && !lines.length; i++) await new Promise((r) => setTimeout(r, 20));
  await new Promise((r) => setTimeout(r, 100));
  s.destroy();
  return { first: JSON.parse(lines[0]!), closed };
}

test("versions: a client one version older or newer connects, and one further away gets the reason it can't", async () => {
  const h = await startHost({ name: "versions" });
  try {
    const { port, token } = h.registry!;
    for (const v of [N - 1, N + 1]) {
      const { first, closed } = await hello(port!, token, v);
      assert.deepEqual([first.t, first.v, closed], ["welcome", N, false], `v ${v}`);
    }
    assert.deepEqual(await hello(port!, token, N - 2), { closed: true, first: { t: "refused", v: N,
      reason: `The client speaks protocol version ${N - 2}, and this host speaks version ${N}. Update pi-chat where the client runs.` } });
    assert.deepEqual(await hello(port!, token, N + 2), { closed: true, first: { t: "refused", v: N,
      reason: `The client speaks protocol version ${N + 2}, and this host speaks version ${N}. Update pi-chat where the host runs.` } });
    // After the refusals, the host still welcomes a client of its own version.
    assert.ok(await h.connect());
  } finally {
    await h.stop();
  }
});
