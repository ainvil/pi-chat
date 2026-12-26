// Timeline items → the rows the timeline draws (visual-v2.md §5, §6):
// - consecutive tool and thinking items of one response fold into a work
//   group (`g-<first id>`); a lone one is a row of its own once the work is done,
//   and so are each chat that the agent proposed, which waits for a click, and each
//   question that the model asked, once it is over;
// - while Pi works, the group it works in is `live`: its row says what Pi does now;
// - assistant messages that only carried tool calls (no text) are hidden,
//   and so are info notifies (the toast says it), and a question still open (its dialog shows it);
// - the last assistant row of a finished run carries the run's footer
//   (model · time · tokens · cost), or a footer row follows the run: `run` has the
//   ids of its rows, which are `footed`, since it shows while the pointer is over any of them;
// - an activity row comes last while Pi works and no group is live, compacts, or waits on a dialog;
// - an extension's notify repeated word for word (after a resume) shows once.
// Pure: the view calls it on every render (O(items)).

import { baseName, secsSince } from "./util.js";

export function visible(it) {
  if (it.kind === "assistant") {
    if (it.text?.trim() || it.error) return true; // streaming with no text yet: the activity row says so
    return it.stopReason === "aborted" || it.stopReason === "length" || it.stopReason === "error";
  }
  if (it.kind === "notice" && it.source === "notify" && it.level === "info") return false;
  // Also another extension's tool of that name: until it ends, nothing tells the two apart. The row of the current work then says "Working".
  if (it.kind === "tool" && it.name === "ask_user" && atWork(it)) return false;
  return true;
}

const isWork = (it) => it.kind === "thinking" || (it.kind === "tool" && it.detail?.type !== "question" && it.detail?.type !== "proposal");

// A work group's open state when the person hasn't chosen: open when a step
// failed (the cards say what), else closed. A live one stays closed: Pi often
// goes on after a failure, and the cards would push the text up at each step.
export function defaultOpen(r) {
  return !r.live && r.items.some((x) => x.status === "error");
}

const atWork = (it) => (it.kind === "thinking" ? Boolean(it.streaming) : it.kind === "tool" && (it.status === "running" || it.status === "pending"));

// The timeline's rows for the items and a ChatState: {id, kind: "item"|"group"|"footer"|"activity", ...}.
// A group is live while one of its steps is at work, and between two steps: Pi works, and nothing came after the group.
// `more`: newer items exist that aren't in `items`, so the last run may go on, and the activity isn't here.
export function buildRows(items, state, more = false) {
  /** @type {any[]} */
  const rows = [];
  let group = null;
  const notified = new Set();
  const flush = (goesOn = false) => {
    if (!group) return;
    const live = goesOn || group.some(atWork);
    if (group.length === 1 && !live) rows.push({ id: group[0].id, kind: "item", item: group[0] });
    else rows.push({ id: `g-${group[0].id}`, kind: "group", items: group, live });
    group = null;
  };
  // Runs: from one user message to the next. The footer goes on the run's last row.
  let run = null;
  const endRun = (done) => {
    if (!run) return;
    const r = run;
    run = null;
    if (!done || !r.assistants.length) return;
    const foot = footerOf(r.assistants);
    if (!foot) return;
    const last = rows[rows.length - 1];
    if (last?.kind === "item" && last.item.kind === "assistant") last.footer = foot;
    else {
      const own = [];
      for (let i = rows.length - 1; i >= 0 && rows[i].item?.kind !== "user"; i--) {
        rows[i].footed = true;
        own.push(rows[i].id);
      }
      rows.push({ id: `f-${r.assistants[r.assistants.length - 1].id}`, kind: "footer", footer: foot, run: own });
    }
  };
  for (const it of items) {
    if (it.kind === "user") {
      flush();
      endRun(true);
      run = { assistants: [] };
    }
    // An extension's notify that repeats an earlier one word for word (a startup
    // warning again after a resume): the first one says it.
    if (it.kind === "notice" && it.source === "notify") {
      const key = `${it.level}:${it.text ?? (it.spans ?? []).map((x) => x.text).join("")}`;
      if (notified.has(key)) continue;
      notified.add(key);
    }
    if (it.kind === "assistant") (run ??= { assistants: [] }).assistants.push(it);
    if (!visible(it)) continue;
    if (isWork(it)) {
      (group ??= []).push(it);
      continue;
    }
    flush();
    rows.push({ id: it.id, kind: "item", item: it });
  }
  const working = state.phase === "working", compacting = state.phase === "compacting";
  flush(working && !more);
  endRun(!working && !compacting && !more);
  if (!more && (compacting || state.dialog || (working && !rows.some((r) => r.live)))) rows.push({ id: "activity", kind: "activity" });
  return rows;
}

