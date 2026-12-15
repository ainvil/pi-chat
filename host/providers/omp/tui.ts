// An omp TUI's session (Continue as chat): the session file its process tree has open (omp keeps its writer
// open), else, where open files can't be read, the one session in its folder (the header's cwd) written since it
// started. Two there may be another omp TUI's in the same folder: refused, not guessed, so two writers never
// share a file.
import { openFiles, processStart, processTree } from "../../process.ts";
import { isSessionFile, ompHeader, ompSessionFiles, ompSessionsDir } from "./sessions.ts";
import { realPath, sessionsSince, type TuiQuery, type TuiSession } from "../tui.ts";

export function ompTuiSession(q: TuiQuery): TuiSession {
  const root = realPath(ompSessionsDir());
  const open = [...new Set((openFiles(processTree(q.pid)) ?? []).filter((f) => f.startsWith(root + "/") && isSessionFile(f) && ompHeader(f)))];
  if (open.length > 1) throw new Error(`this omp has ${open.length} sessions open: use /resume in a new omp chat`);
  if (open[0]) return { session: open[0] };
  const since = (processStart(q.pid) ?? Date.now() - 86_400_000) - 5000;
  const here = sessionsSince(ompSessionFiles(), since, q.cwd, (f) => ompHeader(f)?.cwd ?? null);
  if (here.length > 1) throw new Error(`${here.length} omp sessions in this folder since it started, maybe another omp's: use /resume in a new omp chat`);
  if (!here[0]) throw new Error("no omp session in this folder since it started: send it a message first");
  return { session: here[0] };
}
