// Streaming benchmark: one long markdown answer through the real host on fake-claude.
//   node tests/bench/streaming.ts [runs=3] [paragraphs=60]
//   BENCH_DELTAS=1 asks the host for streaming deltas (the mod always does).
//   HERDR_CHAT_TEST_HOST=dist/herdr-chat-X/host/main.js node tests/bench/streaming.ts   (the built host)
// Prints, per run and as medians: patches received, bytes of patch JSON, wire bytes / answer bytes,
// the host's CPU time (from /proc, Linux) and peak RSS while the answer streams.
import { readFileSync } from "node:fs";
import { idle } from "../host/harness.ts";
import { startClaude } from "../fake-claude/host.ts";

const RUNS = Number(process.argv[2] ?? 3);
const PARAS = Number(process.argv[3] ?? 60);

function answer(n: number): string {
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    if (i % 10 === 0) out.push(`## Section ${i / 10 + 1}\n`);
    out.push(`Paragraph ${i}: the history of computing runs from **looms** to _lambda calculus_ and on to \`silicon\`, with many words to fill a line and make the renderer work.\n`);
    if (i % 7 === 3) out.push("- first point\n- second point\n- third point\n");
    if (i % 10 === 5) out.push("| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |\n");
    if (i % 10 === 8) out.push("```ts\nexport function f(x: number): number {\n  return x * 2;\n}\n```\n");
  }
  return out.join("\n");
}

/** utime + stime of a process in ms (Linux), and its current RSS in kB. */
function proc(pid: number): { cpuMs: number; rssKb: number } {
  const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
  const f = stat.slice(stat.lastIndexOf(")") + 2).split(" "); // fields after "(comm) "
  const cpuMs = (Number(f[11]) + Number(f[12])) * 10; // utime, stime in 1/100 s
  const m = /VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, "utf8"));
  return { cpuMs, rssKb: Number(m?.[1] ?? 0) };
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
const text = answer(PARAS);
const rows: Record<string, number>[] = [];

for (let i = 0; i < RUNS; i++) {
  const h = await startClaude({
    name: `bench-stream-${i}`, speed: 1,
    scenario: { turns: [{ match: "long", steps: [{ text }] }] },
    args: ["--model", "haiku"],
  });
  try {
    const c = process.env.BENCH_DELTAS === "1" ? await h.connect("test", { deltas: true }) : h.client;
    await c.waitFor(idle, 15_000, "started");
    const pid = h.proc.pid!;
    const base = c.records.length;
    const cpu0 = proc(pid).cpuMs;
    let peak = 0;
    const timer = setInterval(() => { try { peak = Math.max(peak, proc(pid).rssKb); } catch {} }, 100);
    await c.req("send", { text: "long please" });
    await c.waitFor((cl: any) => cl.state.phase === "idle" && cl.records.length > base + 2, 120_000, "answer done");
    await new Promise((r) => setTimeout(r, 300));
    clearInterval(timer);
    const patches = c.records.slice(base).filter((r: any) => r.t === "patch");
    const bytes = patches.reduce((a: number, r: any) => a + JSON.stringify(r).length, 0);
    rows.push({ patches: patches.length, bytes, ratio: bytes / text.length, cpuMs: proc(pid).cpuMs - cpu0, peakRssMb: peak / 1024 });
  } finally {
    await h.stop();
  }
}

console.log(`node ${process.version}, host ${process.env.HERDR_CHAT_TEST_HOST ?? "host/main.ts"}, answer ${text.length} chars, ${RUNS} runs`);
for (const r of rows) console.log(JSON.stringify(r, (_k, v) => (typeof v === "number" ? Math.round(v * 10) / 10 : v)));
const med = (k: string) => Math.round(median(rows.map((r) => r[k]!)) * 10) / 10;
console.log(`median: patches ${med("patches")}, patch bytes ${med("bytes")} (x${med("ratio")} of the answer), host cpu ${med("cpuMs")} ms, peak rss ${med("peakRssMb")} MB`);
