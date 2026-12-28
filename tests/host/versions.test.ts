// Clients of another protocol version (protocol.md "Versions"): the host refuses such a chat view with a reason, and serves
// the host of another chat, which may be of another release.
import { test } from "node:test";
import assert from "node:assert/strict";
import { connect } from "node:net";
import { once } from "node:events";
import { LineFramer } from "../../host/framing.ts";
import { PROTOCOL_VERSION as N } from "../../host/server.ts";
import { startHost } from "./harness.ts";

/** The host's first answer to a hello that says `v`, and whether the host then closed the connection. */
async function hello(port: number, token: string, v: number, client: string): Promise<{ first: any; closed: boolean }> {
  const s = connect(port, "127.0.0.1");
  const framer = new LineFramer();
  const lines: string[] = [];
  framer.onLine = (line) => lines.push(line);
  s.on("data", (d) => framer.push(d));
  let closed = false;
  s.on("close", () => (closed = true));
  await once(s, "connect");
  s.write(JSON.stringify({ t: "hello", v, token, client }) + "\n");
  for (let i = 0; i < 100 && !lines.length; i++) await new Promise((r) => setTimeout(r, 20));
  await new Promise((r) => setTimeout(r, 100));
  s.destroy();
  return { first: JSON.parse(lines[0]!), closed };
}

test("versions: the host refuses a chat view of any other version, and serves another chat's host", async () => {
  const h = await startHost({ name: "versions" });
  try {
    const { port, token } = h.registry!;
    for (const v of [N - 1, N + 1, N + 5]) {
      assert.deepEqual(await hello(port!, token, v, "mod"), { closed: true, first: { t: "refused", v: N,
        reason: `This chat's view speaks protocol version ${v} and its host version ${N}, so they are from different builds of pi-chat. Install pi-chat again, then restart the chat.` } });
      const { first, closed } = await hello(port!, token, v, "host");
      assert.deepEqual([first.t, first.v, closed], ["welcome", N, false], `a host that speaks ${v}`);
    }
    assert.ok(await h.connect("mod"), "a view of its own version");
  } finally {
    await h.stop();
  }
});
