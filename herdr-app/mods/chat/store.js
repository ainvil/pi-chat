// The client's copy of the chat: ChatState and the timeline items, applied
// from the host's snapshot and patch records (protocol.md "Records").
//
// `items` always runs up to the newest item. A jump to a turn far above them (`open`) puts a page
// of earlier items beside them, in `page`, and the timeline then shows that page (`shown`).
// Patches go on to `items`. Scrolling down fills the gap between the two, and once
// they meet, the page becomes the start of `items`. So no item is ever in both.

import { typedText } from "./util.js";
import { applyDelta } from "./delta.js";

export const EMPTY_STATE = {
  phase: "starting", error: null, cwd: "", sessionFile: null, sessionName: null, agentVersion: null,
  model: null, thinking: null, thinkingLevels: [], usage: null, queue: { steering: [], followUp: [] }, dialog: null,
  dialogsPending: 0, statuses: [], suggestion: null, closingQuestion: null, widgets: [], title: null, editorText: null, commands: [],
  handoff: null, conflict: null, git: null, historyPending: false,
};

// Ids are a letter and a number in base 36 that grows with each item of a host (host/timeline.ts `newId`).
export const older = (a, b) => parseInt(a.id.slice(1), 36) < parseInt(b.id.slice(1), 36);

export class Store {
  constructor() {
    this.state = { ...EMPTY_STATE };
    this.items = [];
    this.index = new Map();
    this.hasOlder = false;
    this.page = null; // {items, hasOlder}: earlier items, apart from `items`
    this.host = null; // the host process that the items are from: another one counts its ids from 1 again
    this.seq = null;
    this.version = 0; // bumps on every change
    this.snapshots = 0;
    this.loaded = false;
    // The conversation from before a host restart, shown until the new host has the history (`held`).
    this.held = false;
  }

  reindex() {
    this.index = new Map(this.items.map((it, i) => [it.id, i]));
  }

  // A host that is still loading the session's history (state.historyPending) sends an empty
  // timeline. A conversation already shown stays until the history arrives: a restarted host
  // never blanks the chat. Its items' ids are its own (a new host counts from 1), so while held,
  // only its state applies.
  // From the same host, with ids we know, it is the same conversation after a lost connection:
  // the earlier items stay, so a person reading them keeps their place. Returns whether it is the same.
  snapshot(rec, host = null) {
    let same = true;
    this.state = { ...EMPTY_STATE, ...(rec.state ?? {}) };
    this.seq = rec.seq ?? null;
    this.held = Boolean(this.state.historyPending) && this.items.some((it) => it.kind !== "notice");
    if (!this.held) {
      const items = rec.items ?? [];
      // A notice can move on into another conversation (one from the start of the agent), so it says nothing.
      same = host !== null && host === this.host && items.some((it) => it.kind !== "notice" && this.index.has(it.id));
      const at = same ? this.index.get(items[0].id) ?? -1 : -1;
      if (at < 0) this.hasOlder = Boolean(rec.hasOlder);
      this.items = at > 0 ? [...this.items.slice(0, at), ...items] : items;
      if (!same) this.page = null;
      this.host = host;
    }
    this.reindex();
    if (this.page) this.open(this.page.items, this.page.hasOlder); // they may meet now
    this.snapshots++;
    this.loaded = true;
    this.version++;
    return same;
  }

  // false: a gap in seq (the caller resyncs for a fresh snapshot).
  patch(rec) {
    if (this.seq != null && rec.seq != null && rec.seq !== this.seq + 1) return false;
    this.seq = rec.seq ?? this.seq;
    if (rec.state) {
      const next = { ...this.state };
      for (const [k, v] of Object.entries(rec.state)) next[k] = v;
      this.state = next;
    }
    if (this.held) {
      this.version++;
      return true;
    }
    for (const it of rec.upsert ?? []) {
      const i = this.index.get(it.id);
      const k = i === undefined && this.page ? this.page.items.findIndex((x) => x.id === it.id) : -1;
      if (k >= 0) {
        this.page.items[k] = it.d === 1 ? applyDelta(this.page.items[k], it) : it;
      } else if (it.d === 1) {
        if (i === undefined) return false; // a delta for an item we lack: resync
        this.items[i] = applyDelta(this.items[i], it);
      } else if (i === undefined) {
        // An earlier item that isn't loaded, as when the host draws its diagram again: it comes with its page.
        if (this.items.length && older(it, this.items[0])) continue;
        this.index.set(it.id, this.items.length);
        this.items.push(it);
      } else this.items[i] = it;
    }
    if (rec.remove?.length) {
      const gone = new Set(rec.remove);
      this.items = this.items.filter((it) => !gone.has(it.id));
      if (this.page) this.page.items = this.page.items.filter((it) => !gone.has(it.id));
      if (!this.page?.items.length) this.page = null;
      this.reindex();
    }
    this.version++;
    return true;
  }

  // What the timeline shows: the page of earlier items, else those up to the newest.
  get shown() {
    return this.page ?? this;
  }

  // Older items from `history`, in front of the shown ones.
  prepend(items, hasOlder) {
    const list = this.shown;
    const known = new Set(list.items.map((it) => it.id));
    list.items = [...items.filter((it) => !known.has(it.id)), ...list.items];
    list.hasOlder = Boolean(hasOlder);
    this.reindex();
    this.version++;
  }

  // Newer items from `history`, after the page.
  append(items) {
    const known = new Set(this.page.items.map((it) => it.id));
    const all = [...this.page.items, ...items.filter((it) => !known.has(it.id))];
    if (all.some((it) => this.index.has(it.id))) this.open(all, this.page.hasOlder);
    else this.page.items = all;
    this.version++;
  }

  // Shows these earlier items. If they reach `items`, they go in front of them instead.
  open(items, hasOlder) {
    const meet = items.findIndex((it) => this.index.has(it.id));
    if (meet < 0) this.page = { items, hasOlder: Boolean(hasOlder) };
    else {
      this.page = null;
      if (meet > 0) {
        this.items = [...items.slice(0, meet), ...this.items.slice(this.index.get(items[meet].id))];
        this.hasOlder = Boolean(hasOlder);
      }
    }
    this.reindex();
    this.version++;
  }

  // Back to the items up to the newest.
  closePage() {
    this.page = null;
    this.version++;
  }

  get(id) {
    const i = this.index.get(id);
    return i !== undefined ? this.items[i] : this.page?.items.find((it) => it.id === id) ?? null;
  }

  working() {
    return this.state.phase === "working" || this.state.phase === "compacting";
  }

  // The prompts the user sent from the composer, newest first (for Up).
  sentPrompts() {
    const out = [];
    for (let i = this.items.length - 1; i >= 0; i--) {
      const it = this.items[i];
      const text = it.kind === "user" ? typedText(it) : "";
      if (it.kind === "user" && (it.source === "composer" || it.source === "queued") && text && out[out.length - 1] !== text) out.push(text);
    }
    return out;
  }

  lastAssistantText() {
    for (let i = this.items.length - 1; i >= 0; i--) if (this.items[i].kind === "assistant" && this.items[i].text) return this.items[i].text;
    return null;
  }
}
