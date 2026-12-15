// The adapters this host knows. The only module that imports a provider's code.
import { PiAdapter } from "./pi/adapter.ts";
import type { ProviderAdapter, AdapterOptions } from "./types.ts";

type Factory = {
  /** The agent's CLI. */
  command: string;
  create: (opts: AdapterOptions) => ProviderAdapter;
};

export const PROVIDERS: Record<string, Factory> = {
  pi: { command: "pi", create: (o) => new PiAdapter(o) },
};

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
