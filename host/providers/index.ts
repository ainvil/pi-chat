// The adapters this host knows. The only module that imports a provider's code.
import { PiAdapter } from "./pi/adapter.ts";
import { ClaudeAdapter } from "./claude/adapter.ts";
import { CodexAdapter } from "./codex/adapter.ts";
import { AcpAdapter } from "./acp/adapter.ts";
import { AGY_PROFILE } from "./agy/profile.ts";
import { OMP_PROFILE } from "./omp/profile.ts";
import { DEVIN_PROFILE } from "./devin/profile.ts";
import type { ProviderAdapter, AdapterOptions } from "./types.ts";

type Factory = {
  /** The agent's CLI. */
  command: string;
  /** Herdr's name for the agent (OSC 7501 `app=`, its icon), when it isn't the id. */
  herdrApp?: string;
  create: (opts: AdapterOptions) => ProviderAdapter;
};

export const PROVIDERS: Record<string, Factory> = {
  pi: { command: "pi", create: (o) => new PiAdapter(o) },
  claude: { command: "claude", create: (o) => new ClaudeAdapter(o) },
  codex: { command: "codex", create: (o) => new CodexAdapter(o) },
  agy: { command: "agy", herdrApp: "antigravity", create: (o) => new AcpAdapter(o, AGY_PROFILE) },
  omp: { command: "omp", create: (o) => new AcpAdapter(o, OMP_PROFILE) },
  devin: { command: "devin", create: (o) => new AcpAdapter(o, DEVIN_PROFILE) },
};

/** The agent's name in its Herdr status report (OSC 7501 `app=`): Herdr's own, else the provider id. */
export function herdrApp(provider: string): string {
  return PROVIDERS[provider]?.herdrApp ?? provider;
}

/** The agent a chat runs when none is named (a new chat with no --provider and no registry entry). */
export const DEFAULT_PROVIDER = "pi";

export function providerNames(): string[] {
  return Object.keys(PROVIDERS);
}

/** The agent command: `--<provider> <cmd>`, else `HERDR_CHAT_<PROVIDER>`, else the provider's own CLI. */
export function createAdapter(provider: string, opts: Omit<AdapterOptions, "command"> & { command?: string }): ProviderAdapter {
  const f = PROVIDERS[provider];
  if (!f) throw new Error(`Unknown provider "${provider}" (known: ${providerNames().join(", ")})`);
  return f.create({ ...opts, command: opts.command ?? process.env[`HERDR_CHAT_${provider.toUpperCase()}`] ?? f.command });
}
