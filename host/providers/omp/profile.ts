// omp (oh-my-pi, `omp acp`): its profile for the shared ACP adapter (../acp/adapter.ts), omp's own ways. Its
// sessions are JSONL files under its agent dir (sessions.ts); `omp acp` writes a new one at session/new
// (ensureOnDisk, so it stays resumable). Its TUI opens one with
// `omp --resume <id>`; it reports the session's spend (`usage_update.cost`). Its thinking option's id is
// `thinking` (category thought_level), its modes Default and Plan.
import type { AcpProfile } from "../acp/adapter.ts";
import { OMP_TOOLS } from "./tools.ts";
import { ompSessionIdOf, ompSessionPaths } from "./sessions.ts";

export const OMP_PROFILE: AcpProfile = {
  id: "omp",
  name: "omp",
  modelProvider: "omp",
  tools: OMP_TOOLS,
  permissionModes: [
    { id: "default", label: "Default", description: "Ask before edits and commands" },
    { id: "plan", label: "Plan", description: "Plan only, then propose" },
  ],
  thinkingLevels: [],
  cost: true,
  sessionFiles: ompSessionPaths,
  sessionIdOf: ompSessionIdOf,
  tuiArgs: (id) => ["--resume", id],
};
