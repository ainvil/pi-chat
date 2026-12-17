// One contender in lock.test.ts for the session's lock (argv[2]). Each line on its stdin is an instant (ms): it waits
// until then, takes the lock, and prints the pid of the process that has it instead, or null if it got the lock itself.
// The line "release" lets go of the lock.
import { createInterface } from "node:readline";
import { processStamp, releaseLock, takeLock } from "../../host/registry.ts";

const session = process.argv[2]!;
processStamp(process.pid); // takeLock needs it: read now, it is there at once in the race
for await (const line of createInterface({ input: process.stdin })) {
  let holder: number | null = null;
  if (line === "release") releaseLock(session);
  else {
    const at = Number(line);
    while (Date.now() < at) {} // a busy wait: the contenders take the lock within a millisecond or so of each other
    holder = takeLock(session, { chat: `c-${process.pid}`, terminal: null })?.pid ?? null;
  }
  process.stdout.write(`${holder}\n`);
}
