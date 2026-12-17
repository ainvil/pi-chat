// Built-in slash commands (protocol.md "Built-in slash commands") and the merged menu.

export type Command = {
  name: string;
  description: string;
  source: "builtin" | "extension" | "prompt" | "skill";
  handler: "host" | "client";
  args?: string;
  /** Terminal utilities (/login, /settings…): the command to run in a terminal, cwd = the chat's. */
  argv?: string[];
  /** A command that opens Pi's terminal UI: what to type there once it is idle ("/login"). */
  input?: string;
};

/** What the built-ins depend on. */
export type BuiltinContext = {
  /** The levels that /thinking offers; [] = no /thinking. */
  thinkingLevels: string[];
  /** The argv of /login, /settings and /scoped-models (adapter `utilityCommand`). */
  utility: string[];
  /** Pi's commands that work only in its own TUI (adapter `tuiCommands`). */
  tuiCommands: { name: string; description: string }[];
};

const B = (name: string, description: string, handler: "host" | "client", args?: string): Command => ({ name, description, source: "builtin", handler, ...(args ? { args } : {}) });

/** The built-ins, in menu order. */
export function builtins(ctx: BuiltinContext): Command[] {
  const out: Command[] = [];
  const utility = (name: string, description: string) => out.push({ ...B(name, description, "client"), argv: ctx.utility, input: `/${name}` });
  out.push(B("model", "Choose the model", "client", "[provider/id]"));
  if (ctx.thinkingLevels.length) out.push(B("thinking", "Choose the thinking level (effort)", "client", "[level]"));
  out.push(B("compact", "Compact the conversation", "host", "[instructions]"));
  out.push(B("new", "Start a new session", "host"));
  out.push(B("clear", "Start a new session (alias of /new)", "host"));
  out.push(B("name", "Name this session", "host", "<name>"));
  out.push(B("resume", "Resume another session", "client"));
  out.push(B("reload", "Restart Pi on this session (re-reads its login, settings and extensions)", "host"));
  out.push(B("copy", "Copy the last answer", "client"));
  out.push(B("transcript", "Show the plain transcript", "client"));
  out.push(B("tui", "Continue this session in Pi's terminal UI", "client"));
  utility("login", "Sign in (in a terminal)");
  utility("settings", "Open Pi's settings (in a terminal)");
  utility("scoped-models", "Choose the models for cycling (in a terminal)");
  out.push(B("fork", "Fork from an earlier message: a new session up to it", "client"));
  for (const c of ctx.tuiCommands) out.push({ ...B(c.name, `${c.description} (in Pi's terminal UI)`, "client"), input: `/${c.name}` });
  return out;
}

/** The menu: the built-ins, then Pi's own commands. One with a built-in's name is never listed. */
export function mergeCommands(builtin: Command[], agentCommands: unknown): Command[] {
  const out = [...builtin];
  if (!Array.isArray(agentCommands)) return out;
  for (const c of agentCommands) {
    if (!c || typeof c !== "object" || typeof c.name !== "string") continue;
    if (builtin.some((b) => b.name === c.name)) continue;
    const source = c.source === "prompt" || c.source === "skill" ? c.source : "extension";
    out.push({ name: c.name, description: typeof c.description === "string" ? c.description : "", source, handler: "host" });
  }
  return out;
}

/** "/name rest" → {name, rest} when the name is one of the offered built-ins, else null. */
export function parseBuiltin(text: string, builtin: Command[]): { name: string; rest: string; command: Command } | null {
  const m = /^\/([A-Za-z][\w:-]*)(?:\s+([\s\S]*))?$/.exec(text.trim());
  if (!m) return null;
  const command = builtin.find((c) => c.name === m[1]);
  if (!command) return null;
  return { name: m[1]!, rest: (m[2] ?? "").trim(), command };
}
