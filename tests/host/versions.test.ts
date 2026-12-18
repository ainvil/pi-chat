// Clients of another protocol version (protocol.md "Versions"): the host serves a client within one version of its
// own, and refuses one further away with a reason.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PROTOCOL_VERSION as N } from "../../host/server.ts";
import { startHost } from "./harness.ts";

test("versions: a client one version older or newer connects, and one further away gets the reason it can't", async () => {
  const h = await startHost({ name: "versions" });
  try {
    for (const v of [N - 1, N + 1]) {
      const c = await h.connect("test", { v });
      assert.equal(c.welcome?.v, N);
      assert.ok(c.state.phase, `a snapshot for v ${v}`);
    }
    await assert.rejects(h.connect("test", { v: N - 2 }),
      { message: `The client speaks protocol version ${N - 2}, and this host speaks version ${N}. Update pi-chat where the client runs.` });
    await assert.rejects(h.connect("test", { v: N + 2 }),
      { message: `The client speaks protocol version ${N + 2}, and this host speaks version ${N}. Update pi-chat where the host runs.` });
    // The host still serves the clients it took.
    assert.ok(await h.connect());
  } finally {
    await h.stop();
  }
});
