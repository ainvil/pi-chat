// The command `npm test` loads this file into the test runner and into each test file's process.
// A timer, a server or a child process that a test left behind keeps its file's process alive, and
// the run waits for that process. This ends it 10 seconds after the file's last test, which leaves
// time for the file's own clean-up, and fails the file. The timer doesn't keep the process alive itself.
// Node's `--test-force-exit` ends the processes too, but it can lose the last results, and with them
// the name of a test that failed: https://github.com/nodejs/node/issues/64833
import { after } from "node:test";

const realSetTimeout = setTimeout; // (a stuck test may leave the clock mocked)

function end(): void {
  console.error(`${process.argv[1]}: something that a test left behind kept this file's process alive`);
  process.exit(1); // (Node hasn't set the exit code of a failed test yet)
}

// (Node sets the variable in a test file's process, not in the runner)
if (process.env.NODE_TEST_CONTEXT) after(() => void realSetTimeout(end, 10_000).unref());
