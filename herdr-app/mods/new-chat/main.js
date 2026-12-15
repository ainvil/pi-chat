// new-chat: the command that opens a pi chat in a new tab (mod chat, props {chat, cwd, provider}),
// for the focused terminal's folder (else the space's).
//
// The command is `mod.open:new-chat`: from a key in keys.json, or "New pi chat" in the command
// palette (mod.json). Herdr opens this mod as a window without a frame. The mod draws nothing in it
// and closes it at once.

import { View, div } from "gpui-kit";
import { checking, closeOverlay, focused, notify, props, run, spaces } from "herdr";
import { randomBytes } from "crypto";

// The same id as DEFAULT_PROVIDER in the host (host/providers/index.ts).
const PROVIDER = "pi";

/** The machine of another computer's terminal address ("box" for "box/t7"), null for one of this computer's
 *  (hc addresses this computer's terminals by bare ID). */
function machineOf(address) {
  const s = String(address ?? ""), at = s.indexOf("/");
  return at > 0 ? s.slice(0, at) : null;
}

/** A chat in a new tab, in the focused terminal's folder (else the space's). */
function openChat() {
  const f = focused();
  const space = spaces().find((s) => s.id === f?.space);
  // Another machine's (`hc machine`) focused terminal or space: its folder is there, a chat's host would run here.
  // A focused layout block or window terminal (pane null) isn't the space's; Herdr's own mods tell it the same way.
  const [what, machine] = f?.pane === null ? ["This terminal", machineOf(f.terminal)] : ["This space", space?.machine ?? null];
  if (machine) throw new Error(`${what} is on ${machine}: chats run on this computer only.`);
  const cwd = f?.cwd || space?.folder || null;
  const chat = `c-${randomBytes(4).toString("hex")}`;
  run("tab.new", { name: PROVIDER, mod: "chat", props: { chat, provider: PROVIDER, ...(cwd ? { cwd } : {}) } });
}

export default class NewChat extends View {
  init() {
    const window = props()?.overlay;
    if (checking() || !window) return; // `herdr-app check` runs init() for real; a layout may hold this mod
    closeOverlay(window);
    try {
      openChat();
    } catch (e) {
      notify({ title: "New chat", body: String(e?.message ?? e), level: "error" });
    }
  }

  render() {
    return div();
  }
}
