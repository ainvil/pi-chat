// The branch under the composer (ChatState.git): a real repo, changed the way
// an agent's bash or another terminal changes it, with and without a run.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startHost, idle, sleep, tempDir, Host } from "./harness.ts";
import type { ChatClient } from "../../host/client.ts";

const ID = ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "-c", "init.defaultBranch=main"];
const git = (cwd: string, ...args: string[]) => execFileSync("git", [...ID, ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const tmp = () => realpathSync(tempDir("pich-git-"));

function repo(dir: string): string {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q");
  writeFileSync(join(dir, "README.md"), "hello\n");
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "first");
  return dir;
}

const branchIs = (b: string) => (c: ChatClient) => c.state.git?.name === b && !c.state.git.detached;

async function turn(c: ChatClient, text: string): Promise<void> {
  const answers = c.items.filter((i: any) => i.kind === "assistant").length;
  await c.req("send", { text });
  await c.waitFor((x) => idle(x) && x.items.filter((i: any) => i.kind === "assistant").length > answers, 5000, `answer to ${text}`);
}

test("the branch follows switches made outside the chat: new, renamed, detached", async () => {
  const dir = tmp();
  const cwd = repo(join(dir, "cwd"));
  const h = await startHost({ name: "git-follow", cwd, dir });
  try {
    const c = h.client;
    await c.waitFor((x) => idle(x) && branchIs("main")(x), 10_000, "main at start");
    assert.deepEqual(c.state.git, { name: "main", detached: false });
    // No run: the watcher sees HEAD change.
    git(cwd, "checkout", "-qb", "feature/login");
    await c.waitFor(branchIs("feature/login"), 3000, "a new branch");
    git(cwd, "branch", "-m", "feature/sign-in");
    await c.waitFor(branchIs("feature/sign-in"), 3000, "a renamed branch");
    git(cwd, "checkout", "-q", "--detach");
    await c.waitFor((x) => x.state.git?.detached === true, 3000, "detached");
    assert.deepEqual(c.state.git, { name: git(cwd, "rev-parse", "--short", "HEAD"), detached: true });
    git(cwd, "checkout", "-q", "main");
    await c.waitFor(branchIs("main"), 3000, "back on main");
    assert.ok(!c.items.some((i: any) => i.kind === "notice" && i.level === "error"), "no error notices");
    h.artifact("git-follow");
  } finally {
    await h.stop();
  }
});

test("not a repo, then one; a linked worktree from a subfolder", async () => {
  const dir = tmp();
  const cwd = join(dir, "cwd");
  mkdirSync(cwd, { recursive: true });
  const h = await startHost({ name: "git-norepo", cwd, dir });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    await turn(c, "hello");
    assert.equal(c.state.git, null);
    // The agent runs `git init`: the next settle finds the repo, its branch unborn.
    git(cwd, "init", "-q");
    await turn(c, "init the repo");
    await c.waitFor(branchIs("main"), 3000, "a repo made during the chat");
    // From then on it's watched: a switch with no run.
    git(cwd, "checkout", "-qb", "next");
    await c.waitFor(branchIs("next"), 3000, "watched after git init");
    assert.ok(!c.items.some((i: any) => i.kind === "notice" && i.level === "error"), "no error notices");
    h.artifact("git-norepo");
  } finally {
    await h.stop();
  }

  // A linked worktree has its own HEAD under .git/worktrees/<name>; the chat runs in a subfolder.
  const main = repo(join(dir, "main"));
  const wt = join(dir, "wt");
  git(main, "worktree", "add", "-qb", "wt-branch", wt);
  mkdirSync(join(wt, "src"));
  const w = await startHost({ name: "git-worktree", cwd: join(wt, "src"), dir: tmp() });
  try {
    const c = w.client;
    await c.waitFor(branchIs("wt-branch"), 10_000, "the worktree's branch");
    git(wt, "checkout", "-qb", "wt-next");
    await c.waitFor(branchIs("wt-next"), 3000, "a switch inside the worktree");
    git(main, "checkout", "-qb", "main-next");
    await sleep(500);
    assert.equal(c.state.git.name, "wt-next", "the main checkout's switch isn't the worktree's");
    w.artifact("git-worktree");
  } finally {
    await w.stop();
  }
});

/** The folder that the host's process is in: what Herdr reports as the chat's folder, and gitview reads. */
function hostCwd(h: Host): string {
  const pid = h.proc.pid!;
  if (process.platform === "linux") return readlinkSync(`/proc/${pid}/cwd`);
  const out = execFileSync("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"], { encoding: "utf8" });
  return out.split("\n").find((l) => l.startsWith("n"))!.slice(1);
}

