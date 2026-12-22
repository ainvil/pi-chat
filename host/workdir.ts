// The folder that the host's process is in: the top of the repo that the agent last
// wrote a file in. Herdr reports a terminal's folder from its foreground process,
// which for a chat's hidden terminal is the host, and gitview shows the repo of that
// folder. Pi keeps its own folder, the chat's; a path that the agent names is relative
// to that one. A file outside any repo leaves the host where it is, and a folder that
// is gone (a removed worktree) sends it back to the chat's folder.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { git } from "./git.ts";

async function repoTop(dir: string): Promise<string | null> {
  if (!existsSync(dir)) return null;
  return (await git(dir, ["rev-parse", "--show-toplevel"])) || null;
}

/** A path as Pi reads it (its resolveToCwd): `@` dropped, `~` expanded, relative to the chat's folder. */
export function agentPath(cwd: string, path: string): string {
  const p = path.startsWith("@") ? path.slice(1) : path;
  const t = p === "~" ? homedir() : p.startsWith("~/") ? homedir() + p.slice(1) : p;
  return resolve(cwd, t);
}

export class WorkDir {
  /** The chat's folder: Pi's, and where the host goes back to. */
  private home: string;
  private current: string;
  private onMove: (dir: string) => void;
  private log: (msg: string) => void;
  /** Goes up with each move or lookup: an older lookup that ends late changes nothing. */
  private seq = 0;

  constructor(home: string, onMove: (dir: string) => void, log: (msg: string) => void) {
    this.home = home;
    this.current = home;
    this.onMove = onMove;
    this.log = log;
  }

  /** The agent wrote `path` (as it named it): moves to that file's repo, if it is in one. */
  follow(path: string): Promise<void> {
    return this.followLast([path]);
  }

  /**
   * The files that a session wrote, oldest first: moves to the repo of the last one that is in one.
   * A session that wrote into no repo, or whose writes went with a compaction, leaves the host where it is.
   */
  async followLast(paths: string[]): Promise<void> {
    const seq = ++this.seq;
    // One lookup per folder, newest first.
    const newestFirst = [...new Set(paths.map((p) => dirname(agentPath(this.home, p))).reverse())];
    for (const dir of newestFirst) {
      const top = await repoTop(dir);
      if (seq !== this.seq) return;
      if (top) return this.move(top);
    }
    this.check();
  }

  /** Back home if the folder is gone. */
  check(): void {
    if (this.current !== this.home && !existsSync(this.current)) {
      this.seq++;
      this.move(this.home);
    }
  }

  private move(dir: string): void {
    if (dir === this.current) return;
    try {
      process.chdir(dir);
    } catch (e) {
      this.log(`could not move to ${dir}: ${e}`);
      return;
    }
    this.current = dir;
    this.onMove(dir);
  }
}
