// The "herdr" module. Each function has the type that Herdr gives it, so a stand-in can't drift from the app's API.
import { existsSync, readFileSync } from "node:fs";
import type * as Herdr from "../../herdr-app/types/herdr.d.ts";
import { allPanes, app, endTerminal, failed, ok, startTerminal } from "./app.ts";
import type { Node, Result, Terminal } from "./app.ts";

/** The app's copy of a mod is this checkout's folder, as after an install. */
const INSTALLED: Record<string, string> = { "pi-chat": "launcher", "new-pi-chat": "new-chat" };
/** Every release's view is this checkout's, but a test says itself which ones are there: `app.files` has their main.js. */
const VIEW = /^\.views\/[^/]+\/(?!main\.js$)/;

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

/** A file on a server is in `app.files` as "<server>:<path>", its path as the server's `readTextFile()` takes it. */
export const readTextFile: typeof Herdr.readTextFile = async (path, options = {}) => {
  if (options.on) return app.files.get(`${options.on}:${path}`) ?? null;
  const text = app.files.get(path);
  if (text !== undefined) return text;
  const [, mod = "", name] = path.startsWith(`${app.appHome}/mods/`) ? path.slice(app.appHome.length).match(/^\/mods\/([^/]+)\/(.+)$/) ?? [] : [];
  const folder = VIEW.test(name ?? "") ? "chat" : INSTALLED[mod];
  const file = folder && new URL(`../../herdr-app/mods/${folder}/${name!.replace(VIEW, "")}`, import.meta.url);
  return file && existsSync(file) ? readFileSync(file, "utf8") : null;
};

export const writeTextFile: typeof Herdr.writeTextFile = async (path, text, expected) => {
  if ((app.files.get(path) ?? null) !== expected) throw new Error(`${path} has changed`);
  app.files.set(path, text);
  return null;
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

/** This computer, then each server that one of the spaces is on. The app has read the layout of each. */
export const machines: typeof Herdr.machines = () =>
  [null, ...new Set(app.spaces.map((s) => s.machine).filter((m): m is string => Boolean(m)))].map((name) => ({ name, layout: "ready" as const }));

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
  "tab.close": ({ id }) => { for (const s of app.spaces) s.tabs = s.tabs.filter((t) => t.id !== id); },
  "pane.close": ({ pane }) => { for (const { node, tab } of [...allPanes()]) if (node.id === pane) tab.root.children = tab.root.children!.filter((x) => x !== node); },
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
  if (command === "run") {
    const name = nameOf(args);
    if (name && app.terminals.some((t) => t.name === name && t.state === "live"))
      return failed(JSON.stringify({ error: { kind: "name_taken", message: `a live terminal is already named "${name}"` } }));
    return ok(JSON.stringify({ address: runTerminal(args).address }));
  }
  // A terminal by its address or its name, with the server's name in front for one on a server.
  if (command === "get" || command === "kill") {
    const terminal = app.terminals.find((t) => t.address === address || (t.name && t.address.replace(/[^/]+$/, "") + t.name === address));
    if (!terminal) return { code: 3, stdout: "", stderr: JSON.stringify({ error: { kind: "not_found", message: `no terminal "${address}"` } }) };
    const record = JSON.stringify({ ...terminal, address: terminal.address.replace(/^.*\//, "") });
    if (command === "kill") endTerminal(terminal.address);
    return ok(record);
  }
  if (command === "label") {
    const terminal = terminalAt(address);
    if (!terminal) return failed(`no terminal ${address}`);
    for (const label of args.slice(2)) setLabel(terminal, label);
  }
  return ok();
}

function nameOf(args: string[]): string | undefined {
  const options = args.slice(0, args.indexOf("--"));
  return options.includes("--name") ? options[options.indexOf("--name") + 1] : undefined;
}

function setLabel(terminal: Terminal, label: string): void {
  const [, key = "", value = ""] = /^([^=]+)=(.*)$/.exec(label) ?? [];
  terminal.labels[key] = value;
}

// With --on, the terminal runs on that server, and its address has the server's name as a prefix.
function runTerminal(args: string[]): Terminal {
  const split = args.indexOf("--");
  const options = args.slice(0, split);
  const on = options.includes("--on") ? options[options.indexOf("--on") + 1]! : null;
  const cwd = options.includes("--cwd") ? options[options.indexOf("--cwd") + 1]! : undefined;
  const name = nameOf(args);
  const terminal = startTerminal({ argv: args.slice(split + 1), ...(cwd ? { cwd } : {}), ...(name ? { name } : {}) });
  if (on) terminal.address = `${on}/${terminal.address}`;
  options.forEach((arg, i) => { if (options[i - 1] === "--label") setLabel(terminal, arg); });
  return terminal;
}

export const exec: typeof Herdr.exec = async (command, args = [], options = {}) => {
  app.exec.push(options.on ? [command, args, options.on] : [command, args]);
  const answer = await app.onExec(command, args, options.on);
  if (answer) return answer;
  if (command === "/bin/pwd") return ok(options.cwd ?? "");
  if (args.at(-1)?.includes("hc connect")) return ok(JSON.stringify({ jsonrpc: "2.0", id: 2, ...layoutDocument(args.at(-1)!) }));
  return ok();
};

/**
 * The requests that hostpane.js sends through `hc connect`: the last of the shell's quoted lines is the request.
 * Each machine has a document of its own (`on`), with the spaces that are on it. In `app.spaces`, the ids of a
 * server's spaces, tabs, panes and terminals have the server's name as a prefix, and its document leaves it out.
 */
function layoutDocument(script: string): { result: unknown } | { error: unknown } {
  const lines = [...script.matchAll(/'((?:[^']|'\\'')*)'/g)].map((m) => m[1]!.replaceAll("'\\''", "'")).filter((s) => s.startsWith("{"));
  const { method, params } = JSON.parse(lines.at(-1)!) as { method: string; params: { on?: string; value?: { spaces: typeof app.spaces }; version?: number } };
  const on = params.on ?? null;
  if (on && !app.spaces.some((s) => s.machine === on)) return { error: { message: `unknown machine "${on}"`, data: { kind: "machine_unknown" } } };
  const mine = (s: (typeof app.spaces)[number]) => (s.machine ?? null) === on;
  if (method === "doc.get") return { result: { value: { spaces: app.spaces.filter(mine).map((s) => renamed(structuredClone(s), bare)) }, version: app.docVersion } };
  if (params.version !== app.docVersion) return { error: { message: "the document changed", data: { kind: "conflict" } } };
  const written = params.value!.spaces.map((s) => renamed(s, (id) => (on ? `${on}/${id}` : id)));
  app.spaces = [...app.spaces.filter((s) => !mine(s)), ...written.map((s) => (on ? { ...s, machine: on } : s))];
  return { result: { version: ++app.docVersion } };
}

const bare = (id: string) => id.slice(id.indexOf("/") + 1);

/** A space with each id and terminal address renamed. */
function renamed(space: (typeof app.spaces)[number], name: (id: string) => string): (typeof app.spaces)[number] {
  const node = (n: Node): Node => ({ ...n, id: name(n.id), ...(n.content?.terminal ? { content: { ...n.content, terminal: name(n.content.terminal) } } : {}),
    ...(n.children ? { children: n.children.map(node) } : {}) });
  return { ...space, id: name(space.id), tabs: space.tabs.map((t) => ({ ...t, id: name(t.id), root: node(t.root) })) };
}
