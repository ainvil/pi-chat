// The app that the mods run in: a test sets what they find in it, and reads what they asked of it.

/** A node of the app's layout document: a row or column of nodes, or a block that shows a mod or a terminal. */
export type Node = {
  id: string;
  type: "row" | "column" | "block";
  hidden?: boolean;
  content?: { mod?: string; props?: Record<string, unknown>; terminal?: string };
  children?: Node[];
};
export type Tab = { id: string; name: string; named?: boolean; root: Node };
export type Space = { id: string; name: string; folder?: string; machine?: string; tabs: Tab[] };
export type Terminal = {
  address: string;
  state: "live" | "exited";
  argv?: string[];
  /** The process that the terminal started. */
  pid?: number;
  cwd?: string;
  /** Unique among live terminals: `hc run --name`. */
  name?: string;
  labels: Record<string, string>;
  /** The terminal whose program started this one. */
  parent?: string;
  status?: string;
  turn?: number;
  pinned?: boolean;
};
export type Result = { code: number; stdout: string; stderr: string };
export type Binding = { keystroke: string; action: string; context: string };

export const ok = (stdout = ""): Result => ({ code: 0, stdout, stderr: "" });
export const failed = (stderr: string): Result => ({ code: 1, stdout: "", stderr });

const COLORS = ["background", "surface", "canvas", "chrome", "popover", "raised", "hover", "selected", "border", "input", "foreground", "muted", "dim",
  "accent", "accent_foreground", "solid", "solid_foreground", "selection", "working", "blocked", "done", "idle", "unknown",
  ...Array.from({ length: 16 }, (_, i) => `ansi${i}`)];

const fresh = () => ({
  /** What the app's "os" module answers: "macos" or "linux". The mods read it once, as they load. */
  platform: "linux",
  home: "/home/me",
  appHome: "/home/me/.config/herdr-app",
  files: new Map<string, string>(),
  props: {} as Record<string, any>,
  /** Whether the app stops this render of a view inside a view, as it does with a script that runs too long. */
  stops: (_view: any): boolean => false,
  /** The render that runs now is one that the app stops. */
  stopping: false,
  settings: { zoom: 1, dark: true, font_family: "Mono" } as Record<string, unknown>,
  /** Every color has a value of its own, so a test can tell which one was used. */
  theme: Object.fromEntries(COLORS.map((name, i) => [name, `#0000${(i + 16).toString(16)}`])) as Record<string, string>,
  window: { active: true },
  version: "0.1.21",

  /** The layout document, as herdr-core keeps it, and the number of times it was written. */
  spaces: [] as Space[],
  docVersion: 1,
  terminals: [] as Terminal[],
  /** How many terminals were started: an address is never used twice. */
  terminalsStarted: 0,
  /** The pane that has the keyboard. */
  focusedPane: null as string | null,
  zoomedPane: null as string | null,
  clipboard: null as string | null,
  /** The field or focus handle that has the keyboard inside the mod. */
  focus: null as unknown,
  shared: new Map<string, unknown>(),
  storage: new Map<string, string>(),

  /** What the mods asked for, in order: commands of the app, commands of hc, and so on. */
  ran: [] as [name: string, args: Record<string, any>][],
  hc: [] as string[][],
  /** A program that ran on a server has the server's name as `on`. */
  exec: [] as [command: string, args: string[], on?: string][],
  notices: [] as { title: string; body?: string; level?: string }[],
  overlays: [] as { id: string; spec: any }[],
  opened: [] as string[],
  bindings: [] as Binding[],
  redraws: 0,
  /** A handler called stop_propagation: the elements around its own don't get the event. */
  stopped: false,

  /** A test's own answer to an hc command or a program; undefined leaves it to the stand-in. */
  onHc: (_args: string[]): Result | Promise<Result> | undefined => undefined,
  onExec: (_command: string, _args: string[], _on?: string | null): Result | Promise<Result> | undefined => undefined,
  /** What listens on a WebSocket address. */
  servers: new Map<string, (socket: Socket) => void>(),
  commands: [] as string[],
  wakeCommand: null as (() => void) | null,
  watches: [] as { path: string; changed: (paths: string[]) => void }[],
});

export const app = fresh();

/** A new app, as at the start of a test. */
export function resetApp(): void {
  Object.assign(app, fresh(), { platform: app.platform });
}

/** Starts a terminal. */
export function startTerminal(more: Partial<Terminal> = {}): Terminal {
  const terminal: Terminal = { address: `t${++app.terminalsStarted}`, state: "live", labels: {}, ...more };
  app.terminals.push(terminal);
  return terminal;
}

/** A terminal ends: its pane closes, another one of the tab gets the keyboard, and a tab without panes closes too. */
export function endTerminal(address: string): void {
  app.terminals = app.terminals.filter((t) => t.address !== address);
  const pane = [...allPanes()].find(({ node }) => node.content?.terminal === address);
  if (!pane) return;
  const { node, tab, space } = pane;
  tab.root.children = tab.root.children!.filter((x) => x !== node);
  if (app.focusedPane === node.id) app.focusedPane = tab.root.children.find((x) => !x.hidden)?.id ?? null;
  if (!tab.root.children.length) space.tabs = space.tabs.filter((x) => x !== tab);
}

/** A key command for the mod, as Herdr sends it ("focus", "toggle:a1"). */
export function command(name: string): void {
  app.commands.push(name);
  app.wakeCommand?.();
}

/** Tells every watch of a folder above them that these files changed. */
export function filesChanged(...paths: string[]): void {
  for (const watch of app.watches.splice(0)) {
    const inside = paths.filter((p) => p === watch.path || p.startsWith(`${watch.path}/`));
    if (inside.length) watch.changed(inside);
    else app.watches.push(watch);
  }
}

/** Every pane of the layout document, hidden ones too. */
export function* allPanes(): Generator<{ node: Node; tab: Tab; space: Space }> {
  function* leaves(node: Node): Generator<Node> {
    if (node.children) for (const child of node.children) yield* leaves(child);
    else yield node;
  }
  for (const space of app.spaces) for (const tab of space.tabs) for (const node of leaves(tab.root)) yield { node, tab, space };
}

/** One end of a WebSocket: the mod reads what the server sends. */
export class Socket {
  /** The server's side: what it gets from the mod. */
  onText: (text: string) => void = () => {};
  onClose: () => void = () => {};
  closed = false;
  private waiting: string[] = [];
  private reader: { resolve: (text: string) => void; reject: (e: Error) => void } | null = null;

  send(text: string): void {
    if (this.reader) this.reader.resolve(text);
    else this.waiting.push(text);
    this.reader = null;
  }

  /** Either side hangs up. */
  end(): void {
    if (this.closed) return;
    this.closed = true;
    this.reader?.reject(new Error("WebSocket is closed"));
    this.onClose();
  }

  read(): Promise<string> {
    const text = this.waiting.shift();
    if (text !== undefined) return Promise.resolve(text);
    if (this.closed) return Promise.reject(new Error("WebSocket is closed"));
    return new Promise((resolve, reject) => (this.reader = { resolve, reject }));
  }

  async write(text: string): Promise<void> {
    if (this.closed) throw new Error("WebSocket is closed");
    this.onText(text);
  }

  async close(): Promise<void> {
    this.end();
  }
}
