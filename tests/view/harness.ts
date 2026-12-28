// Opens a chat in the stand-in app (tests/fake-herdr/), with a stand-in host, and uses it as a person does.
import "../fake-herdr/register.ts";
import { afterEach, beforeEach, mock } from "node:test";
import { app, endTerminal, ok, resetApp, startTerminal } from "../fake-herdr/app.ts";
import type { Node, Socket } from "../fake-herdr/app.ts";
import { cx } from "../fake-herdr/context.ts";
import { Element } from "../fake-herdr/element.ts";
import { Field } from "../fake-herdr/gpui-base.ts";
import { Screen } from "../fake-herdr/screen.ts";
import type { ClientState } from "../../host/chat.ts";
import { builtins } from "../../host/commands.ts";
import { deltaKind, makeDelta } from "../../host/delta.ts";
import type { AssistantItem, NoticeItem, ThinkingItem, WireItem } from "../../host/timeline.ts";

export { app, cx, Screen };

/** The time when each test starts. Only `pass()` moves the clock. */
export const NOW = new Date(2026, 0, 15, 12, 0, 0).getTime();

beforeEach(() => {
  resetApp();
  mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: NOW });
});
afterEach(() => mock.timers.reset());

/** Lets everything that waits for nothing but other code run. */
export const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** Lets time pass. */
export async function pass(ms: number): Promise<void> {
  for (let left = ms; left > 0; left -= 50) {
    mock.timers.tick(Math.min(50, left));
    await settle();
  }
}

/** Random whole numbers below n, the same ones in each run: a test that fails for a seed fails again. */
export function dice(seed: number): (n: number) => number {
  let x = seed * 7919;
  return (n) => (x = (x * 48_271) % 2_147_483_647) % n;
}

// ---- what a conversation holds ---------------------------------------------------

type Wire<K extends WireItem["kind"]> = Extract<WireItem, { kind: K }>;
let items = 0;
const base = <K extends WireItem["kind"]>(kind: K) => ({ id: `${kind[0]}${++items}`, kind, ts: Date.now() });

export const user = (text: string, more: Partial<Wire<"user">> = {}): Wire<"user"> =>
  ({ ...base("user"), text, images: 0, source: "composer", ...more });
export const answer = (text: string, more: Partial<AssistantItem> = {}): AssistantItem =>
  ({ ...base("assistant"), text, streaming: false, stopReason: "stop", blocks: [{ type: "markdown", text }], ...more });
export const thinking = (text: string, more: Partial<ThinkingItem> = {}): ThinkingItem =>
  ({ ...base("thinking"), text, streaming: false, durationMs: 1200, ...more });
export const tool = (command: string, more: Partial<Wire<"tool">> = {}): Wire<"tool"> => ({
  ...base("tool"), toolCallId: `call-${items}`, name: "bash", title: command, status: "done", args: "", output: "", outputTruncated: false,
  detail: { type: "bash", command }, ...more,
});
export const notice = (text: string, more: Partial<NoticeItem> = {}): NoticeItem => ({ ...base("notice"), level: "warning", source: "notify", text, ...more });

const COMMANDS = builtins({ utility: ["pi", "--no-session"], tuiCommands: [{ name: "tree", description: "Browse the session" }] });
const IDLE: ClientState = {
  phase: "idle", error: null, cwd: "/work", sessionFile: "/sessions/s1.jsonl", sessionName: null, agentVersion: "1.10.0",
  model: { provider: "anthropic", id: "claude-haiku", name: "Claude Haiku", reasoning: true, contextWindow: 200_000, input: ["text"] },
  thinking: "medium", thinkingLevels: ["off", "medium", "high"], usage: null, queue: { steering: [], followUp: [] }, dialog: null, dialogsPending: 0,
  statuses: [], suggestion: null, closingQuestion: null, widgets: [], title: null, editorText: null, commands: COMMANDS, handoff: null, conflict: null, git: null, historyPending: false,
};

// ---- the host --------------------------------------------------------------------

/** Data, or a function of the request that returns it. One that throws refuses the request. */
export type Answer = unknown;
/** An answer that refuses the request. */
export const refuse = (why: string) => (): never => {
  throw new Error(why);
};
/** An answer that never comes. */
export const SILENCE = new Promise<never>(() => {});
/** An answer that the test gives when it wants to. */
export function later() {
  let give!: (data: object) => void;
  const reply = new Promise<object>((resolve) => (give = resolve));
  return { reply, give };
}

