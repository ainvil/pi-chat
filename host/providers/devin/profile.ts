// Devin (`devin acp`, Cognition's Devin CLI): its profile for the shared ACP adapter (../acp/adapter.ts), Devin's
// own ways:
// - Its session ids are bare words ("popular-puck"), and every session lives in one database
//   (<data dir>/devin/cli/sessions.db), so no file is a session's own: the chat locks a path of its own per session,
//   under <data dir>/devin/cli/herdr-chat/ (sessions.ts). Its TUI opens one with `devin --resume <id>`.
// - Its tool calls carry its own name for the tool in `_meta["cognition.ai/inferenceToolName"]` (exec, read, edit…)
//   and a declined one as `_meta["cognition.ai/rejected"]`; a shell's exit code comes as `_meta.terminal_exit`.
// - Its replies cite files as <ref_file/> and <ref_snippet/> tags, shown as links (refs.ts).
// - No thinking levels and no cost over ACP; its modes and models come with the session.
// - `devin acp` ignores EOF on stdin: the shared stop() ends it with SIGTERM after its grace.
import type { AcpProfile } from "../acp/adapter.ts";
import { DEVIN_TOOLS } from "./tools.ts";
import { refLinks } from "./refs.ts";
import { devinSessionIdOf, devinSessionPaths } from "./sessions.ts";

const str = (v: unknown) => (typeof v === "string" ? v : undefined);

export const DEVIN_PROFILE: AcpProfile = {
  id: "devin",
  name: "Devin",
  modelProvider: "devin",
  tools: DEVIN_TOOLS,
  permissionModes: [],
  thinkingLevels: [],
  cost: false,
  sessionFiles: devinSessionPaths,
  sessionIdOf: devinSessionIdOf,
  tuiArgs: (id) => ["--resume", id],
  toolMeta: (u) => ({
    name: str(u._meta?.["cognition.ai/inferenceToolName"]),
    declined: u._meta?.["cognition.ai/rejected"] === true,
  }),
  replyText: refLinks,
  sessionBusy: /already open in another process/i,
};
