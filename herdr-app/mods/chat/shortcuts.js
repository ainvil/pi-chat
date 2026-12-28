// Chat-scoped shortcuts (KEYS.md). The defaults ship in keys.default.json;
// off macOS keys.default.linux.json goes over it with the chords that differ
// there (Ctrl for Cmd, on chords Herdr, the desktop and the text fields leave free);
// the person's overrides live in <appHome>/data/pi-chat/keys.json, in the
// same shape: {"<action>": "<chord>"}, a list for several chords, null to
// unbind. They're bound in the chat's own key contexts only (the chat root,
// "PiChat", and the inputs inside it), so a terminal pane never loses a key
// to them, and they don't clash with Herdr's keys or the person's keys.json.
// The thinking shortcuts say so when there are no levels to choose from (main.js).

import { appHome, readTextFile } from "herdr";
import { viewDir } from "./util.js";
import { PLATFORM } from "./platform.js";
import { keyLabel } from "./chord.js";

// action → what it does (menus, tooltips, KEYS.md)
export const SHORTCUTS = {
  steer: "Send; while the agent works, steer it (next turn)",
  followUp: "Send; while the agent works, queue a follow-up (after this run)",
  model: "Choose the model",
  effort: "Choose the thinking level (effort)",
  cycleEffort: "Next thinking level (effort)",
  stop: "Stop the agent",
  tui: "Continue in the agent's terminal UI",
  resume: "Resume another session",
  latest: "Scroll to the latest message",
  prevTurn: "Go to the turn before",
  nextTurn: "Go to the next turn",
  focusComposer: "Focus the composer",
  newChat: "New chat in this folder",
};

export const actionName = (a) => `pichat_k_${a}`;

// The inputs inside the chat (composer.js, menus.js, dialogs.js): a chord
// must be bound "<ctx> > Input" too, or the input's own keys win.
const INPUTS = ["PiChatMenu", "PiChatEmpty", "PiChatComposer", "PiChatDialog", "PiChatEditor"];
// Sending and the cycle (Shift+Tab) work only in the composer, and not while a menu is open:
// there Enter picks (composer.js).
const COMPOSER = ["PiChatEmpty > Input", "PiChatComposer > Input"];
// Going from turn to turn works while the conversation has the keyboard (main.js `reading`): plain ↑ and ↓ are the text's in a field.
const CONVERSATION = ["PiChatConversation"];
const ONLY = { cycleEffort: COMPOSER, steer: COMPOSER, followUp: COMPOSER, prevTurn: CONVERSATION, nextTurn: CONVERSATION };
// The composer can't send without these: used when keys.default.json can't be read.
const FALLBACK = { steer: "enter", followUp: "alt-enter" };

let map = {}; // action → [chords]
export let errors = [];

function chords(v) {
  if (v == null) return [];
  return (Array.isArray(v) ? v : [v]).filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim());
}

async function readJson(path) {
  try {
    const text = await readTextFile(path);
    return text ? JSON.parse(text) : {};
  } catch (e) {
    errors.push(`${path}: ${e?.message ?? e}`);
    return {};
  }
}

export const overridesPath = () => `${appHome()}/data/pi-chat/keys.json`;

// Defaults, then the person's file over them. Returns action → [chords].
export async function loadShortcuts() {
  errors = [];
  const dir = `${appHome()}/${viewDir()}`;
  const defaults = { ...(await readJson(`${dir}/keys.default.json`)), ...(PLATFORM.keyOverrides ? await readJson(`${dir}/${PLATFORM.keyOverrides}`) : {}) };
  const mine = await readJson(overridesPath());
  const out = {};
  for (const a of Object.keys(SHORTCUTS)) out[a] = chords(a in mine ? mine[a] : a in defaults ? defaults[a] : FALLBACK[a]);
  for (const a of Object.keys(mine)) if (!(a in SHORTCUTS)) errors.push(`keys.json: unknown action "${a}"`);
  // A chord you give one action leaves the action that had it by default
  // ({"effort": "shift-tab"} takes Shift+Tab from cycleEffort), so two never fight for it.
  const yours = new Map(); // chord → your action
  for (const a of Object.keys(SHORTCUTS)) {
    if (!(a in mine)) continue;
    for (const k of out[a]) {
      if (yours.has(k) && yours.get(k) !== a) errors.push(`keys.json: "${k}" is bound to both ${yours.get(k)} and ${a}`);
      yours.set(k, a);
    }
  }
  for (const a of Object.keys(SHORTCUTS)) if (!(a in mine)) out[a] = out[a].filter((k) => !yours.has(k));
  map = out;
  return out;
}

// The shortcuts' bindings in the app's keymap (keymap.js says when). One binding list per action:
// bind_keys refuses a whole list for one bad chord, so a typo in the person's file costs only that action.
export function bindShortcuts(cx) {
  for (const [a, list] of Object.entries(map)) {
    if (!list.length) continue;
    const b = [];
    const ctxs = ONLY[a] ?? ["PiChat", ...INPUTS.map((c) => `${c} > Input`)];
    // A text field's own key (Ctrl+C, its copy, off macOS) stays the field's: bound outside the inputs only.
    const contextsFor = (k) => (PLATFORM.fieldOwns(k) ? ctxs.filter((c) => !c.endsWith("> Input")) : ctxs);
    for (const k of list) for (const context of contextsFor(k)) b.push({ keystroke: k, action: actionName(a), context });
    try {
      cx.bind_keys(b);
    } catch (e) {
      const err = `${a}: ${list.join(", ")}: ${e?.message ?? e}`;
      if (!errors.includes(err)) errors.push(err); // (installed again after Herdr's keys.json is written)
    }
  }
}

export function shortcuts() {
  return map;
}

// The first chord bound to an action, for people: "⇧⌘M" (macOS), "Ctrl+Shift+M"
// elsewhere; null when unbound. `{inFields: true}`: the first that works while a
// text field has the keyboard (a field's own key, such as Ctrl+C off macOS, doesn't).
export function keyHint(a, { inFields = false } = {}) {
  const k = map[a]?.find((c) => !inFields || !PLATFORM.fieldOwns(c));
  return k ? keyLabel(k, PLATFORM.mac) : null;
}

// The first chord bound to an action, as written ("enter"); null when unbound.
export const chordOf = (a) => map[a]?.[0] ?? null;

// "Model · /model · ⇧⌘M": a tooltip with the key when one is bound.
export function withKey(text, a) {
  const k = keyHint(a);
  return k ? `${text} · ${k}` : text;
}