// The run's footer: its assistant messages' model, time, tokens and cost.
function footerOf(list) {
  let ms = 0, out = 0, inp = 0, cache = 0, cost = null, model = null, any = false;
  for (const a of list) {
    if (a.streaming) return null;
    if (a.model) model = a.model;
    if (a.durationMs != null) { ms += a.durationMs; any = true; }
    if (a.usage) {
      any = true;
      out += a.usage.output ?? 0;
      inp += a.usage.input ?? 0;
      cache += (a.usage.cacheRead ?? 0) + (a.usage.cacheWrite ?? 0);
      if (a.usage.cost != null) cost = (cost ?? 0) + a.usage.cost;
    }
  }
  if (!any && !model) return null;
  return { model, ms: any ? ms : null, output: out, input: inp, cache, cost };
}

const VERB = {
  bash: ["Ran", "command"], read: ["read", "file"], edit: ["edited", "file"], write: ["wrote", "file"],
  search: ["searched", "time"],
};

// A tool that Pi doesn't bring itself: "web_fetch", or "github search" on an MCP server.
const toolName = (it) => [it.detail?.server, it.detail?.tool ?? it.name].filter(Boolean).join(" ");

// What a call does while it runs: "Running npm test", "Reading rows.js", "Using web_fetch".
// Pi may still be writing the call: then it has no command or path yet.
function doing(it) {
  const d = it.detail;
  const file = baseName(d?.path) || "a file";
  switch (d?.type) {
    case "bash": return `Running ${it.title.replace(/^\$ ?/, "") || "a command"}`;
    case "read": return `Reading ${file}`;
    case "edit": return `Editing ${file}`;
    case "write": return `Writing ${file}`;
    case "search": return d.query ? `Searching for ${d.query}` : d.path ? `Searching ${baseName(d.path) || d.path}` : "Searching";
    default: return `Using ${toolName(it)}`;
  }
}

const startOf = (it) => it.startedAt ?? it.ts;

// What a live group's row says at `now`: {text, secs, step}. Of several calls that run, it names the one that
// started last. A call that waits for its turn, or that Pi still writes, counts only if none runs.
// Between two steps, `step` and `secs` are null.
export function currentWork(items, now) {
  const running = items.filter((it) => it.status === "running");
  const step = running.length ? running.reduce((a, b) => (startOf(b) >= startOf(a) ? b : a)) : items.filter(atWork).at(-1) ?? null;
  if (!step) return { text: "Working", secs: null, step };
  return { text: step.kind === "thinking" ? "Thinking…" : doing(step), secs: secsSince(startOf(step), now), step };
}

// The tools that Pi doesn't bring itself, in the order of their first call: "used web_fetch 2 times".
// Of more than three, the first two have their names and the others a number. The map `used` holds the calls of each.
function usedTools(used) {
  const all = [...used];
  const named = all.length > 3 ? all.slice(0, 2) : all;
  const parts = named.map(([name, calls]) => `used ${name}${calls === 1 ? "" : ` ${calls} times`}`);
  if (named.length < all.length) parts.push(`used ${all.length - named.length} other tools`);
  return parts;
}

// A work group's summary: "Ran 3 commands · read 2 files · used web_fetch", its
// span of time, and its worst status.
export function groupSummary(items) {
  const n = {};
  const used = new Map();
  const paths = { edit: new Set(), write: new Set(), read: new Set() };
  let thinking = 0, failed = false, start = Infinity, end = 0;
  for (const it of items) {
    start = Math.min(start, it.ts ?? Infinity);
    end = Math.max(end, (startOf(it) ?? 0) + (it.durationMs ?? 0));
    if (it.kind === "thinking") {
      thinking++;
      continue;
    }
    const k = it.detail?.type;
    if (VERB[k]) {
      if (paths[k] && it.detail.path) paths[k].add(it.detail.path);
      n[k] = (n[k] ?? 0) + 1;
    } else {
      const name = toolName(it);
      used.set(name, (used.get(name) ?? 0) + 1);
    }
    if (it.status === "error") failed = true;
  }
  const parts = [];
  for (const k of Object.keys(VERB)) {
    if (!n[k]) continue;
    const c = paths[k]?.size || n[k];
    const [verb, noun] = VERB[k];
    parts.push(`${verb} ${c} ${noun}${c === 1 ? "" : "s"}`);
  }
  parts.push(...usedTools(used));
  if (!parts.length && thinking) parts.push("Thought");
  let text = parts.join(" · ");
  text = text.charAt(0).toUpperCase() + text.slice(1);
  return { text, failed, ms: end > start && start !== Infinity ? end - start : null };
}