/** A chat's host, as the view meets it: a terminal, an entry in the registry and a WebSocket (docs/dev/protocol.md). */
export class Host {
  chat: string;
  /** The server that the host runs on, or null for this computer. */
  server: string | null;
  state: ClientState;
  items: WireItem[];
  hasOlder: boolean;
  answers: Record<string, Answer>;
  /** What the view asked for, in order. */
  asked: [op: string, args: Record<string, any>][] = [];
  build: Build;
  /** The protocol version that the host speaks (protocol.md "Versions"). */
  v: number = PROTOCOL;
  /** Whether it refuses a client too far from its version; hosts from before version checks don't. */
  checksVersion = true;
  pid: number | null = 4242;
  startedAt = 1_000;
  port = 4100;
  connections = 0;
  /** The id that the view sent on each connection. */
  views: unknown[] = [];
  private socket: Socket | null = null;
  private seq = 0;

  constructor({ chat = "c-1", server, items = [], state = {}, hasOlder = false, answers = {}, build = { version: "1.0.0", release: "1.0.0", build: "b1" } }: ChatOptions) {
    this.build = build;
    this.chat = chat;
    this.server = server ?? null;
    this.state = { ...IDLE, ...state };
    this.items = items;
    this.hasOlder = hasOlder;
    this.answers = answers;
  }

  /** The host answers on its port, and the registry says so: `terminal` is its address on its own machine. */
  start(terminal: string): void {
    const { chat, pid, port } = this;
    const { release } = this.build;
    app.files.set(registry(chat, this.server), JSON.stringify({ v: 1, chat, pid, port, wsPort: port, token: "secret", cwd: "/work", sessionFile: this.state.sessionFile, terminal, release }));
    app.servers.set(`ws://127.0.0.1:${port}/`, (socket) => {
      socket.onText = (text) => void this.receive(socket, JSON.parse(text));
    });
  }

  /** The host's process ends: its port is closed and its terminal is gone. */
  stop(): void {
    app.servers.delete(`ws://127.0.0.1:${this.port}/`);
    for (const { address, labels } of app.terminals) if (labels["pi-chat.chat"] === this.chat) endTerminal(address);
    this.hangUp();
  }

  hangUp(): void {
    this.socket?.end();
  }

  private async receive(socket: Socket, rec: any): Promise<void> {
    if (rec.t === "hello") {
      if (rec.token !== "secret") return socket.end();
      if (this.checksVersion && !(Math.abs(rec.v - this.v) <= 1)) {
        socket.send(JSON.stringify({ t: "refused", v: this.v, reason: "another version" }));
        return socket.end();
      }
      this.socket = socket;
      this.seq = 0;
      this.connections++;
      this.views.push(rec.view);
      this.send({ t: "welcome", v: this.v, chat: this.chat, host: { pid: this.pid, startedAt: this.startedAt, ...this.build } });
      this.send({ t: "snapshot", seq: ++this.seq, state: this.state, items: this.items, hasOlder: this.hasOlder });
    }
    if (rec.t !== "req") return;
    const { t: _t, id, op, ...args } = rec;
    this.asked.push([op, args]);
    try {
      const reply = this.answers[op];
      const data = await (typeof reply === "function" ? reply(args) : reply);
      socket.send(JSON.stringify({ t: "res", id, ok: true, data: data ?? {} }));
    } catch (e) {
      socket.send(JSON.stringify({ t: "res", id, ok: false, error: (e as Error).message }));
    }
  }

  send(rec: object): void {
    this.sendText(JSON.stringify(rec));
  }

  sendText(text: string): void {
    this.socket?.send(text);
  }

  /** Something changed: the view gets what is new, a streaming item only as what it gained. */
  async patch({ state = {}, upsert = [], remove = [] }: { state?: Partial<ClientState>; upsert?: WireItem[]; remove?: string[] }): Promise<void> {
    Object.assign(this.state, state);
    const sent = upsert.map((item) => {
      const i = this.items.findIndex((x) => x.id === item.id);
      const before = this.items[i];
      if (before) this.items[i] = item;
      else this.items.push(item);
      return before && deltaKind(before) ? makeDelta(before, item) : item;
    });
    this.items = this.items.filter((x) => !remove.includes(x.id));
    this.send({ t: "patch", seq: ++this.seq, state, upsert: sent, remove });
    await settle();
  }

  /** The requests for one op. */
  requests(op: string): Record<string, any>[] {
    return this.asked.filter(([name]) => name === op).map(([, args]) => args);
  }
}

