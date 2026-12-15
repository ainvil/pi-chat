// Continue as chat for Devin: not offered. Devin's TUI keeps its sessions in one database (sessions.ts), so no open
// file says which session a running TUI has, and two Devin TUIs in one folder can't be told apart.
import type { TuiQuery, TuiSession } from "../tui.ts";

export function devinTuiSession(_q: TuiQuery): TuiSession {
  throw new Error("Continue as chat isn't supported for Devin: start a Devin chat and use /resume instead");
}
