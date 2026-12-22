// /resume's list: every session of a scope, newest first, searched by name,
// first message, folder and the text of its messages. The adapter says where
// sessions come from (SessionSource); the catalog reads them, remembers what
// each file holds until it changes, and answers a query from that. A pass over
// files and a search yield between sessions, so a long one (every Pi session
// ever) never holds up the agent's events; the client asks again while
// `loading` says how far it got.
// The text of 2,600 sessions is about 85 MB, and each chat has its own host. So
// a host forgets it all once nobody has asked for the list for a while.
import { statSync } from "node:fs";
import { realDir } from "./jsonl.ts";
import type { SessionContent, SessionInfo, SessionScope, SessionSource } from "./providers/types.ts";

/** The piece of a message that a search found, on one line, in parts: `hit` marks the words searched for. */
export type Match = { text: string; hit?: true }[];
/** `match`: only when a message of the session is why it was found. */
export type ListedSession = SessionInfo & { here: boolean; match?: Match };
/** `loading`: null once every session has been read. */
export type SessionList = { sessions: ListedSession[]; loading: { done: number; total: number } | null };

type Pass = { done: number; total: number; found: SessionContent[]; finished: boolean; error: unknown; ended: Promise<void> };

/** How long a request waits for its pass before answering with what's there. */
const ANSWER_WITHIN_MS = 150;
/** The longest a pass or a search runs before letting other work in. */
const SLICE_MS = 15;
/** How long after the last request the host keeps what it read. */
const KEEP_MS = 5 * 60_000;
/** A match: how much of the message comes before the first word found, and from there on. */
const MATCH_LEAD = 24;
const MATCH_LENGTH = 160;

/** Call it between two pieces of work: it lets other work in once SLICE_MS have passed. */
function slices(): () => Promise<void> {
  let since = Date.now();
  return async () => {
    if (Date.now() - since <= SLICE_MS) return;
    await new Promise((r) => setImmediate(r));
    since = Date.now();
  };
}

export class SessionCatalog {
  private known = new Map<string, { size: number; mtime: number; content: SessionContent | null }>();
  private passes = new Map<SessionScope, Pass>();
  private reals = new Map<string, string>(); // a session's folder → resolved
  private forget: NodeJS.Timeout | undefined;
  private asked = new Map<string, object>(); // a chat view → its newest request
  private source: SessionSource;
  private cwd: string; // resolved
  private current: () => string | null;

  constructor(source: SessionSource, cwd: string, current: () => string | null) {
    this.source = source;
    this.cwd = realDir(cwd);
    this.current = current;
  }

  /**
   * `refresh`: look again (the picker opening); else answer from the last pass of
   * this scope, or start one. `query`: see `search`. `view`: who asks. Its next
   * request ends a search that still runs, and that one fails: a person who types asks at each key.
   * Every match: a few thousand rows are ~1 MB, and the picker shows a window of them.
   */
  async list(scope: SessionScope, { query = "", refresh = false, view }: { query?: string; refresh?: boolean; view?: string } = {}): Promise<SessionList> {
    clearTimeout(this.forget);
    this.forget = setTimeout(() => {
      this.known.clear();
      this.passes.clear();
    }, KEEP_MS).unref();
    const request = {};
    if (view) this.asked.set(view, request);
    const replaced = () => view !== undefined && this.asked.get(view) !== request;
    let pass = this.passes.get(scope);
    if (!pass || (refresh && pass.finished)) {
      pass = this.start(scope);
      this.passes.set(scope, pass);
    }
    if (!pass.finished) await Promise.race([pass.ended, new Promise((r) => setTimeout(r, ANSWER_WITHIN_MS))]);
    if (pass.error) {
      this.passes.delete(scope);
      throw pass.error;
    }
    const loading = pass.finished ? null : { done: pass.done, total: pass.total };
    let found = [...pass.found];
    if (scope === "cwd") found = found.filter((s) => this.here(s.info));
    // In this folder's list every row has this folder: a word from its path would match them all.
    const rows = await search(found.sort((a, b) => b.info.modified - a.info.modified), query, { folder: scope === "all", replaced });
    return { sessions: rows.map((s) => ({ ...s, here: this.here(s) })), loading };
  }

  private here(s: SessionInfo): boolean {
    return !s.cwd || this.real(s.cwd) === this.cwd;
  }

  private real(dir: string): string {
    let r = this.reals.get(dir);
    if (r === undefined) this.reals.set(dir, (r = realDir(dir)));
    return r;
  }