// ---- the chat --------------------------------------------------------------------

/** What a host says that it runs. One from before the launcher names no release. */
export type Build = { version: string; release?: string; build: string };

export type ChatOptions = {
  build?: Build;
  chat?: string;
  /** The chat is in a space of this server, and its host runs there. */
  server?: string;
  items?: WireItem[];
  state?: Partial<ClientState>;
  hasOlder?: boolean;
  /** The host's answers to the view's requests, by op. */
  answers?: Record<string, Answer>;
  /** More props for the chat's pane (session, hostEnv). */
  props?: Record<string, unknown>;
  /** What config.json says of the install on the chat's machine, where that isn't what the host runs. */
  installed?: { version?: string; release?: string; build?: string };
  /** The host is gone, and its registry entry still names it. */
  crashed?: boolean;
  /** With false, no host runs when the chat opens. */
  running?: boolean;
  /** With false, the test starts as the chat opens, not once it has drawn itself and its first timers are done. */
  atRest?: boolean;
  /** The size of the pane, in points of the window. */
  width?: number;
  height?: number;
};

const { PROTOCOL } = await import("../../herdr-app/mods/chat/connection.js");

const registry = (chat: string, server: string | null): string =>
  (server ? `${server}:.local/state/pi-chat/chats/${chat}.json` : `${app.appHome}/data/pi-chat/chats/${chat}.json`);

/** Herdr reaches this server over SSH, and each forward that ssh opens leads to the port that the host has there. */
function connectServer(name: string): void {
  const { onExec } = app;
  app.onHc = (args) => (args.join(" ") === "machine ls --json"
    ? ok(JSON.stringify({ machines: [{ id: "m1", name, target: `me@${name}`, state: "connected" }] })) : undefined);
  app.onExec = (command, args) => {
    const [, port, hostPort] = /^127\.0\.0\.1:(\d+):127\.0\.0\.1:(\d+)$/.exec(args[args.indexOf("-L") + 1] ?? "") ?? [];
    const host = app.servers.get(`ws://127.0.0.1:${hostPort}/`);
    if (args.includes("forward") && host) app.servers.set(`ws://127.0.0.1:${port}/`, host);
    return onExec(command, args);
  };
}

/** A tab whose root holds these panes. */
export const tab = (id: string, name: string, ...children: Node[]) => ({ id, name, root: { id: `${id}-root`, type: "row" as const, children } });
export const chatPane = (id: string, chat: string, props = {}): Node => ({ id, type: "block", content: { mod: "pi-chat", props: { chat, cwd: "/work", ...props } } });
export const terminalPane = (id: string, terminal: string, hidden = false): Node => ({ id, type: "block", ...(hidden ? { hidden } : {}), content: { terminal } });

/** Opens a chat in a tab of its own, with the view of this checkout. Unless told otherwise, its host runs in a hidden pane of that tab. */
export async function openChat(options: ChatOptions = {}): Promise<Chat> {
  const host = placeChat(options);
  const { default: HerdrChat } = await import("../../herdr-app/mods/chat/main.js");
  const view = new HerdrChat();
  view.init({ launcher: launcher() }, cx);
  await settle();
  const opened = new Chat(view, host, options);
  if (options.atRest ?? true) {
    void opened.screen;
    await pass(600);
  }
  return opened;
}

/** Opens a chat as openChat() does, but as the app does it: the launcher finds the view. */
export async function launchChat(options: ChatOptions = {}): Promise<Chat> {
  const host = placeChat(options);
  const { default: Launcher } = await import("../../herdr-app/mods/launcher/main.js");
  const view = new Launcher();
  view.init({}, cx);
  const opened = new Chat(view, host, options);
  await pass(600);
  void opened.screen;
  await pass(600);
  return opened;
}

