// The chat registry (<stateDir>/chats/<chat>.json) and the session lock
// (<sessionFile>.herdr-chat.lock).
import { mkdirSync, writeFileSync, renameSync, readFileSync, unlinkSync, chmodSync, linkSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { commandLine, startStamp } from "./process.ts";
import type { PullRequest } from "./pullrequest.ts";

export type RegistryEntry = {
  v: 1;
  chat: string;
  pid: number | null;
  /** JSONL over TCP (the CLI, tests, other hosts). */
  port: number | null;
  /** WebSocket, for the Herdr mod (protocol.md "Transport"). */
  wsPort: number | null;
  token: string;
  cwd: string;
  sessionFile: string | null;
  terminal: string | null;
  agentVersion: string | null;
  /** The release that the host runs (build.ts). The Mac loads the chat view of this release. Hosts from before the launcher don't write it. */
  release?: string;
  /** When the person last sent a message from this chat, in ms, or 0 if they haven't since the host started. For extension/pi-chat-subagents-processes.ts. */
  lastMessageAt?: number;
  /** The chat's pull request (pullrequest.ts), for the chat's next host. */
  pullRequest?: PullRequest | null;
  /** Whether Pi works on a run or compacts the conversation. If it did when the host ended, the chat's next host says that the run was interrupted. */
  working?: boolean;
};

export function registryPath(stateDir: string, chat: string): string {
  return join(stateDir, "chats", `${chat}.json`);
}

export function atomicWrite(path: string, text: string, mode = 0o600): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.${Date.now().toString(36)}.tmp`;
  writeFileSync(tmp, text, { mode });
  chmodSync(tmp, mode);
  renameSync(tmp, path);
}

export function writeRegistry(stateDir: string, entry: RegistryEntry): void {
  atomicWrite(registryPath(stateDir, entry.chat), JSON.stringify(entry, null, 2) + "\n");
}

export function readRegistry(stateDir: string, chat: string): RegistryEntry | null {
  try {
    return JSON.parse(readFileSync(registryPath(stateDir, chat), "utf8"));
  } catch {
    return null;
  }
}

/**
 * The `chat` is null when Pi has the session open outside a chat (extension/herdr-chat-lock.ts). The `terminal` is the
 * holder's, or null if it runs outside Herdr. The `stamp` is the holder's processStamp: null when `ps` couldn't say, and
 * absent in a lock that herdr-chat wrote before its 0.6.
 */
export type LockInfo = { pid: number; chat: string | null; terminal: string | null; startedAt: number; stamp?: string | null };

/**
 * The session's lock. Herdr-chat's host writes the same file, and its lock extension reads it as ours does. The name must
 * stay: if a machine has herdr-chat and pi-chat, neither may open a session that the other one has open.
 */
export function lockPath(sessionFile: string): string {
  return `${sessionFile}.herdr-chat.lock`;
}

export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Who `pid` is: its start time as `ps -o lstart` prints it (in UTC, so every caller prints the
 * same; to the second), which a pid reused by another process doesn't share. "gone": no such
 * process. null: `ps` couldn't say (it didn't run).
 */
export function processStamp(pid: number): string | "gone" | null {
  // This process's never changes: read once (claim.ts reads it at start, chat.ts for each session the chat opens).
  if (pid === process.pid) return (ownStamp ??= startStamp(pid));
  return startStamp(pid);
}
let ownStamp: string | "gone" | null | undefined;

/**
 * Whether the process `pid` that recorded `stamp` (its processStamp then) still runs: the pid is
 * alive and has that start time. No stamp recorded, or `ps` couldn't say: the pid alone decides.
 */
export function processRuns(pid: number, stamp: string | null | undefined): boolean {
  if (!Number.isInteger(pid) || pid <= 0 || !pidAlive(pid)) return false;
  if (!stamp) return true;
  const now = processStamp(pid);
  return now === null || now === stamp;
}

/** Whether `pid` runs `herdr-chat-host serve` for `chat` (its command line); false when `ps` can't say. */
function servesChat(pid: number, chat: string): boolean {
  const args = commandLine(pid) ?? [];
  const at = args.indexOf("--chat");
  return args.includes("serve") && at >= 0 && args[at + 1] === chat;
}

export function readLock(sessionFile: string): LockInfo | null {
  try {
    return JSON.parse(readFileSync(lockPath(sessionFile), "utf8"));
  } catch {
    return null;
  }
}

/**
 * Whether another live process holds the lock `l`, as a host of `chat` sees it: its pid runs, with the start time
 * the lock recorded (a host that died leaves its lock; its pid may go to another process). One of this
 * same chat counts too: a chat has one host (claim.ts), so a live one that isn't this process is
 * a second writer (the mod's orphan sweep ends it). This host didn't see its claim, because it's
 * in another state folder or somebody deleted it. If such a lock records no start time (`ps`
 * couldn't say), its pid must still run this chat's host (its command line).
 * Pi outside a chat asks with null.
 */
function heldByOther(l: LockInfo, chat: string | null): boolean {
  if (l.pid === process.pid || !processRuns(l.pid, l.stamp)) return false;
  return chat === null || l.chat !== chat || !!l.stamp || servesChat(l.pid, chat);
}

/** The session's lock if another live process holds it, as a host of `chat` sees it. Pi outside a chat asks with null. */
export function lockHolder(sessionFile: string, chat: string | null): LockInfo | null {
  const l = readLock(sessionFile);
  return l && heldByOther(l, chat) ? l : null;
}

/**
 * Takes the lock for this process, unless another live process holds it: returns that one's lock and leaves it in place.
 * Of several processes that take a lock at the same moment, exactly one gets it, if the file system has hard links.
 * Throws if this process can't write the lock: a chat must not open the session without it.
 */
export function takeLock(sessionFile: string, chat: string | null): LockInfo | null {
  const path = lockPath(sessionFile);
  const stamp = processStamp(process.pid);
  const terminal = process.env.HC_TERMINAL_ID ?? null;
  const info: LockInfo = { pid: process.pid, chat, terminal, startedAt: Date.now(), stamp: stamp === "gone" ? null : stamp };
  const mine = `${path}.${process.pid}.mine`;
  atomicWrite(mine, JSON.stringify(info) + "\n", 0o644);
  try {
    return linkLock(path, mine, chat);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).syscall !== "link") throw e;
    // The file system has no hard links. Without them, two processes that look at the same moment can both find the
    // lock free and take it.
    const other = lockHolder(sessionFile, chat);
    if (!other) renameSync(mine, path);
    return other;
  } finally {
    rmSync(mine, { force: true });
  }
}

/**
 * Links `mine`, this process's lock, to `path`. If another live process has its lock there, returns that one instead.
 *
 * A link fails if `path` exists, so only one process gets a free lock. A dead process's lock has to be replaced, and
 * deleting it first would let two processes through: the slower one would delete the lock that the faster one has just
 * linked. So a process first takes `<path>.next` in this same way, and only the one that has it may replace the lock.
 * It renames `.next` over the lock, which frees `.next` in the same step. A process that dies before that leaves a
 * `.next` that is a dead process's lock too.
 *
 * A chat's claim (claim.ts) is a folder of numbered files instead. The session's lock has to stay one file, since
 * herdr-chat reads and writes it too.
 */
function linkLock(path: string, mine: string, chat: string | null): LockInfo | null {
  const next = `${path}.next`;
  const until = Date.now() + 2000;
  for (;;) {
    try {
      linkSync(mine, path);
      return null;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    const found = readText(path);
    if (found === null) continue; // its process has just let go of it
    let l: LockInfo | null = null; // stays null if the file is empty, as it can be after the server has lost power
    try { l = JSON.parse(found); } catch {}
    if (l && heldByOther(l, chat)) return l;
    const other = linkLock(next, mine, chat);
    if (other) {
      // That process is replacing the lock, which takes it a moment. After that, the lock names the process that has it.
      if (Date.now() < until) continue;
      return other; // it's stuck: suspended, say
    }
    // It's still the lock found above. No other process can replace it now, because that takes `.next`. (Only
    // herdr-chat's host can: it overwrites a dead process's lock.) Asking again whether the lock's process runs
    // wouldn't do: that one can let go of the lock and end just before the answer, and a third process can take the
    // free lock.
    if (readText(path) === found) {
      renameSync(next, path);
      return null;
    }
    unlinkSync(next);
  }
}

/** The file's text, or null if there is no file. */
function readText(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

/** Removes the lock only if this process holds it. */
export function releaseLock(sessionFile: string, pid = process.pid): void {
  if (readLock(sessionFile)?.pid !== pid) return;
  try {
    unlinkSync(lockPath(sessionFile));
  } catch {}
}
