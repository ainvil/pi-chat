// Where a chat lives, for certain. `props()` names no pane and `panes()`
// lists mod panes without their props, so `focused()` was the only clue,
// and a chat that started while another tab had focus took that tab (two
// hosts in one tab). The core's layout
// document ("herdr-app", the one the app saves) has every mod pane with its
// props: the pane whose props name this chat is this chat's.

//
// A chat on a server has its pane in the server's document. Its props can't
// name the server: every Mac shares them, and each Mac chooses its own name for
// the server. So the chat looks through the document of every machine.

import { machines } from "herdr";
import { getDoc } from "./hostpane.js";
import { qualify } from "./machine.js";

// The layout document of `machine` (null: this computer's), or null (no hc, no core).
/** @param {string | null} [machine] */
export async function readDoc(machine = null) {
  return (await getDoc(machine)).value;
}

// The machines whose layout documents the app has: null for this computer, then the servers' names.
// A server whose document the app can't read now (offline, still loading) is left out.
export function readyMachines() {
  let list = [];
  try {
    list = machines() ?? [];
  } catch {}
  const servers = list.filter((m) => m.name && m.layout === "ready").map((m) => m.name);
  return [null, ...servers];
}

// The layout document of each machine in `list`: [{machine, doc}] for the ones that could be read,
// and `errors`: [{machine, error}] for the others.
export async function readDocs(list = readyMachines()) {
  const docs = [], errors = [];
  for (const machine of list) {
    try {
      docs.push({ machine, doc: await readDoc(machine) });
    } catch (e) {
      errors.push({ machine, error: e });
    }
  }
  return { docs, errors };
}

// Every mod pane of `mod` in `machine`'s document: [{pane, tab, space, machine, props}], with this computer's ids.
/** @param {string | null} [machine] */
export function modPanes(doc, mod, machine = null) {
  const out = [];
  const q = (id) => qualify(machine, id);
  const walk = (space, tab, n) => {
    const c = n?.content;
    if (c?.mod === mod) out.push({ pane: q(n.id), tab: q(tab), space: q(space), machine, props: c.props ?? {} });
    for (const ch of n?.children ?? []) walk(space, tab, ch);
  };
  for (const s of doc?.spaces ?? []) for (const t of s.tabs ?? []) walk(s.id, t.id, t.root);
  return out;
}
