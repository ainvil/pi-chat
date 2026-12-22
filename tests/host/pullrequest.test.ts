// The state of a chat's pull request as the name that the host reports to Herdr. The repos are real, and a stand-in
// for gh answers from a file that plays GitHub.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startHost, idle, sleep, tempDir, Host } from "./harness.ts";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "-c", "init.defaultBranch=main", ...args], { cwd, stdio: "ignore" });

type Pr = { id: string; branch: string; state: string; isDraft?: boolean; isInMergeQueue?: boolean; fork?: string };

/** A repo on `main` and a GitHub with these pull requests. The number of requests is `asked`, and `write(true)` makes gh fail. */
class GitHub {
  dir = realpathSync(tempDir("pich-pr-"));
  cwd = join(this.dir, "cwd");
  prs: Pr[] = []; // the newest first
  private file = join(this.dir, "github.json");
  private log = join(this.dir, "gh.log");
  private gh = join(this.dir, "gh");

  constructor(...prs: Pr[]) {
    mkdirSync(this.cwd);
    git(this.cwd, "init", "-q");
    git(this.cwd, "commit", "-q", "--allow-empty", "-m", "first");
    writeFileSync(this.gh, `#!${process.execPath}
const fs = require("fs");
const args = process.argv.slice(2);
const value = (name) => args.find((a) => a.startsWith(name + "="))?.slice(name.length + 1);
fs.appendFileSync(${JSON.stringify(this.log)}, (value("branch") ?? value("id")) + "\\n");
const { broken, prs } = JSON.parse(fs.readFileSync(${JSON.stringify(this.file)}, "utf8"));
if (broken) { console.error("gh: no login"); process.exit(4); }
const node = (p) => ({ id: p.id, state: p.state, isDraft: !!p.isDraft, isInMergeQueue: !!p.isInMergeQueue, isCrossRepository: !!p.fork, headRepositoryOwner: { login: p.fork ?? "org" } });
const data = value("id")
  ? { node: prs.filter((p) => p.id === value("id")).map(node)[0] ?? null }
  : { viewer: { login: "me" }, repository: { defaultBranchRef: { name: "main" }, pullRequests: { nodes: prs.filter((p) => p.branch === value("branch")).map(node) } } };
console.log(JSON.stringify({ data }));
`, { mode: 0o755 });
    this.set(...prs);
  }

  set(...prs: Pr[]): void {
    this.prs = prs;
    this.write(false);
  }

  write(broken: boolean): void {
    writeFileSync(this.file, JSON.stringify({ broken, prs: this.prs }));
  }

  get asked(): number {
    return existsSync(this.log) ? readFileSync(this.log, "utf8").split("\n").length - 1 : 0;
  }

  /** The host asks again every `pollMs`; by default no test waits for it. */
  host(pollMs = 600_000, scenario?: object): Promise<Host> {
    return startHost({ name: "pr", scenario, dir: this.dir, cwd: this.cwd, env: { HERDR_CHAT_GH: this.gh, HERDR_CHAT_PR_POLL_MS: String(pollMs) } });
  }
}

async function shows(h: Host, app: string): Promise<void> {
  const t0 = Date.now();
  while (h.app !== app) {
    if (Date.now() - t0 > 5000) throw new Error(`the host reports ${h.app}, never ${app}`);
    await sleep(20);
  }
}

/** Waits until the host has asked GitHub again, and has had the time to report the answer. */
async function askedAgain(gh: GitHub, change: () => unknown): Promise<void> {
  const before = gh.asked;
  await change();
  const t0 = Date.now();
  while (gh.asked === before) {
    if (Date.now() - t0 > 5000) throw new Error("the host never asked again");
    await sleep(20);
  }
  await sleep(300);
}

const open: Pr = { id: "PR_1", branch: "work", state: "OPEN" };

test("each state has its name, and Herdr gets it without a run", async () => {
  const gh = new GitHub({ ...open, isDraft: true });
  git(gh.cwd, "checkout", "-qb", "work");
  const h = await gh.host(50);
  try {
    await h.client.waitFor(idle, 10_000);
    await shows(h, "pi-pr-draft");
    gh.set(open);
    await shows(h, "pi-pr-open");
    gh.set({ ...open, isInMergeQueue: true });
    await shows(h, "pi-pr-queued");
    gh.set({ ...open, state: "CLOSED" });
    await shows(h, "pi-pr-closed");
    gh.set(open);
    await shows(h, "pi-pr-open");
    assert.ok(h.statuses.every((s) => s === "idle"), `only the name changed: ${h.statuses}`);
    gh.set({ ...open, state: "MERGED" });
    await shows(h, "pi-pr-merged");
    await sleep(200);
    const asked = gh.asked;
    await sleep(300);
    assert.equal(gh.asked, asked, "a merged pull request isn't asked for again");
  } finally {
    await h.stop();
  }
});

test("a run that ends asks again, and the name goes out with the state of the run", async () => {
  const gh = new GitHub();
  git(gh.cwd, "checkout", "-qb", "work");
  const h = await gh.host();
  try {
    await h.client.waitFor(idle, 10_000);
    while (!gh.asked) await sleep(20);
    assert.equal(h.app, "pi");
    gh.set(open); // as the agent does during its run
    await h.client.req("send", { text: "open a pull request" });
    await shows(h, "pi-pr-open");
    await h.waitStatus(/^done$/);
  } finally {
    await h.stop();
  }
});

