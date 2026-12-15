// Antigravity (`agy acp`): its profile for the shared ACP adapter (../acp/adapter.ts), agy's own ways. Its conversations are
// SQLite files, <home>/.gemini/antigravity-cli/conversations/<id>.db, written at the first turn; its TUI opens one
// with `agy --conversation <id>`; `agy acp` ignores the person's settings.json, so the adapter applies its default
// model and mode.
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { homedir } from "node:os";
import type { AcpProfile } from "../acp/adapter.ts";
import { AGY_TOOLS } from "./tools.ts";
import type { PermissionMode } from "../types.ts";

export const AGY_PERMISSION_MODES: PermissionMode[] = [
  { id: "default", label: "Ask", description: "Ask before edits and commands, per your permission settings" },
  { id: "accept-edits", label: "Accept edits", description: "Approve file edits in the workspace without asking" },
  { id: "auto", label: "Auto", description: "Approve edits and safe commands; ask before irreversible actions" },
  { id: "plan", label: "Plan", description: "Plan carefully before executing a task" },
];

export function agySessionPath(sessionId: string): string {
  return join(homedir(), ".gemini", "antigravity-cli", "conversations", `${sessionId}.db`);
}

export function agySessionIdOf(ref: string): string {
  return basename(ref).replace(/\.db$/, "");
}

/** Read default `model` and `agentMode` from `~/.gemini/antigravity-cli/settings.json` (or `AGY_SETTINGS_PATH`), if set. */
export function readAgyUserSettings(settingsPath?: string): { model?: string; agentMode?: string } {
  const path = settingsPath ?? process.env.AGY_SETTINGS_PATH ?? join(homedir(), ".gemini", "antigravity-cli", "settings.json");
  try {
    const s = JSON.parse(readFileSync(path, "utf8")) as Record<string, any>;
    const model = typeof s?.model === "string" ? s.model.trim() : "";
    const agentMode = typeof s?.agentMode === "string" ? s.agentMode.trim() : "";
    return {
      ...(model ? { model } : {}),
      ...(agentMode ? { agentMode } : {}),
    };
  } catch {
    return {};
  }
}

export const AGY_PROFILE: AcpProfile = {
  id: "agy",
  name: "Antigravity",
  modelProvider: "antigravity",
  tools: AGY_TOOLS,
  permissionModes: AGY_PERMISSION_MODES,
  thinkingLevels: ["low", "medium", "high", "xhigh"],
  cost: false,
  sessionFiles: (ids) => new Map(ids.map((id) => [id, agySessionPath(id)])),
  sessionIdOf: agySessionIdOf,
  tuiArgs: (id) => ["--conversation", id],
  defaults: () => readAgyUserSettings(),
};
