// The "herdr" module. Each function has the type that Herdr gives it, so a stand-in can't drift from the app's API.
import { existsSync, readFileSync } from "node:fs";
import type * as Herdr from "../../herdr-app/types/herdr.d.ts";
import { allPanes, app, endTerminal, failed, ok, startTerminal } from "./app.ts";
import type { Result, Terminal } from "./app.ts";

/** The app's copy of a mod is this checkout's folder, as after an install. */
const INSTALLED: Record<string, string> = { "pi-chat": "chat", "new-pi-chat": "new-chat" };

export const home: typeof Herdr.home = () => app.home;
export const appHome: typeof Herdr.appHome = () => app.appHome;
export const checking: typeof Herdr.checking = () => false;
export const props: typeof Herdr.props = () => app.props;
export const settings: typeof Herdr.settings = () => app.settings;
export const theme: typeof Herdr.theme = () => app.theme;
export const window = (() => app.window) as typeof Herdr.window;
export const updates = (() => ({ app: { version: app.version } })) as typeof Herdr.updates;
export const shared: typeof Herdr.shared = (key) => app.shared.get(key) ?? null;
export const setShared: typeof Herdr.setShared = (key, value) => (app.shared.set(key, value), null);
export const notify: typeof Herdr.notify = (notice) => `n${app.notices.push(notice)}`;

export const openOverlay: typeof Herdr.openOverlay = (spec) => {
  const id = `overlay-${app.overlays.length + 1}`;
  app.overlays.push({ id, spec });
  return id;
};
export const closeOverlay: typeof Herdr.closeOverlay = (id) => {
  app.overlays = app.overlays.filter((o) => o.id !== id);
  return null;
};

export const readTextFile: typeof Herdr.readTextFile = async (path) => {
  const text = app.files.get(path);
  if (text !== undefined) return text;
  const [, mod = "", name] = path.startsWith(`${app.appHome}/mods/`) ? path.slice(app.appHome.length).match(/^\/mods\/([^/]+)\/(.+)$/) ?? [] : [];
  const file = INSTALLED[mod] && new URL(`../../herdr-app/mods/${INSTALLED[mod]}/${name}`, import.meta.url);
  return file && existsSync(file) ? readFileSync(file, "utf8") : null;
};

export const watchFolder: typeof Herdr.watchFolder = (path) => {
  const watch = { path, changed: (_paths: string[]) => {} };
  app.watches.push(watch);
  return Object.assign(new Promise<string[]>((resolve) => (watch.changed = resolve)), { cancel: () => watch.changed([]) });
};

export const nextCommand: typeof Herdr.nextCommand = async () => {
  while (!app.commands.length) await new Promise<void>((resolve) => (app.wakeCommand = resolve));
  return app.commands.shift()!;
};

export const spaces = (() => app.spaces.map((s) => ({
  ...s, folder: s.folder ?? "", machine: s.machine ?? null, tabs: s.tabs.map((t) => ({ id: t.id, name: t.name, named: t.named ?? false })),
}))) as unknown as typeof Herdr.spaces;

export const panes = (() => [...allPanes()].map(({ node, tab }) => ({
  pane: node.id, tab: tab.id, terminal: node.content?.terminal ?? null, mod: node.content?.mod, title: node.content?.mod ?? "",
  focused: node.id === app.focusedPane, zoomed: node.id === app.zoomedPane,
}))) as unknown as typeof Herdr.panes;

export const focused = (() => {
  const at = [...allPanes()].find(({ node }) => node.id === app.focusedPane);
  const terminal = at?.node.content?.terminal ?? null;
  return at ? { space: at.space.id, tab: at.tab.id, pane: at.node.id, terminal, cwd: terminalAt(terminal)?.cwd ?? null } : null;
}) as unknown as typeof Herdr.focused;

export const terminals = (() => structuredClone(app.terminals)) as unknown as typeof Herdr.terminals;

/** The terminals whose program reports a status. */
export const agents = (() => app.terminals.filter((t) => t.status).map((t) => {
  const at = [...allPanes()].find(({ node }) => node.content?.terminal === t.address);
  return { address: t.address, status: t.status, pinned: t.pinned ?? false, pane: at?.node.id, tab: at?.tab.id };
})) as unknown as typeof Herdr.agents;

/** The commands whose result the mods look at again. The others are only recorded. */
const EFFECTS: Record<string, (args: any) => void> = {
  "terminal.kill": ({ terminal }) => endTerminal(terminal),
  "terminal.pin": ({ terminal, pinned }) => void Object.assign(terminalAt(terminal) ?? {}, { pinned }),
  "pane.focus": ({ pane }) => void (app.focusedPane = pane),
  "pane.zoom": ({ pane }) => void (app.zoomedPane = pane),
  "tab.rename": ({ id, name }) => void Object.assign(app.spaces.flatMap((s) => s.tabs).find((t) => t.id === id) ?? {}, { name, named: true }),
};

export const run: typeof Herdr.run = (name, args = {}) => {
  app.ran.push([name, args]);
  EFFECTS[name]?.(args);
  return null;
};

const terminalAt = (address?: string | null): Terminal | undefined => app.terminals.find((t) => t.address === address);

export const hc: typeof Herdr.hc = async (args) => {
  app.hc.push(args);
  return (await app.onHc(args)) ?? hcCommand(args);
};

function hcCommand(args: string[]): Result {
  const [command, address] = args;
  if (command === "run") return ok(JSON.stringify({ address: runTerminal(args).address }));
  if (command === "label") {
    const terminal = terminalAt(address);
    if (!terminal) return failed(`no terminal ${address}`);
    for (const label of args.slice(2)) setLabel(terminal, label);
  }
  return ok();
}

function setLabel(terminal: Terminal, label: string): void {
  const [, key = "", value = ""] = /^([^=]+)=(.*)$/.exec(label) ?? [];
  terminal.labels[key] = value;
}

function runTerminal(args: string[]): Terminal {
  const split = args.indexOf("--");
  const options = args.slice(0, split);
  const terminal = startTerminal({ argv: args.slice(split + 1), cwd: options[options.indexOf("--cwd") + 1]! });
  options.forEach((arg, i) => { if (options[i - 1] === "--label") setLabel(terminal, arg); });
  return terminal;
}

export const exec: typeof Herdr.exec = async (command, args = [], options = {}) => {
  app.exec.push([command, args]);
  const answer = await app.onExec(command, args);
  if (answer) return answer;
  if (command === "/bin/pwd") return ok(options.cwd ?? "");
  if (args.at(-1)?.includes("hc connect")) return ok(JSON.stringify({ jsonrpc: "2.0", id: 2, ...layoutDocument(args.at(-1)!) }));
  return ok();
};

/** The requests that hostpane.js sends through `hc connect`: the last of the shell's quoted lines is the request. */
function layoutDocument(script: string): { result: unknown } | { error: unknown } {
  const lines = [...script.matchAll(/'((?:[^']|'\\'')*)'/g)].map((m) => m[1]!.replaceAll("'\\''", "'")).filter((s) => s.startsWith("{"));
  const { method, params } = JSON.parse(lines.at(-1)!) as { method: string; params: { value?: { spaces: typeof app.spaces }; version?: number } };
  if (method === "doc.get") return { result: { value: { spaces: structuredClone(app.spaces) }, version: app.docVersion } };
  if (params.version !== app.docVersion) return { error: { message: "the document changed", data: { kind: "conflict" } } };
  app.spaces = params.value!.spaces;
  return { result: { version: ++app.docVersion } };
}
