// new-pi-chat: the command that opens a pi chat in a new tab (mod pi-chat, props {chat, cwd}),
// for the focused terminal's folder (else the space's).
//
// The command is `mod.open:new-pi-chat`: from a key in keys.json, or "New pi chat" in the command
// palette (mod.json). Herdr opens this mod as a window without a frame. The mod draws nothing in it
// and closes it at once.
//
// A chat runs where its space is: in a server's space, its host runs on that server. In a space on
// this computer, a chat needs a host installed here (mods/pi-chat/config.json names one, as in the
// app tests); without one, the command says that a chat needs a space on a server.

import { View, div } from "gpui-kit";
import { appHome, checking, closeOverlay, focused, notify, props, readTextFile, run, spaces } from "herdr";
import { randomBytes } from "crypto";

/** The machine of another computer's terminal address ("box" for "box/t7"), null for one of this computer's
 *  (hc addresses this computer's terminals by bare ID). */
function machineOf(address) {
  const s = String(address ?? ""), at = s.indexOf("/");
  return at > 0 ? s.slice(0, at) : null;
}

/** Whether a host is installed on this computer: install's config.json names it. */
async function localHost() {
  try {
    return Boolean(JSON.parse((await readTextFile(`${appHome()}/mods/pi-chat/config.json`)) ?? "{}")?.host);
  } catch {
    return false;
  }
}

/** Where a chat would open now: {space, machine, cwd}, or {refusal}. The argument `local` says whether a host is installed here. */
function target(local) {
  const f = focused();
  const space = spaces().find((s) => s.id === f?.space);
  if (!space) return { refusal: "No space is open." };
  const machine = space.machine ?? null;
  if (!machine && !local) return { refusal: "A chat needs a space on a server. Open a space on a server, then try again." };
  // A focused layout block or window terminal (pane null) isn't the space's; Herdr's own mods tell it the same way.
  // Its folder counts only if it is on the space's machine.
  const own = f?.pane !== null || machineOf(f?.terminal) === machine;
  // (An empty folder: the home folder of the space's machine, which the host then takes.)
  const cwd = (own && f?.cwd) || space.folder || null;
  return { space: space.id, machine, cwd };
}

/** Opens a chat in a new tab of the focused space. Returns why it can't, or null. */
function openChat(local) {
  const t = target(local);
  if (t.refusal) return t.refusal;
  const chat = `c-${randomBytes(4).toString("hex")}`;
  run("tab.new", { name: "pi", space: t.space, mod: "pi-chat", props: { chat, ...(t.cwd ? { cwd: t.cwd } : {}) } });
  return null;
}

export default class NewChat extends View {
  init(_props, cx) {
    const window = props()?.overlay;
    if (checking() || !window) return; // `herdr-app check` runs init() for real; a layout may hold this mod
    const tell = (body) => notify({ title: "New pi chat", body, level: "error" });
    // Closing the window cancels this mod's pending calls, so the window closes once the file is read.
    cx.spawn(async () => {
      const local = await localHost();
      closeOverlay(window);
      try {
        const refusal = openChat(local);
        if (refusal) tell(refusal);
      } catch (e) {
        tell(`The chat couldn't be opened: ${e?.message ?? e}`);
        throw e; // for Herdr's log
      }
    });
  }

  render() {
    return div();
  }
}