  private start(scope: SessionScope): Pass {
    const pass: Pass = { done: 0, total: 0, found: [], finished: false, error: null, ended: Promise.resolve() };
    pass.ended = this.read(scope, pass)
      .catch((e) => void (pass.error = e))
      .finally(() => void (pass.finished = true));
    return pass;
  }

  private async read(scope: SessionScope, pass: Pass): Promise<void> {
    const files: { path: string; size: number; mtime: number }[] = [];
    for (const path of new Set(this.source.files(this.current(), scope))) {
      try {
        const st = statSync(path);
        files.push({ path, size: st.size, mtime: st.mtimeMs });
      } catch {}
    }
    files.sort((a, b) => b.mtime - a.mtime);
    pass.total = files.length;
    const pause = slices();
    for (const f of files) {
      let k = this.known.get(f.path);
      if (!k || k.size !== f.size || k.mtime !== f.mtime) {
        k = { size: f.size, mtime: f.mtime, content: this.source.describe(f.path) };
        this.known.set(f.path, k);
      }
      if (k.content && k.content.info.messageCount !== 0) pass.found.push(k.content);
      pass.done++;
      await pause();
    }
    // Every folder's files: what isn't there any more is forgotten.
    if (scope === "all") {
      const seen = new Set(files.map((f) => f.path));
      for (const p of this.known.keys()) if (!seen.has(p)) this.known.delete(p);
    }
  }
}

/**
 * The sessions that have every word of `query`, newest first in and out: first those
 * with all words in the name or first message, then those with a match in a message,
 * then those only in the folder (`folder`). One message must have all words, except
 * those that the name, first message or folder has.
 */
async function search(list: SessionContent[], query: string, { folder, replaced }: { folder: boolean; replaced: () => boolean }): Promise<(SessionInfo & { match?: Match })[]> {
  const words = [...new Set(query.toLowerCase().split(/\s+/).filter(Boolean))].map((w) => new RegExp(w.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&"), "i"));
  if (!words.length) return list.map((s) => s.info);
  const inTitle: (SessionInfo & { match?: Match })[] = [];
  const inMessage: (SessionInfo & { match: Match })[] = [];
  const inFolder: SessionInfo[] = [];
  const pause = slices();
  for (const { info, messages } of list) {
    await pause();
    if (replaced()) throw new Error("A newer search replaced this one");
    const about = `${info.name ?? ""}\n${info.firstMessage}`;
    let missing = words.filter((w) => !w.test(about));
    if (!missing.length) {
      inTitle.push(info);
      continue;
    }
    // The row shows only the start of the first message: further on, it needs the match too.
    if (messages.length && missing.every((w) => w.test(messages[0]!))) {
      inTitle.push({ ...info, match: matchIn(messages[0]!, words) });
      continue;
    }
    if (folder && info.cwd) missing = missing.filter((w) => !w.test(info.cwd!));
    // The last such message: the one nearest to where the session opens.
    const withAll = (ws: RegExp[]) => messages.findLast((m) => ws.every((w) => w.test(m)));
    const message = withAll(words) ?? (missing.length && missing.length < words.length ? withAll(missing) : undefined);
    if (message !== undefined) inMessage.push({ ...info, match: matchIn(message, words) });
    else if (!missing.length) inFolder.push(info);
  }
  return [...inTitle, ...inMessage, ...inFolder];
}

/** The piece of `message` with the most of `words`, the first if several have as many. */
function matchIn(message: string, words: RegExp[]): Match {
  // The longest first: of "test" and "tests", the one that marks more.
  const any = words.map((w) => w.source).sort((a, b) => b.length - a.length).join("|");
  let start = 0;
  let end = 0;
  let most = 0;
  for (const m of message.matchAll(new RegExp(any, "gi"))) {
    const to = m.index + Math.max(MATCH_LENGTH, m[0].length);
    const piece = message.slice(m.index, to);
    const n = words.filter((w) => w.test(piece)).length;
    if (n > most) [start, end, most] = [m.index, to, n];
    if (n === words.length) break;
  }
  // From the start of a word if the lead has a space, and never half of a character (a surrogate pair).
  const from = Math.max(0, start - MATCH_LEAD);
  let lead = message.slice(from, start);
  if (from > 0) lead = `…${lead.replace(/^\S*\s+/, "").replace(/^[\uDC00-\uDFFF]/, "")}`;
  const rest = message.slice(start, end).replace(/[\uD800-\uDBFF]$/, "") + (end < message.length ? "…" : "");
  return `${lead}${rest}`.replace(/\s+/g, " ").split(new RegExp(`(${any})`, "i"))
    .map((text, i) => (i % 2 ? { text, hit: true as const } : { text })).filter((p) => p.text);
}
