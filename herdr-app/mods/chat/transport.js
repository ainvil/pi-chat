// Why a WebSocket: a mod reload (an install) leaves the old build's objects to
// QuickJS's cycle collector, which can take hours, and a view's objects are full
// of cycles. A `net` socket lives until its object is collected (3 descriptors
// each); after about 80 the app can't open a file or connect, and every chat
// sticks at "Starting…". A WebSocket belongs to a runtime thread that `close()`
// ends at once, whatever becomes of its object. So a new build closes the links
// the builds before it left open (`retireOlderBuilds`), and a closed chat its own.

import { WebSocket } from "websocket";
import { Buffer } from "buffer";
import { message } from "./util.js";

const LINKS = Symbol.for("pi-chat.links");
const BUILDS = Symbol.for("pi-chat.builds");
const BUILD = (globalThis[BUILDS] = (globalThis[BUILDS] ?? 0) + 1);

function retireOlderBuilds(links) {
  for (const link of links) if (link.build < BUILD) link.close();
}

const closedByEitherSide = (e) => /closed/i.test(message(e));

// The host sends at most 4 messages before an ACK (protocol.md "Transport"). ACK on
// read, before the records are applied, so the next ones are already on their way.
const ACK = JSON.stringify({ t: "ack" });

/** A link to the host that the registry entry names. */
export async function openLink({ wsPort }) {
  const links = (globalThis[LINKS] ??= new Set());
  retireOlderBuilds(links);
  const ws = await WebSocket.connect(`ws://127.0.0.1:${wsPort}/`);
  let closed = false;
  const link = {
    kind: "websocket",
    build: BUILD,
    send: (rec) => ws.write(JSON.stringify(rec)),
    async next() {
      if (closed) return null;
      try {
        const m = await ws.read();
        // A lost ACK is a slot the host never gets back: start over on a new link instead.
        ws.write(ACK).catch(() => link.close());
        return (typeof m === "string" ? m : Buffer.from(m).toString("utf8")).split("\n");
      } catch (e) {
        if (closed || closedByEitherSide(e)) return null;
        throw e;
      }
    },
    close() {
      if (closed) return;
      closed = true;
      links.delete(link);
      ws.close().catch(() => {});
    },
  };
  links.add(link);
  return link;
}
