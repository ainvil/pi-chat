// Timeline items → the rows the timeline draws (visual-v2.md §5, §6):
// - consecutive tool and thinking items of one response fold into a work
//   group (`g-<first id>`); a lone one stays a row of its own, and so does
//   each chat that the agent proposed, which waits for a click;
// - assistant messages that only carried tool calls (no text) are hidden,
//   and so are info notifies (the toast says it);
// - the last assistant row of a finished run carries the run's footer
//   (model · time · tokens · cost), or a footer row follows the run: `run` has the
//   ids of its rows, which are `footed`, since it shows while the pointer is over any of them;
// - while Pi works (or waits on a dialog), an activity row comes last;
// - an extension's notify repeated word for word (after a resume) shows once.
// Pure: the view calls it on every render (O(items)).

export function visible(it) {
  if (it.kind === "assistant") {
    if (it.text?.trim() || it.error) return true; // streaming with no text yet: the activity row says so
    return it.stopReason === "aborted" || it.stopReason === "length" || it.stopReason === "error";
  }
  if (it.kind === "notice" && it.source === "notify" && it.level === "info") return false;
  return true;
}

const isWork = (it) => it.kind === "thinking" || (it.kind === "tool" && it.detail?.type !== "proposal");

// A work group's open state when the person hasn't chosen: open when a step
// failed (the cards say what), else closed.
export function defaultOpen(r) {
  return r.items.some((x) => x.status === "error");
}

const atWork = (it) => (it.kind === "thinking" ? Boolean(it.streaming) : it.kind === "tool" && (it.status === "running" || it.status === "pending"));

// The cards a work group shows: all of them while open; closed, the ones at
// work, so a streaming thinking always has its seconds on screen.
export function groupCards(r, open) {
  return open ? r.items : r.items.filter(atWork);
}

// The timeline's rows for the items and a ChatState: {id, kind: "item"|"group"|"footer"|"activity", ...}.
// `more`: newer items exist that aren't in `items`, so the last run may go on, and the activity isn't here.
export function buildRows(items, state, more = false) {
  const rows = [];
  let group = null;
  const notified = new Set();
  const flush = () => {
    if (!group) return;
    if (group.length === 1) rows.push({ id: group[0].id, kind: "item", item: group[0] });
    else rows.push({ id: `g-${group[0].id}`, kind: "group", items: group });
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
  flush();
  const working = state.phase === "working" || state.phase === "compacting";
  endRun(!working && !more);
  if (!more && (working || state.dialog)) rows.push({ id: "activity", kind: "activity" });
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
  let thinking = 0, failed = false, running = false, start = Infinity, end = 0;
  for (const it of items) {
    start = Math.min(start, it.ts ?? Infinity);
    end = Math.max(end, (it.ts ?? 0) + (it.durationMs ?? 0));
    if (it.kind === "thinking") {
      thinking++;
      if (it.streaming) running = true;
      continue;
    }
    const k = it.detail?.type;
    if (VERB[k]) {
      if (paths[k] && it.detail.path) paths[k].add(it.detail.path);
      n[k] = (n[k] ?? 0) + 1;
    } else {
      const name = [it.detail?.server, it.detail?.tool ?? it.name].filter(Boolean).join(" ");
      used.set(name, (used.get(name) ?? 0) + 1);
    }
    if (it.status === "error") failed = true;
    if (it.status === "running" || it.status === "pending") running = true;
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
  return { text, failed, running, ms: end > start && start !== Infinity ? end - start : null };
}
