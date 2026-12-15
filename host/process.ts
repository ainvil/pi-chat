// Processes, as the host reads, starts and stops them: ps, pgrep and lsof with process groups on macOS
// and Linux; Win32_Process through PowerShell, taskkill and resolved commands on Windows (winproc.ts).
// One backend, chosen once by platform.ts IS_WIN: callers never ask which OS it is.
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import type { ChildProcess, ExecFileOptions, ExecFileSyncOptions, SpawnOptions } from "node:child_process";
import { IS_WIN } from "./platform.ts";
import { splitCommandLine, winKillTree, winProcesses, winProcessesAsync, winResolveCommand } from "./winproc.ts";

/** A program's name, for telling an agent's process: its path's last part, without a script's extension (`…/cli.js` → `cli`). */
// Windows: paths with backslashes and programs with .exe (`C:\…\claude.exe` → claude).
export const programName = (p: string) => p.replace(/^.*[\\/]/, "").replace(/\.([mc]?[jt]s|exe|cmd)$/i, "");
/** A process's command line, as arguments (`ps` splits at spaces; Windows as its C runtime does). */
export type CmdLine = { pid: number; args: string[] };

type Backend = {
  resolve(command: string, args: string[]): { command: string; args: string[] };
  /** Whether a child gets a process group of its own (detached), for groupAlive and killGroup. */
  ownGroup: boolean;
  groupAlive(pid: number): boolean;
  killGroup(pid: number, sig: NodeJS.Signals): void;
  stamp(pid: number): string | "gone" | null;
  commandLine(pid: number): string[] | null;
  commandLines(): Promise<CmdLine[]>;
  /** An argv that runs `command args` with `env` set (the hand-off's TUI): `env K=V …` where there's an env program. */
  withEnv(env: Record<string, string>, command: string, args: string[]): string[];
};

const posix: Backend = {
  resolve: (command, args) => ({ command, args }),
  ownGroup: true,
  groupAlive(pid) {
    try {
      process.kill(-pid, 0);
      return true;
    } catch {
      return false;
    }
  },
  killGroup(pid, sig) {
    try {
      process.kill(-pid, sig);
    } catch {}
  },
  // `ps -o lstart` in UTC, so every caller prints the same (to the second).
  stamp(pid) {
    const r = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", timeout: 5000, env: { ...process.env, LC_ALL: "C", TZ: "UTC" } });
    if (r.error || r.status === null) return null;
    const out = r.stdout.trim();
    return out || (r.status !== 0 ? "gone" : null);
  },
  commandLine(pid) {
    const r = spawnSync("ps", ["-o", "args=", "-p", String(pid)], { encoding: "utf8", timeout: 5000 });
    return r.status === 0 ? r.stdout.trim().split(/\s+/).filter(Boolean) : null;
  },
  commandLines() {
    return new Promise((resolve, reject) => {
      execFile("ps", ["-Ao", "pid=,args="], { timeout: 5000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
        if (err) return reject(err);
        const out: CmdLine[] = [];
        for (const line of String(stdout).split("\n")) {
          const m = /^\s*(\d+)\s+(.*)$/.exec(line);
          if (m) out.push({ pid: Number(m[1]), args: m[2]!.split(/\s+/) });
        }
        resolve(out);
      });
    });
  },
  withEnv(env, command, args) {
    const kv = Object.entries(env).map(([k, v]) => `${k}=${v}`);
    return [...(kv.length ? ["env", ...kv] : []), command, ...args];
  },
};

// Windows has no env program: node sets the variables and runs the command in the same console (unwrapEnv reads it back).
const ENV_SCRIPT = "const a = process.argv.slice(1); const env = { ...process.env }; let i = 0;"
  + " for (; i < a.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(a[i]); i++) { const j = a[i].indexOf('='); env[a[i].slice(0, j)] = a[i].slice(j + 1); }"
  + " require('child_process').spawn(a[i], a.slice(i + 1), { stdio: 'inherit', env }).on('exit', (c) => process.exit(c ?? 1));";

