// Benchmark: how long a new chat's host takes to start, on fake-pi.
//   node tests/bench/new-chat-start.ts [runs=15]
// Prints the median [min-max] of the time from spawning the host to (a) it being registered (the chat mod can
// connect from then on) and (b) the chat being ready (a client connected, phase "idle"). The fake starts instantly, so
// this is the host's own cost; a real Pi's startup (MCP servers, login) comes on top. Run it on two checkouts to compare.
import { Host, startHost, idle } from "../host/harness.ts";

// When the host registered: Host.start() waits for it, then connects.
let registeredAt = 0;
const registered = Host.prototype.registered;
Host.prototype.registered = async function (this: Host, ...a: Parameters<Host["registered"]>) {
  await registered.apply(this, a);
  registeredAt = performance.now();
};

const RUNS = Number(process.argv[2] ?? 15);
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

const reg: number[] = [];
const ready: number[] = [];
for (let i = 0; i < RUNS; i++) {
  const t0 = performance.now();
  const h = await startHost({ name: `bench-${i}` });
  reg.push(registeredAt - t0);
  try {
    await h.client.waitFor(idle, 15_000);
    ready.push(performance.now() - t0);
  } finally {
    await h.stop();
  }
}
const f = (xs: number[]) => `${Math.round(median(xs))} [${Math.round(Math.min(...xs))}-${Math.round(Math.max(...xs))}]`;
console.log(`node ${process.version}, ${RUNS} runs (ms: median [min-max])`);
console.log(`registered ${f(reg).padEnd(14)} ready ${f(ready)}`);
