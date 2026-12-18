// The host's pane, hidden. A chat's host terminal is a pane of the chat's
// tab, so Herdr lists it as an agent (the agents list, the tab and space
// dots, cmd-]/cmd-[, its own toasts), but that pane is marked `hidden: true`
// in the core's layout document ("herdr-app"): Herdr doesn't draw it and
// gives it no room, through splits, closes and restarts. No command reaches
// a pane's `hidden`, so the document is written here (doc.get, edit, doc.set
// with the version read; docs/dev/research/split-glitch.md §2–§3).
//
// A chat on a server has its tab in the server's document (`on`). That document
// leaves the server's prefix out of its ids (machine.js): the functions here take
// and return the ids that this computer uses, with the prefix.

import { exec, panes, spaces } from "herdr";
import { randomBytes } from "crypto";
import { bare, machineOf, qualify } from "./machine.js";

const HELLO = '{"jsonrpc":"2.0","id":1,"method":"hello","params":{"generation":1}}';
const q = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;

// One request over `hc connect`: its result, or a thrown error (`kind` set from the core's error data).
// `at` (epoch ms): connected first, the request is sent then (the process start doesn't delay it).
async function rpc(method, params, at = null) {
  const req = JSON.stringify({ jsonrpc: "2.0", id: 2, method, params });
  const wait = at ? `perl -MTime::HiRes=time,sleep -e '$d = $ARGV[0] - time; sleep($d) if $d > 0' ${(at / 1000).toFixed(3)}; ` : "";
  const r = await exec("/bin/sh", ["-c", `{ printf '%s\\n' ${q(HELLO)}; ${wait}printf '%s\\n' ${q(req)}; } | hc connect`]);
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || `hc connect: exit ${r.code}`);
  const res = r.stdout.trim().split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).find((x) => x?.id === 2);
  if (!res) throw new Error(`${method}: no answer`);
  if (res.error) throw Object.assign(new Error(res.error.message ?? `${method} failed`), { kind: res.error.data?.kind ?? null });
  return res.result;
}

// The layout document of `machine` (null: this computer's) and its version: {value, version}.
/** @param {string | null} [machine] */
export async function getDoc(machine = null) {
  const r = await rpc("doc.get", { name: "herdr-app", ...(machine ? { on: machine } : {}) });
  return { value: r?.value ?? null, version: r?.version ?? 0 };
}

// Write it if nobody wrote since `version` read it: the new version, else throws (kind "conflict").
/** @param {string | null} [machine] */
export async function setDoc(value, version, at = null, machine = null) {
  return (await rpc("doc.set", { name: "herdr-app", value, version, ...(machine ? { on: machine } : {}) }, at))?.version ?? null;
}

function walk(n, f, parent = null) {
  if (!n) return;
  f(n, parent);
  for (const c of n.children ?? []) walk(c, f, n);
}

// Where things are in `machine`'s document: the chat's own pane and the host's (`terminal`: its address).
// {chat: {pane, tab, space} | null, host: {pane, tab, space, hidden, px} | null}
/** @param {string | null} [machine] */
export function locate(doc, chat, terminal, machine = null) {
  let me = null, host = null;
  const q = (id) => qualify(machine, id);
  const term = terminal ? bare(terminal) : null;
  for (const s of doc?.spaces ?? []) for (const t of s.tabs ?? []) walk(t.root, (n) => {
    const c = n.content;
    if (c?.mod && c.props?.chat === chat && !me) me = { pane: q(n.id), tab: q(t.id), space: q(s.id) };
    if (term && c?.terminal === term && !host) host = { pane: q(n.id), tab: q(t.id), space: q(s.id), hidden: Boolean(n.hidden), px: n.size?.px ?? null };
  });
  return { chat: me, host };
}