/** The tab of a chat, its files and its host. */
function placeChat(options: ChatOptions): Host {
  const { chat = "c-1", server, running = true, props = {} } = options;
  const host = new Host(options);
  const here = (id: string) => (server ? `${server}/${id}` : id); // an id of the chat's machine, as this computer names it
  if (server) connectServer(server);
  const pane = chatPane(here("p1"), chat, props);
  app.props = pane.content!.props!;
  app.focusedPane = pane.id;
  app.files.set(server ? `${server}:.local/state/pi-chat/config.json` : `${app.appHome}/mods/pi-chat/config.json`, JSON.stringify({ host: "/opt/pi-chat/bin/herdr-chat-host", node: "/opt/node", pi: "pi", ...(options.installed ?? host.build) }));
  const panes = [pane];
  if (running) {
    const terminal = startTerminal({ argv: ["/opt/pi-chat/bin/herdr-chat-host", "serve"], status: "idle",
      labels: { "pi-chat.chat": chat, "herdr.space": "s1", "herdr.tab": "tab1" } });
    host.start(terminal.address);
    terminal.address = here(terminal.address);
    panes.push(terminalPane(here("p2"), terminal.address, true));
  }
  app.spaces = [{ id: here("s1"), name: "work", ...(server ? { machine: server } : {}), tabs: [tab(here("tab1"), "pi", ...panes)] }];
  if (options.crashed) host.stop();
  return host;
}

/** What the launcher gives to a view (herdr-app/mods/launcher/main.js). */
export const launcher = () => ({ release: "1.0.0", load: 1, state: null, attach: (_view: unknown) => {}, changeTo: (_release: string | null, _state: unknown) => {} });

export class Chat {
  readonly view: any;
  readonly host: Host;
  width: number;
  height: number;

  constructor(view: any, host: Host, { width = 900, height = 800 }: ChatOptions) {
    this.view = view;
    this.host = host;
    this.width = width;
    this.height = height;
  }

  private drawn: { screen: Screen; redraws: number; told: string } | null = null;

  /**
   * The chat as it was drawn last. As in Herdr, the view draws again only once it asked for that (`cx.notify()`),
   * or once something changed that the app tells it. It is told how large its parts came out, and may then ask again.
   */
  get screen(): Screen {
    for (let frame = 0; frame < 20; frame++) {
      const { redraws } = app;
      const told = JSON.stringify([app.spaces, app.terminals, app.focusedPane, app.zoomedPane, app.theme, app.settings, [...app.shared]]);
      if (this.drawn?.redraws !== redraws || this.drawn.told !== told) this.drawn = { screen: new Screen(this.view.render(cx)), redraws, told };
      if (this.view.renderError) throw new Error(`the chat can't be drawn: ${this.view.renderError}`);
      const { screen } = this.drawn;
      for (const { el } of screen.all((x) => "on_size_change" in x.handlers)) el.handlers.on_size_change!(this.sizeOf(el), cx);
      if (app.redraws === redraws) return screen;
    }
    throw new Error("the chat never comes to rest: it keeps asking to be drawn again");
  }

  private sizeOf(el: Element): { width: number; height: number } {
    if (el.props.id === "herdr-chat") return { width: this.width, height: this.height };
    if (["herdr-chat-timeline", "herdr-chat-subagent"].includes(el.props.id)) return { width: this.width, height: this.height - 150 };
    return { width: this.width, height: 40 };
  }

  get text(): string {
    return this.screen.text;
  }

  /** How often an icon of the chat's own is drawn. */
  marks(icon: string): number {
    return this.screen.all((el) => el.type === "svg" && el.args[0].endsWith(`/${icon}.svg`)).length;
  }

  /** What is typed in the composer. */
  get typed(): string {
    return (this.view.view ?? this.view).composer.value; // (the launcher's own view, or a view alone)
  }

  /** Types where the keyboard is. */
  async type(text: string): Promise<void> {
    for (const letter of text) {
      if (!(app.focus instanceof Field)) throw new Error("no text field has the keyboard");
      app.focus.replace(letter);
      await settle();
    }
  }

  /** Types a command and runs it: the first Enter takes it from the menu, where it is in the menu. */
  async command(line: string): Promise<void> {
    await this.type(line);
    await this.press("enter");
    if (this.typed) await this.press("enter");
    await settle();
  }

  async press(...chords: string[]): Promise<void> {
    for (const chord of chords) {
      this.screen.press(chord);
      await settle();
    }
  }

  /** Opens the list of the extensions' statuses, or closes it. */
  async openStatuses(): Promise<void> {
    this.screen.toggle("statuses");
    await settle();
  }

  /** Pastes into the composer when the clipboard holds no text. */
  async paste(): Promise<void> {
    this.view.composer.ta.report("paste_other");
    await settle();
  }

  /** Drops files on the chat. */
  async drop(...paths: string[]): Promise<void> {
    this.screen.all((el) => "on_drop" in el.handlers)[0]!.el.handlers.on_drop!({ paths }, cx);
    await settle();
  }

  async click(label: string): Promise<void> {
    this.screen.click(label);
    await settle();
  }
}