test("the branch and its worktree are gone: the chat follows its pull request, also after a restart of the host", async () => {
  const gh = new GitHub(open);
  git(gh.cwd, "checkout", "-qb", "work");
  let h = await gh.host(50);
  try {
    await h.client.waitFor(idle, 10_000);
    await shows(h, "pi-pr-open");
    git(gh.cwd, "checkout", "-q", "main");
    git(gh.cwd, "branch", "-D", "work");
    await h.client.waitFor((c) => c.state.git?.name === "main", 3000, "back on main");
    gh.set({ ...open, isInMergeQueue: true });
    await shows(h, "pi-pr-queued");
    await h.stop();

    h = await gh.host(50);
    assert.equal(h.registry?.pullRequest?.state, "queued");
    await shows(h, "pi-pr-queued");
    gh.set({ ...open, state: "MERGED" });
    await shows(h, "pi-pr-merged");
    rmSync(join(gh.cwd, ".git"), { recursive: true });
    await h.client.req("send", { text: "clean up" });
    await h.waitStatus(/^done$/);
    assert.equal(h.app, "pi-pr-merged");
  } finally {
    await h.stop();
  }
});

test("another branch without a pull request, or another session, starts with Pi's icon", async () => {
  const gh = new GitHub({ ...open, state: "MERGED" });
  git(gh.cwd, "checkout", "-qb", "work");
  const h = await gh.host();
  try {
    await h.client.waitFor(idle, 10_000);
    await shows(h, "pi-pr-merged");
    git(gh.cwd, "checkout", "-qb", "next");
    await shows(h, "pi");
    git(gh.cwd, "checkout", "-q", "work");
    await shows(h, "pi-pr-merged");
    git(gh.cwd, "checkout", "-q", "main");
    await h.client.waitFor((c) => c.state.git?.name === "main", 3000, "back on main");
    await h.client.req("send", { text: "what's next?" });
    await h.waitStatus(/^done$/);
    assert.equal(h.app, "pi-pr-merged");
    await h.client.req("new_session", {});
    await shows(h, "pi");
    assert.equal(h.registry?.pullRequest, null);
  } finally {
    await h.stop();
  }
});

test("the chat's folder is on a branch without a pull request: a merged worktree's pull request stays, also after a restart", async () => {
  const gh = new GitHub(open);
  git(gh.cwd, "checkout", "-qb", "other");
  const tree = join(gh.dir, "tree");
  git(gh.cwd, "worktree", "add", "-q", "-b", "work", tree);
  const scenario = {
    default: [
      { assistant: { tools: [{ name: "write", args: { path: join(tree, "a.txt"), content: "a" } }] } },
      { tool: { output: "ok" } },
      { assistant: { text: "Done." } },
    ],
  };
  let h = await gh.host(50, scenario);
  try {
    await h.client.waitFor(idle, 10_000);
    await h.client.req("send", { text: "write a file in the worktree" });
    await shows(h, "pi-pr-open");
    git(gh.cwd, "worktree", "remove", "--force", tree);
    await h.client.waitFor((c) => c.state.git?.name === "other", 5000, "back in the chat's folder");
    gh.set({ ...open, state: "MERGED" });
    await shows(h, "pi-pr-merged");
    await h.stop();
    h = await gh.host(50, scenario);
    await h.client.waitFor(idle, 10_000);
    await askedAgain(gh, () => git(gh.cwd, "checkout", "-qb", "another"));
    assert.equal(h.app, "pi-pr-merged");
  } finally {
    await h.stop();
  }
});

test("pull requests that aren't the chat's: from the default branch, and from a branch of the same name in a fork", async () => {
  const gh = new GitHub({ id: "PR_3", branch: "work", state: "OPEN", fork: "stranger" }, { id: "PR_2", branch: "main", state: "MERGED" });
  const h = await gh.host();
  try {
    await h.client.waitFor(idle, 10_000);
    await askedAgain(gh, () => git(gh.cwd, "checkout", "-qb", "work"));
    assert.ok(!h.screen.includes("pi-pr-"), "Pi's icon all along");
    // The user's own fork counts, and an open pull request goes before a newer closed one.
    gh.set({ ...open, id: "PR_5", state: "CLOSED" }, { ...open, id: "PR_4", fork: "me" }, ...gh.prs);
    await h.client.req("send", { text: "go on" });
    await shows(h, "pi-pr-open");
    assert.equal(h.registry?.pullRequest?.id, "PR_4");
  } finally {
    await h.stop();
  }
});

test("gh fails: the icon stays as it was, and comes up to date once gh answers again", async () => {
  const gh = new GitHub(open);
  git(gh.cwd, "checkout", "-qb", "work");
  gh.write(true);
  const h = await gh.host(50);
  try {
    await h.client.waitFor(idle, 10_000);
    await askedAgain(gh, () => {});
    assert.equal(h.app, "pi");
    gh.write(false);
    await shows(h, "pi-pr-open");
    gh.write(true);
    await askedAgain(gh, () => {});
    assert.equal(h.app, "pi-pr-open");
    gh.set({ ...open, state: "MERGED" });
    await shows(h, "pi-pr-merged");
    const log = readFileSync(join(h.stateDir, "logs", `${h.chat}.log`), "utf8");
    assert.equal(log.match(/pull request: gh: no login/g)?.length, 2, "one line in the log for each time that gh began to fail");
  } finally {
    await h.stop();
  }
});
