// Closes a chat again that comes back after it was closed.
//
// The app writes the layout document as soon as a tab closes. If somebody else has written the document since the app
// last read it, the app's write conflicts, and the app shows the other document, in which the tab is still open. The
// other writer can be this mod, which hides a host's pane (hostpane.js), or another app on the same server.
//
// Herdr ends a view's tasks when its pane closes, and loads no view for a tab that comes back in the background. So a
// chat that closes opens a window of this mod, which draws nothing, takes no keyboard focus and closes itself.

import { div } from "gpui-kit";
import { closeOverlay, openOverlay, panes, run, spaces } from "herdr";
import { readyMachines } from "./place.js";
import { MOD, ownRelease } from "./util.js";

const WATCH_MS = 10_000; // the longest that the app waits for its write (Herdr's mirror_sync.rs)
const LOOK_MS = 100;
const TRIES = 5; // in case the app refuses to close it

const paneOpen = (pane) => panes().some((p) => p.pane === pane);
const tabOpen = (tab) => spaces().some((s) => s.tabs.some((t) => t.id === tab));
// A server that the app lost takes its panes along, and brings them back: nobody closed those.
const reachable = (machine) => readyMachines().includes(machine);

/** Called as a chat's view closes. The argument `place` is where the chat was (main.js), or null if it never knew.
 *  @param {{pane: string, tab: string, machine: string | null} | null} place */
export async function watchClosed(place, cx) {
  if (!place) return;
  const { pane, tab, machine } = place;
  // Herdr closes the view first and takes the pane out of panes() right after. A pane that is still there then wasn't
  // closed: the app quits, or it starts all mods again.
  await cx.sleep(0);
  if (paneOpen(pane) || !reachable(machine)) return;
  openOverlay({ mod: MOD, kind: "window", frame: "none", props: { release: ownRelease(), closed: { pane, tab, machine, wholeTab: !tabOpen(tab) } } });
}

/** The view in that window. */
export class Reclose {
  /** @param {{pane: string, tab: string, machine: string | null, wholeTab: boolean}} closed @param {string} overlay */
  constructor(closed, overlay, cx) {
    this.closed = closed;
    this.overlay = overlay;
    this.tries = 0;
    this.until = Date.now() + WATCH_MS;
    this.timer = cx.timer.every(LOOK_MS, () => this.look());
  }

  look() {
    const { pane, tab, machine, wholeTab } = this.closed;
    if (!reachable(machine) || Date.now() > this.until) return this.end();
    if (!paneOpen(pane)) return;
    if (++this.tries > TRIES) return this.end();
    // (`confirmed`: the space's last tab takes the space along, and the person has agreed to that once.)
    if (wholeTab) run("tab.close", { id: tab, confirmed: true });
    else run("pane.close", { pane });
    this.until = Date.now() + WATCH_MS; // the app can lose this close too
  }

  end() {
    this.timer.cancel();
    closeOverlay(this.overlay);
  }

  render() {
    return div();
  }
}
