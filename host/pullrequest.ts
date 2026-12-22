// The pull request of a chat, whose state Herdr shows as the chat's icon (terminal.ts).
// It is the one of the branch that git.ts reads, asked from GitHub through `gh`.
// On the repo's default branch, a detached HEAD or outside a repo, the chat keeps its last pull request:
// that is where a chat ends up once its branch or its worktree is gone.
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import type { GitState } from "./git.ts";

export type PullRequestState = "draft" | "open" | "queued" | "merged" | "closed";
/** The `id` is GitHub's node id, which finds the pull request without its repo. The host found it by the branch of the folder `dir`. */
export type PullRequest = { id: string; state: PullRequestState; dir: string };

const TIMEOUT_MS = 15_000;
const POLL_MS = 60_000;
/** For a branch without a pull request, or with a closed one, since somebody can open one outside the chat, and for a branch that gh couldn't look up. */
const SLOW_POLL_MS = 5 * POLL_MS;

const FIELDS = "id state isDraft isInMergeQueue";
const BY_BRANCH = `query($owner: String!, $repo: String!, $branch: String!) {
  viewer { login }
  repository(owner: $owner, name: $repo) {
    defaultBranchRef { name }
    pullRequests(headRefName: $branch, first: 20, orderBy: {field: CREATED_AT, direction: DESC}) {
      nodes { ${FIELDS} isCrossRepository headRepositoryOwner { login } }
    }
  }
}`;
const BY_ID = `query($id: ID!) { node(id: $id) { ... on PullRequest { ${FIELDS} } } }`;

type Node = { id: string; state: "OPEN" | "CLOSED" | "MERGED"; isDraft: boolean; isInMergeQueue: boolean };
type BranchNode = Node & { isCrossRepository: boolean; headRepositoryOwner: { login: string } | null };
type ByBranch = {
  viewer: { login: string };
  repository: { defaultBranchRef: { name: string } | null; pullRequests: { nodes: BranchNode[] } };
};

function toPullRequest(n: Node, dir: string): PullRequest {
  const state = n.state === "MERGED" ? "merged" : n.state === "CLOSED" ? "closed" : n.isInMergeQueue ? "queued" : n.isDraft ? "draft" : "open";
  return { id: n.id, state, dir };
}

export class PullRequestWatch {
  private command: string;
  private pollMs: number;
  private slowPollMs: number;
  private onChange: (p: PullRequest | null) => void;
  private log: (msg: string) => void;
  private last: PullRequest | null;
  private home: string;
  private cwd: string;
  private branch: string | null = null;
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  private again = false;
  private stopped = false;
  private lastError = "";

  /** The chat's folder is `home`, its pull request so far is `last`, and `command` is the gh program. */
  constructor(o: { home: string; last: PullRequest | null; command: string; pollMs?: number; onChange: (p: PullRequest | null) => void; log: (msg: string) => void }) {
    this.home = this.cwd = o.home;
    this.last = o.last;
    this.command = o.command;
    this.pollMs = o.pollMs ?? POLL_MS;
    this.slowPollMs = o.pollMs ?? SLOW_POLL_MS;
    this.onChange = o.onChange;
    this.log = o.log;
  }

  /** The chat works in `cwd`, on this branch. Asks GitHub, also if neither has changed. */
  look(cwd: string, git: GitState | null): void {
    this.cwd = cwd;
    this.branch = git && !git.detached ? git.name : null;
    this.refresh();
  }

  /** The chat shows another conversation: its last pull request was the other one's. */
  forget(): void {
    this.update(null);
    this.refresh();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }

  // Calls while one runs coalesce into one more, and the answer of the one that runs is dropped: it can be another branch's.
  private refresh(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.stopped) return;
    if (this.busy) {
      this.again = true;
      return;
    }
    this.busy = true;
    void this.read().then((wait) => {
      this.busy = false;
      if (this.again) {
        this.again = false;
        this.refresh();
      } else if (wait && !this.stopped) {
        this.timer = setTimeout(() => this.refresh(), wait);
        this.timer.unref();
      }
    });
  }

  /** One look. Returns the time until the next one, or null if only a run or another branch can change the answer. */
  private async read(): Promise<number | null> {
    const { cwd, branch } = this;
    let ofBranch = false;
    let failed = false;
    let fresh = false;
    if (branch !== null) {
      // Here gh fills in {owner} and {repo}: the repo that it takes for `gh pr` in this folder.
      const r = await this.ask<ByBranch>(cwd, BY_BRANCH, ["-F", "owner={owner}", "-F", "repo={repo}", "-f", `branch=${branch}`]);
      if (this.again) return null;
      failed = !r;
      if (r) {
        ofBranch = r.repository.defaultBranchRef?.name !== branch;
        if (ofBranch) {
          // A branch of the same name in somebody else's fork isn't this one.
          const own = r.repository.pullRequests.nodes.filter((n) => !n.isCrossRepository || n.headRepositoryOwner?.login === r.viewer.login);
          const found = own.find((n) => n.state === "OPEN") ?? own[0];
          // The host starts in the chat's folder, and comes back to it when the agent's worktree is gone (workdir.ts).
          // So that folder's branch says nothing about a pull request from another folder.
          const fallback = cwd === this.home && this.last !== null && this.last.dir !== cwd;
          fresh = !!found;
          if (found) this.update(toPullRequest(found, cwd));
          else if (!fallback) this.update(null);
        }
      }
    }
    // The last one is from another branch or folder, so ask for it by its id.
    if (!fresh && this.last && this.last.state !== "merged") {
      const r = await this.ask<{ node: Node | null }>(homedir(), BY_ID, ["-f", `id=${this.last.id}`]);
      if (this.again) return null;
      if (r?.node) this.update(toPullRequest(r.node, this.last.dir));
    }
    if (this.last && this.last.state !== "merged" && this.last.state !== "closed") return this.pollMs;
    if (failed || this.last?.state === "closed") return this.slowPollMs;
    return ofBranch && !this.last ? this.slowPollMs : null;
  }

  private update(p: PullRequest | null): void {
    if (p?.id === this.last?.id && p?.state === this.last?.state && p?.dir === this.last?.dir) return;
    this.last = p;
    if (!this.stopped) this.onChange(p);
  }

  /** The answer's data, or null if gh failed: it isn't there or has no login, the repo isn't on GitHub, or GitHub can't be reached. */
  private ask<T>(cwd: string, query: string, vars: string[]): Promise<T | null> {
    return new Promise((done) => {
      execFile(this.command, ["api", "graphql", "-f", `query=${query}`, ...vars], { cwd, timeout: TIMEOUT_MS }, (err, stdout, stderr) => {
        let data: T | null = null;
        let error = err ? stderr.trim() || err.message : "";
        if (!err) {
          try {
            data = JSON.parse(stdout).data;
          } catch (e) {
            error = String(e);
          }
        }
        // (The log gets a failure that repeats once.)
        if (error && error !== this.lastError) this.log(`pull request: ${error}`);
        this.lastError = error;
        done(data);
      });
    });
  }
}
