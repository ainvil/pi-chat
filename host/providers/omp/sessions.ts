// Where omp keeps its sessions: <agent dir>/sessions/<project folder>/<time>_<id>.jsonl (omp's
// packages/utils/src/dirs.ts). The project folder's name is omp's own encoding of the cwd, so a session is
// found by its id, in any project folder, and a TUI's by the cwd in its header (the first line:
// {"type":"session","id","cwd",…}).
import { existsSync, openSync, readSync, closeSync, readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { homedir } from "node:os";
import { OS } from "../../platform.ts";

/**
 * omp's agent dir, as omp resolves it from the same environment: $PI_CODING_AGENT_DIR (omp reads Pi's variable
 * too, so where it is set the two share the dir), else ~/<$PI_CONFIG_DIR or .omp>/agent.
 */
export function ompAgentDir(env: NodeJS.ProcessEnv = process.env, home = env.HOME || homedir()): string {
  return env.PI_CODING_AGENT_DIR || join(home, env.PI_CONFIG_DIR || ".omp", "agent");
}

/** Its sessions: under the agent dir, or $XDG_DATA_HOME/omp/sessions on Linux and macOS once `omp config migrate` made $XDG_DATA_HOME/omp. */
export function ompSessionsDir(env: NodeJS.ProcessEnv = process.env): string {
  const xdg = !env.PI_CODING_AGENT_DIR && (OS === "linux" || OS === "darwin") && env.XDG_DATA_HOME ? join(env.XDG_DATA_HOME, "omp") : null;
  if (xdg && existsSync(xdg)) return join(xdg, "sessions");
  return join(ompAgentDir(env), "sessions");
}

/** The session id in a session file's name (`<time>_<id>.jsonl`), or the ref itself when it is a bare id. */
export function ompSessionIdOf(ref: string): string {
  return basename(ref).replace(/\.jsonl$/, "").replace(/^.*_/, "");
}

/** A session file's name: `<time>_<id>.jsonl`. */
export const isSessionFile = (path: string) => /^[^_]+_[^_]+\.jsonl$/.test(basename(path));

/** Every session file under the root: [path, mtime]. One folder deep, as omp keeps them. */
export function ompSessionFiles(root = ompSessionsDir()): { path: string; mtime: number }[] {
  const out: { path: string; mtime: number }[] = [];
  let folders: string[];
  try {
    folders = readdirSync(root);
  } catch {
    return out;
  }
  for (const f of folders) {
    let names: string[];
    try {
      names = readdirSync(join(root, f));
    } catch {
      continue;
    }
    for (const n of names) {
      if (!isSessionFile(n)) continue;
      try {
        out.push({ path: join(root, f, n), mtime: statSync(join(root, f, n)).mtimeMs });
      } catch {}
    }
  }
  return out;
}

/** The session files of these ids, in one walk of the sessions folder: an id with none on disk is left out. */
export function ompSessionPaths(ids: string[]): Map<string, string> {
  const want = new Set(ids);
  const out = new Map<string, string>();
  for (const s of ompSessionFiles()) {
    const id = ompSessionIdOf(s.path);
    if (want.has(id) && !out.has(id)) out.set(id, s.path);
  }
  return out;
}

/** A session file's header (its first line), null when it isn't one. */
export function ompHeader(file: string): { id: string | null; cwd: string | null } | null {
  let fd: number | null = null;
  try {
    fd = openSync(file, "r");
    const buf = Buffer.alloc(64 * 1024);
    const n = readSync(fd, buf, 0, buf.length, 0);
    const line = buf.subarray(0, n).toString("utf8").split("\n")[0] ?? "";
    const h = JSON.parse(line);
    if (h?.type !== "session") return null;
    return { id: typeof h.id === "string" ? h.id : null, cwd: typeof h.cwd === "string" ? h.cwd : null };
  } catch {
    return null;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}
