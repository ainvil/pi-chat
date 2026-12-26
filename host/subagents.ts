// The conversations of subagents that chat views have open (protocol.md v3.19).
// A subagent's session belongs to the agent's own process, so the host only reads its file.
import type { SessionTail, Subagent } from "./providers/types.ts";
import type { Item, Timeline } from "./timeline.ts";

const POLL_MS = 300;
/** How long a conversation that no chat view shows any more is kept, so that a view that lost its connection finds it again with the same item ids. */
const KEEP_MS = 10 * 60_000;

/** What a chat view needs to know of the subagent besides its items. */
export type SubagentState = { phase: "working" | "idle"; cwd: string | null };

type Open = {
  timeline: Timeline;
  tail: SessionTail;
  file: string;
  /** How many chat views show it. */
  views: number;
  /** Reads the file again and again while a view shows it. Without a view, it drops the conversation later. */
  timer?: NodeJS.Timeout;
  /** Whether reading the file has failed: what is new in it is lost. */
  failed: boolean;
  /** The state as the chat views have it. */
  state: SubagentState;
};

export type SubagentsOptions = {
  tail: (file: string) => SessionTail;
  newTimeline: () => Timeline;
  /** The timeline got new events from the file. */
  added: (t: Timeline) => void;
  /** The timeline isn't shown any more. */
  dropped: (t: Timeline) => void;
  /** The conversation went on: `items` are those that changed. */
  changed: (id: string, state: Partial<SubagentState>, items: Item[]) => void;
  /** The subagent goes on in another file, so its conversation starts over. */
  replaced: (id: string) => void;
  log: (msg: string) => void;
};

export class Subagents {
  private o: SubagentsOptions;
  /** Every subagent that the chat has listed. It stays after it has left the list, so that a view that lost its connection can open it again. */
  private known = new Map<string, Subagent>();
  private opened = new Map<string, Open>();

  constructor(o: SubagentsOptions) {
    this.o = o;
  }

  /** Takes the chat's list of subagents. One that isn't in it any more has ended. */
  setList(list: Subagent[]): void {
    for (const a of this.known.values()) a.running = false;
    for (const a of list) this.known.set(a.id, { ...a });
    for (const [id, open] of this.opened) {
      if (!open.views) continue;
      const { sessionFile } = this.known.get(id)!;
      if (sessionFile && sessionFile !== open.file) { // another session resumed the subagent, in a copy of its file
        this.startOver(open, sessionFile);
        this.poll(id, open, false);
        this.o.replaced(id);
      } else this.poll(id, open);
    }
  }

  /** The timelines of the open ones. */
  timelines(): Timeline[] {
    return [...this.opened.values()].map((x) => x.timeline);
  }

  /** Sends the items that `which` picks again, as when their diagrams get other colors. */
  touch(which: (it: Item) => boolean): void {
    for (const [id, { timeline, views }] of this.opened) {
      if (!views) continue;
      const items = timeline.items.filter(which);
      if (items.length) this.o.changed(id, {}, items);
    }
  }

  /** A view opens the subagent. It has to close it again. */
  open(id: string): void {
    const file = this.known.get(id)?.sessionFile;
    if (!file) throw new Error("This subagent has no conversation to open.");
    let open = this.opened.get(id);
    if (open && open.file !== file) this.startOver(open, file);
    open ??= { ...this.fresh(file), views: 0 };
    if (!open.views) {
      this.read(id, open, false);
      clearInterval(open.timer);
      this.opened.set(id, open);
      open.timer = setInterval(() => this.poll(id, open), POLL_MS);
    }
    open.views++;
  }

  close(id: string): void {
    const open = this.opened.get(id);
    if (!open || --open.views > 0) return;
    clearInterval(open.timer);
    const drop = () => {
      this.opened.delete(id);
      this.o.dropped(open.timeline);
    };
    if (open.failed) drop();
    else open.timer = setTimeout(drop, KEEP_MS);
  }

  /** An open subagent. */
  get(id: string): { name: string; state: SubagentState; timeline: Timeline } {
    const open = this.opened.get(id);
    if (!open?.views) throw new Error("This subagent's conversation isn't open.");
    return { name: this.known.get(id)!.name, state: open.state, timeline: open.timeline };
  }

  private fresh(file: string) {
    return { file, tail: this.o.tail(file), timeline: this.o.newTimeline(), state: { phase: "idle", cwd: null } as SubagentState, failed: false };
  }

  private startOver(open: Open, file: string): void {
    this.o.dropped(open.timeline);
    Object.assign(open, this.fresh(file));
  }

  /** Reads what is new. If that fails, the conversation says so and stays as it is. */
  private poll(id: string, open: Open, tell = true): void {
    if (!open.failed) {
      try {
        return this.read(id, open, tell);
      } catch (e) {
        const why = e instanceof Error ? e.message : String(e);
        this.o.log(`subagent ${id}: ${why}`);
        open.failed = true;
        open.timeline.apply({ type: "notice", level: "error", text: `Couldn't read the rest of this conversation: ${why}`, source: "host" });
      }
    }
    this.update(id, open, tell);
  }

  private read(id: string, open: Open, tell: boolean): void {
    const events = open.tail.read();
    if (open.tail.cwd) open.timeline.cwd = open.tail.cwd;
    for (const ev of events) open.timeline.apply(ev);
    if (events.length) this.o.added(open.timeline);
    this.update(id, open, tell);
  }

  /** Takes over whether the subagent runs, and tells the chat views what has changed, unless `tell` is false: they get the whole conversation then. */
  private update(id: string, open: Open, tell: boolean): void {
    const { timeline: t, tail } = open;
    const { running } = this.known.get(id)!;
    // While the subagent works, a tool call without a result is still running.
    if (!running) t.closeUnanswered();
    const now: SubagentState = { phase: running ? "working" : "idle", cwd: tail.cwd };
    const state: Partial<SubagentState> = {
      ...(now.phase !== open.state.phase ? { phase: now.phase } : {}), ...(now.cwd !== open.state.cwd ? { cwd: now.cwd } : {}),
    };
    open.state = now;
    const items = t.items.filter((it) => t.dirty.has(it.id));
    t.dirty.clear();
    if (tell && (items.length || Object.keys(state).length)) this.o.changed(id, state, items);
  }
}
