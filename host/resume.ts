// How herdr-core starts this host again after it lost it: the server restarted, or herdr-core did.
//
// The host reports the command with OSC 7577, the Program Resume Protocol
// (https://www.superlogical.com/rex/docs/build/program-resume). herdr-core 0.1.23 or later runs the command in the
// host's terminal, which keeps its address, its labels and its pane. An earlier one starts a shell there. herdr-core
// doesn't run it after `hc kill`, after the host's own exit or after SIGKILL, and it gives up if the host that came back
// is lost again within 10 s.
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HOST = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "herdr-chat-host");

/**
 * The names of the variables that the chat started the host with, separated by commas. The host that comes back gets the
 * environment of a login shell, so the command has to set them again. A chat that doesn't set this one takes a resumed
 * host for a shell and ends it, so such a host reports nothing.
 */
const ENV_NAMES = "PI_CHAT_HOST_ENV";

/** herdr-core's limits (crates/herdr-core/src/resume/protocol.rs). */
const MAX_BYTES = 8192;
const MAX_ARGS = 64;

/** The terminal's secret, which makes a report valid. It is removed from the environment, so that nothing that the host starts can report a command. */
export function takeToken(): string | null {
  const token = process.env.OSC7577_TOKEN;
  delete process.env.OSC7577_TOKEN;
  return token || null;
}

/**
 * The command that starts the host again, given its arguments, or null if its chat doesn't know resumed hosts. It names
 * no session: the chat may have moved on to another one, and the registry has the last.
 */
export function resumeCommand(args: string[], env: NodeJS.ProcessEnv = process.env): string[] | null {
  const names = env[ENV_NAMES];
  if (names === undefined) return null;
  const vars = [ENV_NAMES, ...names.split(",")].flatMap((name) => (name && env[name] !== undefined ? [`${name}=${env[name]}`] : []));
  const end = args.includes("--") ? args.indexOf("--") : args.length;
  const own = args.slice(0, end).filter((arg, i) => arg !== "--session" && args[i - 1] !== "--session" && !arg.startsWith("--session="));
  return ["/usr/bin/env", ...vars, HOST, ...own, ...args.slice(end)];
}

/** The report of `argv`, or null if herdr-core would refuse it. */
export function resumeReport(argv: string[], cwd: string, by: { pid: number; token: string; now: number }): string | null {
  if (argv.length > MAX_ARGS || [...argv, cwd].some((s) => /[\u0000-\u001f\u007f-\u009f]/.test(s))) return null;
  const base64 = (s: string) => Buffer.from(s, "utf8").toString("base64");
  const body = `pid=${by.pid}:time=${Math.floor(by.now / 1000)}:argv=${argv.map(base64).join(",")}:cwd=${base64(cwd)}`;
  const mac = createHash("sha256").update(`${body}:${by.token}`).digest("hex");
  const report = `\u001b]7577;${body}:mac=${mac}\u001b\\`;
  return report.length <= MAX_BYTES ? report : null;
}
