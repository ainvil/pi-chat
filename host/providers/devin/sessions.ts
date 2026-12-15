// Where the chat keeps a Devin session's place. Devin keeps every session in one SQLite database,
// <data dir>/devin/cli/sessions.db, keyed by a bare id ("popular-puck"), so no file is a session's own. The chat's
// session ref is a path of its own instead, <data dir>/devin/cli/herdr-chat/<id>: never a file, only where the
// chat's lock goes (`<ref>.herdr-chat.lock`, host/registry.ts), beside Devin's data and never in the project.
// The data dir is Devin's: $XDG_DATA_HOME or ~/.local/share on Linux, ~/Library/Application Support on macOS,
// %APPDATA% on Windows.
import { basename, join } from "node:path";
import { homedir } from "node:os";
import { OS } from "../../platform.ts";

export function devinDataDir(env: NodeJS.ProcessEnv = process.env, home = env.HOME || homedir()): string {
  if (OS === "darwin") return join(home, "Library", "Application Support", "devin", "cli");
  if (OS === "win32" && env.APPDATA) return join(env.APPDATA, "devin", "cli");
  return join(env.XDG_DATA_HOME || join(home, ".local", "share"), "devin", "cli");
}

/** A session's ref (the chat's path for it), by id: every id has one, saved or not. */
export function devinSessionPaths(ids: string[]): Map<string, string> {
  const dir = join(devinDataDir(), "herdr-chat");
  return new Map(ids.map((id) => [id, join(dir, id)]));
}

/** The session id of a ref (or of a bare id the core resolved against the chat's folder). */
export function devinSessionIdOf(ref: string): string {
  return basename(ref);
}
