#!/usr/bin/env node
// fake-hc: the two commands of `hc` that the host calls.
// - `get <terminal> --json`, for the hand-off watch. A terminal is $FAKE_HC_DIR/<address>.json (its `hc get`
//   JSON, e.g. {"state":"live"}); a missing file is "no such terminal" (exit 3), as hc does.
// - `connect`, herdr-core's JSON-RPC on stdin and stdout, for the pane watch. The layout document is
//   $FAKE_HC_DIR/doc.json, and a subscriber gets an event each time that file changes.
import { readFileSync, readdirSync, watchFile } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const dir = process.env.FAKE_HC_DIR;
const argv = process.argv.slice(2);
const read = (name) => {
  try {
    return JSON.parse(readFileSync(join(dir, name), "utf8"));
  } catch {
    return null;
  }
};

if (dir && argv[0] === "get" && argv[1]) {
  const t = read(`${argv[1]}.json`);
  if (!t) {
    process.stdout.write(JSON.stringify({ error: { kind: "not_found", message: `no terminal "${argv[1]}"` } }) + "\n");
    process.exit(3);
  }
  process.stdout.write(JSON.stringify({ address: argv[1], ...t }) + "\n");
} else if (dir && argv[0] === "connect") {
  const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
  const event = () => send({ method: "event", params: { type: "doc", data: { name: "herdr-app" } } });
  const terminals = () => readdirSync(dir).filter((f) => /^t\d+\.json$/.test(f)).map((f) => ({ address: f.slice(0, -5), ...read(f) }));
  createInterface({ input: process.stdin })
    .on("line", (line) => {
      const { id, method, params } = JSON.parse(line);
      send({ id, result: method === "events.subscribe" ? { terminals: terminals() } : method === "doc.get" ? { value: read("doc.json") } : {} });
      if (method === "events.subscribe") watchFile(join(dir, "doc.json"), { interval: 50 }, event);
    })
    .on("close", () => process.exit(0));
} else {
  process.stderr.write("fake-hc: only `get <terminal> --json` and `connect`\n");
  process.exit(2);
}