// The edit that hides `terminal` in `tab`: its node marked hidden, or a
// hidden node appended to the tab's root. Returns what it did, or null when
// there's nothing to do (already hidden) or no such tab. The ids are the document's own, without a prefix.
export function hideIn(doc, tab, terminal) {
  let node = /** @type {any} */ (null);
  for (const s of doc?.spaces ?? []) for (const x of s.tabs ?? []) walk(x.root, (n) => { if (n.content?.terminal === terminal) node = n; });
  if (node) {
    if (node.hidden) return null;
    node.hidden = true;
    return { did: "flagged", pane: node.id };
  }
  const t = (doc?.spaces ?? []).flatMap((s) => s.tabs ?? []).find((x) => x.id === tab);
  if (!t?.root) return null;
  const block = { id: `p${randomBytes(16).toString("hex")}`, type: "block", hidden: true, content: { terminal } };
  // A tab's root is a container; a lone block (another client's shape) is wrapped in a row.
  if (!t.root.children) t.root = { id: `s${randomBytes(16).toString("hex")}`, type: "row", children: [t.root] };
  t.root.children.push(block);
  return { did: "added", pane: block.id };
}

// Whether the document holds what the app shows now: the same tabs and
// panes. The app writes its own changes a moment after it makes them, and a
// write of ours that lands first makes it take our document and drop its
// change (a new tab gone: "Layout changed elsewhere"). So ours waits until
// the app's latest change is in the document. The app's tabs and panes of
// `machine` are compared with that machine's document (`except`: a pane id of the document).
/** @param {string | null} [except] @param {string | null} [machine] */
export function inStep(doc, except = null, machine = null) {
  const docTabs = new Set(), docPanes = new Set();
  for (const s of doc?.spaces ?? []) for (const t of s.tabs ?? []) {
    docTabs.add(t.id);
    walk(t.root, (n) => { if (!n.children?.length && n.id !== except) docPanes.add(n.id); }); // the leaves: panes (`except`: the one we add)
  }
  const ours = (id) => machineOf(id) === machine;
  const appTabs = spaces().flatMap((s) => s.tabs.map((t) => t.id)).filter(ours).map(bare);
  const appPanes = panes().map((p) => p.pane).filter(ours).map(bare);
  return appTabs.length === docTabs.size && appTabs.every((t) => docTabs.has(t))
    && appPanes.length === docPanes.size && appPanes.every((p) => docPanes.has(p));
}

// Hide the host: read, edit, write with the version read; a conflict reads
// again (the edit is idempotent). {did: "flagged"|"added"|"already"|"waiting", pane} or throws.
// "waiting": the app has a change it hasn't written yet (inStep); nothing written.
// `beforeWrite()`: awaited between the edit and the write, it gives the time the write
// should land (main.js: just before the app's next read of the document), or false: not
// now. The app must not have moved meanwhile. The option `machine` names the machine whose document holds the tab (null: this computer).
/** @param {string} tab @param {string} terminal @param {{tries?: number, force?: boolean, beforeWrite?: (() => Promise<number | null | false>) | null, machine?: string | null}} [opts] */
export async function hideHost(tab, terminal, { tries = 4, force = false, beforeWrite = null, machine = null } = {}) {
  for (let i = 0; ; i++) {
    const { value, version } = await getDoc(machine);
    if (!value?.spaces) throw new Error("no layout document");
    if (!force && !inStep(value, null, machine)) return { did: "waiting", pane: null, tab };
    const edit = hideIn(value, bare(tab), bare(terminal));
    if (!edit) {
      const where = locate(value, null, terminal, machine).host;
      if (!where) throw new Error(`no tab ${tab} in the layout document`);
      return { did: "already", pane: where.pane, tab: where.tab };
    }
    let at = null;
    if (beforeWrite) {
      at = await beforeWrite();
      if (at === false && !force) return { did: "waiting", pane: null, tab };
      if (!force && !inStep(value, edit.did === "added" ? edit.pane : null, machine)) return { did: "waiting", pane: null, tab };
    }
    try {
      await setDoc(value, version, typeof at === "number" ? at : null, machine);
      return { ...edit, pane: qualify(machine, edit.pane), tab };
    } catch (e) {
      if (e?.kind !== "conflict" || i + 1 >= tries) throw e;
    }
  }
}