const win: Backend = {
  resolve: winResolveCommand,
  // No process groups: a child is its own tree, ended with taskkill /T (a signal there ends only the one process).
  ownGroup: false,
  groupAlive(pid) {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  },
  killGroup: (pid) => winKillTree(pid),
  // The creation time Win32_Process keeps (ms since the epoch, UTC).
  stamp(pid) {
    try {
      const [p] = winProcesses(pid);
      return p ? (p.start === null ? null : `win:${p.start}`) : "gone";
    } catch {
      return null;
    }
  },
  commandLine(pid) {
    try {
      const [p] = winProcesses(pid);
      return p ? splitCommandLine(p.cmdline) : null;
    } catch {
      return null;
    }
  },
  commandLines: () => winProcessesAsync().then((procs) => procs.map((p) => ({ pid: p.pid, args: splitCommandLine(p.cmdline) }))),
  withEnv(env, command, args) {
    const kv = Object.entries(env).map(([k, v]) => `${k}=${v}`);
    return kv.length ? [process.execPath, "-e", ENV_SCRIPT, ...kv, command, ...args] : [command, ...args];
  },
};

const os = IS_WIN ? win : posix;

/** A command as this OS starts it without a shell (Windows: npm's .cmd shims and scripts through node). Throws for a .cmd it can't run. */
export const resolveCommand = (command: string, args: string[]) => os.resolve(command, args);
/** spawn, with the command resolved. `ownGroup: true` gives it a process group of its own where there are any. */
export function spawnResolved(command: string, args: string[], opts: SpawnOptions & { ownGroup?: boolean } = {}): ChildProcess {
  const { ownGroup, ...rest } = opts;
  const run = os.resolve(command, args);
  return spawn(run.command, run.args, { ...rest, ...(ownGroup ? { detached: os.ownGroup } : {}) });
}
/** execFile, with the command resolved. */
export function execFileResolved(command: string, args: string[], opts: ExecFileOptions, cb: (err: Error | null, stdout: string, stderr: string) => void): void {
  const run = os.resolve(command, args);
  execFile(run.command, run.args, { ...opts, encoding: "utf8" }, (err, stdout, stderr) => cb(err, String(stdout), String(stderr)));
}
/** execFileSync, with the command resolved. */
export function execFileSyncResolved(command: string, args: string[], opts: ExecFileSyncOptions): void {
  const run = os.resolve(command, args);
  execFileSync(run.command, run.args, opts);
}
/** Whether the group of a child spawned with ownGroup (its pid) still runs anything. */
export const groupAlive = (pid: number) => os.groupAlive(pid);
/** Signals that group (Windows: ends the child's tree). */
export const killGroup = (pid: number, sig: NodeJS.Signals) => os.killGroup(pid, sig);
/** Who `pid` is: its start time, which a reused pid doesn't share. "gone": no such process; null: couldn't say. */
export const startStamp = (pid: number) => os.stamp(pid);
/** The process's command line, or null when it can't be read (or it's gone). */
export const commandLine = (pid: number) => os.commandLine(pid);
/** Every process's command line. Rejects when they can't be read. */
export const commandLines = () => os.commandLines();
/** An argv that runs `command args` with `env` set (unwrapEnv reads it back). */
export const withEnv = (env: Record<string, string>, command: string, args: string[]) => os.withEnv(env, command, args);

/** What a withEnv argv sets and runs: its env and the rest (the plain argv, when it set none). */
export function unwrapEnv(argv: string[]): { env: Record<string, string>; argv: string[] } {
  let i = 0;
  if (argv[0] === "env") i = 1;
  else if (argv[1] === "-e" && argv[2] === ENV_SCRIPT) i = 3;
  const env: Record<string, string> = {};
  if (i) for (; i < argv.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(argv[i]!); i++) {
    const j = argv[i]!.indexOf("=");
    env[argv[i]!.slice(0, j)] = argv[i]!.slice(j + 1);
  }
  return { env, argv: argv.slice(i) };
}
