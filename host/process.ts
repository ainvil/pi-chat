// Processes, as the host reads and stops them: `ps` and process groups.
import { execFile, spawnSync } from "node:child_process";

/** A program's name, for telling an agent's process: its path's last part, without a script's extension (`…/cli.js` → `cli`). */
export const programName = (p: string) => p.replace(/^.*\//, "").replace(/\.[mc]?[jt]s$/, "");

/** Whether the process group that `pid` leads (a child spawned detached) still runs anything. */
export function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Signals that group; one that is gone is fine. */
export function killGroup(pid: number, sig: NodeJS.Signals): void {
  try {
    process.kill(-pid, sig);
  } catch {}
}

/** Who `pid` is: its start time, which a reused pid doesn't share. "gone": no such process; null: couldn't say. */
export function startStamp(pid: number): string | "gone" | null {
  const r = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", timeout: 5000, env: { ...process.env, LC_ALL: "C", TZ: "UTC" } });
  if (r.error || r.status === null) return null;
  const out = r.stdout.trim();
  return out || (r.status !== 0 ? "gone" : null);
}

/** The process's command line, split at spaces, or null when it can't be read (or it's gone). */
export function commandLine(pid: number): string[] | null {
  const r = spawnSync("ps", ["-o", "args=", "-p", String(pid)], { encoding: "utf8", timeout: 5000 });
  return r.status === 0 ? r.stdout.trim().split(/\s+/).filter(Boolean) : null;
}

/**
 * Every process's command line followed by its environment, as one line each.
 * The `ps` command shows the environment of the user's own processes only.
 * Rejects when the processes can't be read.
 */
export function commandLinesWithEnv(): Promise<{ pid: number; line: string }[]> {
  // Linux's ps takes BSD's `e` for the environment; macOS's ps takes `-E`.
  const args = process.platform === "darwin" ? ["-Aww", "-E", "-o", "pid=,command="] : ["axeww", "-o", "pid=,args="];
  return new Promise((resolve, reject) => {
    execFile("ps", args, { timeout: 5000, maxBuffer: 64 * 1024 * 1024 }, (err, stdout) => {
      if (err) return reject(err);
      const out: { pid: number; line: string }[] = [];
      for (const line of String(stdout).split("\n")) {
        const m = /^\s*(\d+)\s+(.*)$/.exec(line);
        if (m) out.push({ pid: Number(m[1]), line: m[2]! });
      }
      resolve(out);
    });
  });
}

/** Whether `line` holds `word` with whitespace or the line's ends on both sides. */
export function hasWord(line: string, word: string): boolean {
  for (let i = line.indexOf(word); i >= 0; i = line.indexOf(word, i + 1)) {
    const before = i === 0 || /\s/.test(line[i - 1]!);
    const after = i + word.length === line.length || /\s/.test(line[i + word.length]!);
    if (before && after) return true;
  }
  return false;
}

/** An argv that runs `command args` with `env` set (the hand-off's TUI): `env K=V …` (unwrapEnv reads it back). */
export function withEnv(env: Record<string, string>, command: string, args: string[]): string[] {
  const kv = Object.entries(env).map(([k, v]) => `${k}=${v}`);
  return [...(kv.length ? ["env", ...kv] : []), command, ...args];
}

/** What a withEnv argv sets and runs: its env and the rest (the plain argv, when it set none). */
export function unwrapEnv(argv: string[]): { env: Record<string, string>; argv: string[] } {
  const env: Record<string, string> = {};
  let i = 0;
  if (argv[0] === "env") for (i = 1; i < argv.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(argv[i]!); i++) {
    const j = argv[i]!.indexOf("=");
    env[argv[i]!.slice(0, j)] = argv[i]!.slice(j + 1);
  }
  return { env, argv: argv.slice(i) };
}
