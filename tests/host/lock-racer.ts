// One contender in lock.test.ts for the session's lock (argv[2]). Each line on its stdin is an instant (ms): it waits
// until then, takes the lock, and prints the pid of the process that has it instead, or null if it got the lock itself.
// The line "release" lets go of the lock. It runs through all rounds, so a round needs no new processes, unlike one of claim-racer.ts.
import { createInterface } from "node:readline";
import { processStamp, releaseLock, takeLock } from "../../host/registry.ts";

const session = process.argv[2]!;
const me = { pid: process.pid, chat: `c-${process.pid}`, terminal: null, stamp: processStamp(process.pid) };
for await (const line of createInterface({ input: process.stdin })) {
  let holder: number | null = null;
  if (line === "release") releaseLock(session);
  else {
    const at = Number(line);
    while (Date.now() < at) {} // a busy wait, so that the contenders take the lock as close together as the machine lets them
    holder = takeLock(session, { ...me, startedAt: at })?.pid ?? null;
  }
  process.stdout.write(`${holder}\n`);
}