async function cwdIs(h: Host, want: string, what: string): Promise<void> {
  const t0 = Date.now();
  while (hostCwd(h) !== want) {
    if (Date.now() - t0 > 3000) assert.fail(`${what}: the host is in ${hostCwd(h)}, not ${want}`);
    await sleep(20);
  }
}

function editScenario(paths: Record<string, { tool: string; path: string }>) {
  return {
    prompts: [
      ...Object.entries(paths).map(([match, { tool, path }]) => ({
        match: `^${match}$`,
        steps: [
          { assistant: { tools: [{ name: tool, args: tool === "write" ? { path, content: "x\n" } : { path, edits: [{ oldText: "hello", newText: "hi" }] } }] } },
          { tool: { output: "ok", isError: match.startsWith("failed") } },
          { assistant: { text: `done ${match}` } },
        ],
      })),
    ],
    default: [{ assistant: { text: "ok" } }],
  };
}

test("the host follows the repo that the agent writes in, and comes back when that repo goes", async () => {
  const dir = tmp();
  const cwd = join(dir, "home");
  mkdirSync(cwd, { recursive: true });
  const one = repo(join(dir, "one"));
  mkdirSync(join(one, "src"));
  const two = repo(join(cwd, "two")); // under the chat's folder: the agent names it by a relative path
  const scenario = editScenario({
    "edit one": { tool: "edit", path: join(one, "src", "a.ts") },
    "failed edit two": { tool: "edit", path: "two/README.md" },
    "write two": { tool: "write", path: "@two/notes/new.md" }, // Pi drops the `@` that a model may put first
    "write outside": { tool: "write", path: join(dir, "loose.txt") },
  });
  mkdirSync(join(two, "notes"));
  git(one, "checkout", "-qb", "one-branch");
  const h = await startHost({ name: "git-follow-repo", cwd, dir, scenario });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    assert.equal(hostCwd(h), cwd);
    assert.equal(c.state.git, null);
    // An edit in a repo outside the chat's folder: the host moves to that repo's top, and shows its branch.
    await turn(c, "edit one");
    await cwdIs(h, one, "an edit in repo one");
    await c.waitFor(branchIs("one-branch"), 3000, "repo one's branch");
    // From there, the repo's own switches show.
    git(one, "checkout", "-qb", "one-next");
    await c.waitFor(branchIs("one-next"), 3000, "a switch in the followed repo");
    // A failed edit moves nothing.
    await turn(c, "failed edit two");
    await sleep(300);
    assert.equal(hostCwd(h), one, "a failed edit is not followed");
    // A relative path is the agent's: relative to the chat's folder, not to where the host is now.
    await turn(c, "write two");
    await cwdIs(h, two, "a write by a relative path");
    await c.waitFor(branchIs("main"), 3000, "repo two's branch");
    // A file outside any repo: the host stays where it is.
    await turn(c, "write outside");
    await sleep(300);
    assert.equal(hostCwd(h), two, "a file outside a repo is not followed");
    // The repo goes away while the chat is idle, as a worktree does once its work is done: the host goes home.
    rmSync(two, { recursive: true, force: true });
    await cwdIs(h, cwd, "the followed repo is gone");
    await c.waitFor((x) => x.state.git === null, 3000, "no branch at home");
    assert.ok(!c.items.some((i: any) => i.kind === "notice" && i.level === "error"), "no error notices");
    h.artifact("git-follow-repo");
  } finally {
    await h.stop();
  }

  // A restarted host on that session follows the session's last write into a repo that is still there:
  // repo one, since repo two is gone and the last write is outside any repo.
  const again = await new Host({ name: "git-follow-again", cwd, dir, scenario }).start();
  try {
    const c = again.client;
    await c.waitFor((x) => idle(x) && x.items.some((i: any) => i.kind === "tool"), 10_000, "history loaded");
    await cwdIs(again, one, "the last write into a repo that is still there");
    repo(two);
    mkdirSync(join(two, "notes"));
    await again.stop();
    const third = await new Host({ name: "git-follow-third", cwd, dir, scenario }).start();
    try {
      await third.client.waitFor((x) => idle(x) && x.items.some((i: any) => i.kind === "tool"), 10_000, "history loaded");
      await cwdIs(third, two, "the session's last write into a repo");
      await third.client.waitFor(branchIs("main"), 3000, "its branch after a restart");
      // A new session has written nothing yet: the host stays where it is.
      await third.client.req("new_session");
      await third.client.waitFor((x) => idle(x) && x.items.length === 0, 5000, "a new session");
      await sleep(300);
      assert.equal(hostCwd(third), two, "a session without writes keeps the folder");
    } finally {
      await third.stop();
    }
  } finally {
    await again.stop();
  }
});
