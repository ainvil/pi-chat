// The chat view: Pi as a native chat in a Herdr tab. A `tab.new {mod: "pi-chat",
// props: {chat, cwd}}` pane. It finds (or starts) the chat's herdr-chat-host in
// a herdr-core terminal whose pane sits in this tab, hidden (hostpane.js: the
// tab and the agents list show the agent's status, nothing draws the host),
// connects over a WebSocket and renders the host's timeline. It never talks to Pi directly.
//
// Modules: connection (host life + socket), hostpane (the host's hidden pane), store (state + items), rows
// (items → timeline rows: work groups, footers, activity), timeline (own
// measured scroller), minimap (the turns at its right edge), cards (rows), rich (blocks, code, diffs, output),
// composer (text, keys, the card), chrome (footer controls, statuses,
// widgets, queue, empty state), menus (slash/@ menus, pickers), dialogs,
// quote (the Quote button at selected text of an answer),
// files (open in an editor), keymap (its key bindings, kept when Herdr rebuilds
// the app's keymap), debug (E2E dump).
//
// Commands (`pi-chat.<c>`, also how E2E drives what a click does):
//   focus · toggle:<id> (an item, a group `g-…`, `code:…`) · click:<control>
//   · scroll:up|down · scroll:by:<dy> (the timeline by dy layout px: a wheel event of dy × the UI zoom pt) · hover:<itemId> · svghover:<itemId>:<k> (a diagram's ⤢ hint) · key:<k> · drop:<paths> · clear · type:<text>
//   · wheel:<dy> (the open menu or picker, as the mouse wheel does) · outside (a press outside it)
//   · shortcut:<action> (keys.default.json's actions, as their keys do)
//   controls: chip:model|thinking, latest, send, stop, restart,
//   dialog:submit|cancel|value:<text> (the text of an input or editor dialog),
//   picker:<n>, picker:scope:<n> (its scope tabs: /resume's folder/all, /model's accounts), copy:<itemId>, edit:<itemId>, open:<itemId>, enlarge:<itemId>:<k> (the viewer: viewer.js, its own viewer:… commands),
//   answer:<i> (a button of the agent's closing question),
//   enlarge:chip:<i>, chip-x:<i> (a composer image chip's thumbnail and ✕),
//   widget:<key>, subagent:<id> (its conversation, from the list of subagents), back (to the chat's own), status:hide|show:<key>, queue:edit|move|remove:<message id> (a queued row),
//   status:toggle-hidden, statuses (the +N popover),
//   handoff:return|show|close|cancel (the hand-off banner), busy:open|restart|cancel (a terminal still open), conflict:go|take

import { View, div } from "gpui-kit";
import { fps_monitor } from "gpui-fps";
import { v_flex, h_flex, Popup } from "gpui-base";
import { agents, appHome, closeOverlay, readTextFile, focused, hc, home, nextCommand, notify, openOverlay, panes, props, run, settings, setShared, shared, spaces, terminals, theme, updates, window as appWindow } from "herdr";
import { randomBytes } from "crypto";
import { modPanes, readDocs } from "./place.js";
import { bare, machineOf, qualify } from "./machine.js";
import { getDoc, hideHost, locate } from "./hostpane.js";
import { SHORTCUTS, actionName, chordOf, errors as keyErrors, keyHint, loadShortcuts, shortcuts, withKey } from "./shortcuts.js";
import { keepKeys } from "./keymap.js";
import { Connection, NotTaken, loadSizes, protocolGap, readConfig, readRegistry, registeredHost, runsHost, serverState } from "./connection.js";
import { Stopped } from "./stopped.js";
import { Store, older } from "./store.js";
import { rememberWords } from "./spell.js";
import { Timeline } from "./timeline.js";
import { Minimap } from "./minimap.js";
import { lineOf, row, toolOutput } from "./cards.js";
import { buildRows, defaultOpen } from "./rows.js";
import { space } from "./space.js";
import { boxPx, sizes, textPx } from "./sizes.js";
import { branchChip, closingQuestionView, emptyState, footerControls, queueChips, queueLabels, subagentHeader, widgetTray } from "./chrome.js";
import { openFile } from "./files.js";
import { linkTarget } from "./links.js";
import { Composer } from "./composer.js";
import { Picker, menuView, slashItems, wheel as wheelMenu } from "./menus.js";
import { DialogCard } from "./dialogs.js";
import { Debug } from "./debug.js";
import { Updater, quiet } from "./update.js";
import { CodeView, OutputView, owners } from "./codeview.js";
import { Viewer, readSvgSize } from "./viewer.js";
import { TermBar } from "./termbar.js";
import { hcError } from "./hcerror.js";
import { Copies, sweepCopies } from "./copies.js";
import { Quote } from "./quote.js";
import { Reclose, watchClosed } from "./reclose.js";
import { PLATFORM } from "./platform.js";
import { putClipboardImage, putFile } from "./uploads.js";
import { MOD, alpha, baseName, hcOutput, homeRel, icon, message, monoFont, ownRelease, plural, relTime, setOwn, spansText, skillsOf, uiScale, spinner, tildePath, typedText } from "./util.js";

const SELECTION_SETTLES = 100; // ms after the button's release until Herdr has given a selection the keyboard
const TIMELINE_MIN = 120; // px of chat a tall dialog card leaves on screen (its list scrolls instead)
const FAST_MS = 10_000; // how long a new chat or host is polled fast (100 ms) for its place and its host's hiding
const BACKGROUND_HOST_MS = 60_000; // how long a chat tries to start the host of a chat that it opened in the background, as the new chat's host may take (host/firstmessage.ts)
const APP_READ_AFTER_ECHO = 380; // ms from seeing a label echo to just before the app's next read (beforeAppRead)
const SEND_TIMEOUT_MS = 90_000; // past the host's wait for a starting agent (2 × 30 s) and its 1.5 s for the reply
const TURNS_RETRY_MS = 30_000; // from a failed request for the list of turns to the minimap's next one
let VIEWS = 0;

const sendError = (e) => `send: ${message(e)}${e instanceof NotTaken ? "" : " (it may have been sent)"}`;

const IMAGE = /\.(png|jpe?g|gif|webp)$/i;

// A model provider's name for the model picker's scope tabs: its id with the dashes
// out. The agent names its providers (two logins are two providers, so an account is a
// tab); the mod names none of them.
const modelTab = (p) => p.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

export default class HerdrChat extends View {
  // The launcher makes this view (herdr-app/mods/launcher/main.js, which says what `launcher` holds).
  init({ launcher }, cx) {
    setOwn(launcher);
    this.launcher = launcher;
    launcher.attach(this);
    const p = props() ?? {};
    this.readSizes(cx);
    if (p.viewer) {
      // An enlarged image or diagram, opened by a chat as an overlay (viewer.js: zoom and pan).
      this.viewer = new Viewer(p.viewer, cx);
      return;
    }
    if (p.termbar) {
      // The bar over Pi's terminal a chat opened in a dialog (termbar.js).
      this.termbar = new TermBar(p.termbar, cx);
      return;
    }
    if (p.closed) {
      // The window that a closed chat leaves for a few seconds (reclose.js).
      this.reclose = new Reclose(p.closed, p.overlay, cx);
      return;
    }
    this.chat = p.chat ?? "c-unknown";
    this.cwd = p.cwd || null;
    this.store = new Store();
    this.timeline = new Timeline("herdr-chat-timeline", uiScale);
    // The subagent whose conversation is shown in place of the chat's: {id, name, store, timeline, connects}, null for none.
    // It shows once the host has sent it. The chat's own store and timeline stay, and with them the place where the person was reading.
    this.subagent = null;
    this.answering = false; // a click on an answer to the closing question is being sent
    this.expanded = new Set();
    this.full = new Map();
    this.dialog = new DialogCard((cx) => { this.debug?.mark(); cx?.notify(); }, () => this.focusComposer());
    this.picker = null;
    this.handoff = null;
    this.busyTui = null;
    this.transcript = false;
    this.flashText = null;
    this.ops = [];
    this.logLines = [];
    this.loadingOlder = this.loadingNewer = false;
    this.jump = null; // the jump under way: {id} of a prompt whose page isn't here yet
    this.turns = null; // {rev, list}: the host's list of turns, as it was at `turnsRev`
    this.turnsRev = 0; // grows when that list changes
    this.loadingTurns = false; // the minimap asked for the list
    this.turnsRetryAt = 0; // when it may ask again after a failure
    this.dragTarget = null; // the turn that a drag came to while the page of another one was on its way
    this.loadingDrag = false; // such a page is on its way
    this.reading = cx.focus_handle(); // the conversation's: it has the keyboard after a press in it
    this.pressedAt = null; // where the left button went down in the conversation, until its release
    this.moves = 0; // grows when the view goes elsewhere other than by a step: steps asked for before that are dropped
    this.stepping = Promise.resolve(); // the last step from turn to turn: the next one starts from where it leads
    this.editorAcked = null;
    this.hover = null; // the message under the pointer (its action row shows)
    this.copiedAt = new Map(); // copy button id → when (✓ for 1.5 s)
    this.groups = new Map(); // work group id → open (the person's choice)
    this.groupAnims = new Map(); // work group id → {target, step, h} while it slides
    this.groupH = new Map(); // work group id → its cards' natural height (layout px)
    this.codeViews = new Map(); // "<item>:<block>" → {entity, props, block}: finished code blocks (codeview.js)
    this.outputViews = new Map(); // tool item id → {entity, src}: an open tool card's output (codeview.js OutputView)
    this.codeSel = new Map(); // view key ("<item>:<block>", "out:<tool id>") → its LineSelect (selection.js): the E2E's pi-chat.codesel
    this.stopped = new Stopped((key, cx) => this.redraw(key, cx), (m) => this.log(m));
    this.uid = `v${++VIEWS}`;
    this.sizes = sizes(); // those that its retained views were last drawn with (takeSizes)
    owners.set(this.uid, this);
    this.copies = new Copies({ chat: this.chat, log: (m) => this.log(m), onChange: (cx) => { this.debug.mark(); cx.notify(); } });
    // A finished paragraph is a view of its own (codeview.js), and in its handlers every context redraws only that view.
    // A task of the chat's redraws the chat, whoever wakes it.
    // inChat(run): has that task call run(cx).
    const runs = [];
    let wake = () => {};
    this.inChat = (run) => {
      runs.push(run);
      wake();
    };
    cx.spawn(async (cx) => {
      for (;;) {
        await new Promise((resolve) => (wake = () => resolve(null)));
        while (runs.length) {
          try {
            runs.shift()(cx);
          } catch (e) {
            this.log(`inChat: ${message(e)} ${String(e?.stack ?? "").split("\n").slice(0, 4).join(" | ")}`); // the task goes on
          }
        }
      }
    });
    this.mapProps = { owner: this.uid, n: 0 }; // what the minimap should have: `n` grows with each change (giveMap)
    this.minimap = null; // the view in `mapView`, which puts itself here
    this.mapView = cx.new(Minimap, this.mapProps);
    this.quote = new Quote({ redraw: () => this.inChat((cx) => cx.notify()), mark: () => this.debug.mark(), take: () => this.toComposer(this.quote.text(this.conversation.store.shown.items)) });
    this.uploading = new Set(); // the dropped files on their way to the chat's server whose path the message gets: {name}
    this.svgSizes = new Map(); // image path → {w, h} | null (loading)
    this.svgWanted = new Set(); // the SVGs whose size the next tick reads
    this.thumbsSeen = null; // debug only: image path → [[ms, w, h]…], the boxes its thumbnail was drawn at
    this.widthPt = 0; // the chat's width as reported (window pt); `width` is in layout px
    this.widths = []; // the widths it was laid out at (sized)
    this.footerTier = this.footerChips = this.footerStatuses = this.branchShown = null; // what chrome.js drew last (the dump)
    this.homeDir = home();
    this.prefs = loadPrefs();
    this.place = null; // {pane, tab, space, machine}: this chat's own pane, from the layout document (place.js); `machine`: the server, null for this computer
    this.placeFrom = null; // "doc" | "guess" (no document to read)
    this.hide = null; // the host's pane in the layout document: {terminal, pane, hidden, …} (keepHostHidden)
    this.fallback = null; // {terminal, reason, at}: the hidden flag can't be written, the pane is 0 px instead
    this.debug = new Debug(cx, this.chat, () => this.dump(), () => {
      this.timeline.trace(this.debug);
      this.thumbsSeen = this.debug.trace();
    });
    this.lookupPlace(cx);
    // Chat-scoped shortcuts (shortcuts.js): defaults, then the person's keys.json; then the
    // chat's bindings in the app's keymap, kept there when Herdr rebuilds it (keymap.js).
    cx.spawn(async (cx) => {
      await loadShortcuts();
      keepKeys(cx);
      this.keysReady = true;
      this.debug.mark();
      cx.notify();
    });
    this.composer = new Composer(cx, {
      placeholder: "Message Pi…",
      onChange: (cx) => { this.updateMenu(cx); this.debug.mark(); cx.notify(); },
      onPasteOther: (cx) => this.pasteImage(cx),
      // The catch does nothing because req logs a failure.
      // A chip without a file yet (a paste being saved, a file on its way to the server): settleChip detaches the one that comes.
      onRemoveChip: (ch) => { if (ch.path) this.req("detach_image", { path: ch.path }).catch(() => {}); },
      skills: () => this.commandList().filter((c) => c.source === "skill").map((c) => ({ command: c.name, name: c.name.replace(/^skill:/, "") })),
      autocorrect: () => this.updater.cfg?.autocorrect !== false,
      log: (m) => this.log(m),
    });
    this.conn = new Connection({
      chat: this.chat,
      cwd: this.cwd, // (none: the home folder of the chat's machine)
      session: p.session ?? null,
      hostEnv: p.hostEnv ?? null,
      place: () => this.findPlace(),
      onRecord: (rec, cx) => this.onRecord(rec, cx),
      onRelease: (release) => this.leaveTo(release),
      onFlush: (cx) => { this.debug.mark(); cx.notify(); },
      onChange: (cx) => { this.debug.mark(); cx.notify(); },
      log: (m) => this.log(m),
    });
    if (!this.cwd) this.cwd = p.cwd ?? null;
    this.updater = new Updater({ log: (m) => this.log(m), chat: this.chat, machine: () => this.place?.machine ?? null }); // a host older than the install (update.js)
    cx.spawn(async (cx) => { await this.updater.load(); this.debug.mark(); cx.notify(); });
    this.takeOver(launcher.state);
    this.conn.start(cx);
    this.commands(cx);
    // Data, not animation: where the host pane is, a TUI that finished, a
    // dialog's countdown. Cheap when nothing changed (no notify).
    cx.timer.every(400, (cx) => this.tick(cx));
    // A new host's pane is hidden, then labeled, in steps (keepHostHidden): until both are done the
    // steps are tried every 100 ms, not at the tick's 400, for FAST_MS after the chat opens or a new host
    // appears (then the tick goes on alone). Its own quiet and app-read waits still hold.
    this.fastUntil = Date.now() + FAST_MS;
    cx.timer.every(100, (cx) => {
      if (Date.now() > this.fastUntil) return;
      const term = this.conn.hostTerminal();
      if (!term || (this.hide?.terminal === term.address && this.hide.hidden === true && term.labels?.["herdr.tab"])) return;
      this.keepHostHidden(this.myPane(), cx);
    });
    this.focusComposer();
    cx.timer.after(400, () => this.focusComposer());
  }

  // The sizes from settings.json, read when the chat opens and on each welcome, like the updater's config.
  readSizes(cx) {
    cx.spawn(async (cx) => {
      const ignored = await loadSizes();
      if (!this.chat) return cx.notify(); // the viewer, the bar over Pi's terminal, or a closed chat's window
      for (const key of ignored) this.log(`settings.json: can't use ${key}`);
      this.takeSizes(cx);
    });
  }

  // Every chat takes the sizes that one of them read: its finished code and output, which redraw
  // only when told, with the rest.
  takeSizes(cx) {
    if (this.sizes === sizes()) return;
    this.sizes = sizes();
    for (const { entity } of [...this.codeViews.values(), ...this.outputViews.values()]) cx.notify(entity);
    this.debug.mark();
    cx.notify();
  }

  // The view with this key: "<item>:<block>", "out:<tool id>" or "minimap".
  viewOf(key) {
    if (key === "minimap") return this.mapView;
    return (key.startsWith("out:") ? this.outputViews.get(key.slice(4)) : this.codeViews.get(key))?.entity;
  }

  // Draws one of the chat's views again, or the chat itself ("chat"). False: that view is gone.
  redraw(key, cx) {
    if (key === "chat") cx.notify();
    else {
      const view = this.viewOf(key);
      if (!view) return false;
      cx.notify(view);
    }
    return true;
  }

  log(m) {
    this.logLines.push(`${new Date().toISOString().slice(11, 23)} ${m}`);
    if (this.logLines.length > 60) this.logLines.shift();
    this.debug?.mark();
  }

  flash(text, cx) {
    this.flashText = text ? { text, at: Date.now() } : null;
    this.debug.mark();
    cx?.notify();
  }

  // ---- where this chat lives ---------------------------------------------------

  // This chat's pane, tab and space, or null until known. Never guessed from
  // focus (feedback row 12): lookupPlace() reads it from the layout document.
  findPlace() {
    if (!this.place) return null;
    const p = panes().find((x) => x.pane === this.place.pane);
    if (!p) {
      this.log(`place lost: pane ${this.place.pane} is gone`);
      this.place = null;
      this.placeFrom = null;
      return null;
    }
    if (p.tab !== this.place.tab) { // the pane moved to another tab: it keeps its id
      this.place.tab = p.tab;
      this.place.space = spaces().find((sp) => sp.tabs.some((x) => x.id === p.tab))?.id ?? this.place.space;
    }
    return this.place;
  }

  // Ask the layout documents which pane has this chat's props: this computer's, and each server's (place.js).
  // The document may lag a new tab by a moment: tick() asks again until it knows.
  lookupPlace(cx) {
    if (this.placeLooking || Date.now() - (this.placeTried ?? 0) < (this.place ? 600 : 100)) return;
    if (this.place && this.findPlace()) return;
    this.placeLooking = true;
    this.placeTried = Date.now();
    cx.spawn(async (cx) => {
      try {
        const { docs, errors } = await readDocs();
        for (const { machine, error } of errors) if (machine) this.log(`layout document of ${machine}: ${message(error)}`);
        // This computer's document is the one that has to be there (guessPlace without it).
        if (errors.some((x) => x.machine === null)) throw errors.find((x) => x.machine === null).error;
        this.docPanes = docs.flatMap(({ machine, doc }) => modPanes(doc, MOD, machine));
        this.docAt = Date.now();
        const live = this.docPanes.filter((x) => x.props?.chat === this.chat).find((x) => panes().some((p) => p.pane === x.pane));
        if (live) {
          this.place = { pane: live.pane, tab: live.tab, space: live.space, machine: live.machine };
          this.placeFrom = "doc";
          this.log(`place: pane ${live.pane} in tab ${live.tab}${live.machine ? ` on ${live.machine}` : ""} (layout document)`);
        } else this.placeMisses = (this.placeMisses ?? 0) + 1;
      } catch (e) {
        this.placeError = message(e);
        this.placeErrors = (this.placeErrors ?? 0) + 1;
        if (this.placeErrors === 1) this.log(`layout document: ${this.placeError}`);
        if (this.placeErrors >= 3 && !this.place) this.guessPlace();
      } finally {
        this.placeLooking = false;
      }
      this.debug.mark();
      cx.notify();
      // A new tab's pane reaches the layout document a moment late: ask again soon, not at the next 400 ms tick.
      if (!this.place && !this.findPlace() && Date.now() < this.fastUntil) cx.timer.after(120, (cx) => this.lookupPlace(cx));
    });
  }

  // No layout document (no hc on PATH?): the host's tab label, else the only chat pane.
  guessPlace() {
    const mine = panes().filter((p) => p.mod === MOD);
    const hostTab = this.conn.hostTerminal()?.labels?.["herdr.tab"];
    const pane = (hostTab && mine.find((p) => p.tab === hostTab)) || (mine.length === 1 ? mine[0] : null);
    if (!pane || machineOf(pane.tab)) return;
    const space = spaces().find((sp) => sp.tabs.some((x) => x.id === pane.tab))?.id;
    if (!space) return;
    this.place = { pane: pane.pane, tab: pane.tab, space, machine: null };
    this.placeFrom = "guess";
    this.log(`place guessed: pane ${pane.pane} (${this.placeError})`);
  }

  // What the chat is called: the session's name, an extension's title, else
  // the first thing the person asked (trimmed), else "New chat".
  displayName() {
    const s = this.store.state;
    if (s.sessionName) return s.sessionName;
    if (s.title) return s.title;
    const first = this.store.items.find((it) => it.kind === "user" && (it.text?.trim() || skillsOf(it).length));
    if (first) {
      const line = (first.text.trim() ? first.text : typedText(first)).trim().split("\n")[0].replace(/\s+/g, " ");
      return line.length > 48 ? line.slice(0, 47).trimEnd() + "…" : line;
    }
    return "New chat";
  }

  // The Herdr tab follows the chat's name while nobody renamed it: only when
  // it's still the "pi" that new-chat gave it or the name we gave it last.
  renameTab() {
    const me = this.myPane();
    const name = this.displayName();
    if (!me || name === "New chat") return;
    const tab = spaces().flatMap((sp) => sp.tabs).find((t) => t.id === me.tab);
    if (!tab || tab.name === name) return;
    const ours = tab.name === "pi" || tab.name === this.tabName || !tab.named;
    if (!ours) return;
    const short = name.length > 32 ? name.slice(0, 31).trimEnd() + "…" : name;
    if (tab.name === short) return;
    this.tabName = short;
    run("tab.rename", { id: me.tab, name: short });
  }

  myPane() {
    return this.place ? panes().find((p) => p.pane === this.place.pane) ?? null : null;
  }

  hostPane() {
    const term = this.conn.hostTerminal();
    return term ? panes().find((p) => p.terminal === term.address) ?? null : null;
  }

  // Zoom another pane of this tab over the rest (a hand-off's terminal, the
  // editor): one pane fills the tab. The app may not take it while focus is
  // moving, so tick() retries for a few seconds.
  zoomPane(pane) {
    this.zoomWant = { pane, until: Date.now() + 3000, last: 0 };
    this.applyZoom();
  }

  applyZoom() {
    const w = this.zoomWant;
    const me = this.myPane();
    if (!w || !me) return;
    if (focused()?.tab !== me.tab) return; // not while another tab shows
    const target = panes().find((p) => p.pane === w.pane);
    if (!target || target.zoomed || Date.now() > w.until) {
      this.zoomWant = null;
      return;
    }
    if (Date.now() - w.last < 700) return;
    w.last = Date.now();
    run("pane.zoom", { pane: target.pane });
  }

  // The app hands the keyboard to the pane a moment after pane.focus: take
  // it into the composer (or the open picker / dialog field) then, each
  // time only while `ok()` still holds.
  refocus(cx, ok = () => true) {
    cx.timer.after(150, () => { if (ok()) this.focusInput(); });
    cx.timer.after(500, () => { if (ok()) this.focusInput(); });
  }

  // The switch to this chat's tab (seen in render, on the focus change, and in
  // tick) puts the keyboard where focusInput puts it (the picker, the dialog's
  // field, else the composer, whose keys drive a menu or a card), so the person
  // can type at once. It keeps out when the window isn't active, another pane of
  // the tab has the focus, or a hand-off or the editor has the keyboard.
  focusOnShow(cx) {
    const me = this.myPane();
    const shown = Boolean(me) && focused()?.tab === me.tab;
    const entered = shown && !this.wasShown;
    this.wasShown = shown;
    if (!entered) return;
    const ours = () => Boolean(appWindow()?.active) && this.myPane()?.pane === focused()?.pane
      && !this.handoff && !this.editorTerm && this.store.state.phase !== "handoff";
    cx.spawn(async (cx) => this.refocus(cx, ours));
  }

  // A press in the conversation gives it the keyboard, so ↑ and ↓ go from turn to turn. Herdr does that by itself
  // (track_focus) only where no text is. In code and tool output, the press has given the keyboard to the lines (selection.js),
  // which are part of the conversation too.
  takeKeyboard() {
    if (![...this.codeSel.values()].some((x) => x.focus.is_focused())) this.reading.focus();
  }

  // The left button was released after a press in the conversation. Herdr gives a selection the keyboard shortly after
  // the release, and no key would reach the conversation from there, so it takes the keyboard back. A click selects nothing.
  pressReleased(e, cx) {
    const from = this.pressedAt;
    this.pressedAt = null;
    if (!from || (e.click_count < 2 && Math.hypot(e.position.x - from.x, e.position.y - from.y) < 2)) return;
    cx.timer.after(SELECTION_SETTLES, () => this.takeKeyboard());
  }

  // Copies the text selected in answers. Without any, the key keeps its other meaning (on Linux, Ctrl+C stops the run).
  copySelected(cx) {
    const text = this.quote.plain(this.conversation.store.shown.items);
    if (text) this.copySelection(text, cx);
    else cx.propagate();
  }

  // A key that the conversation has no use for: what types goes into the composer, and so does a paste.
  conversationKey(e, cx) {
    const { control, platform } = e.modifiers ?? {};
    if (this.conversation.id) {
      if (e.key === "enter" && this.dialogKey("pichat_enter", cx)) cx.stop_propagation();
      return;
    }
    const paste = e.key === "v" && (PLATFORM.mac ? platform : control);
    const types = !control && !platform && /^\P{Cc}+$/u.test(e.key_char ?? "");
    if (!paste && !types && e.key !== "enter") return;
    cx.stop_propagation();
    this.focusComposer();
    if (paste) this.composer.pasteKey(cx);
    else if (types) this.composer.ta.replace(e.key_char);
  }

  // Gives the composer the keyboard. A subagent's conversation has no composer, so it keeps the keyboard itself.
  focusComposer() {
    if (this.conversation.id) this.reading.focus();
    else this.composer.focus();
  }

  focusInput() {
    const me = this.myPane();
    if (me && focused()?.tab !== me.tab) return; // never take the keyboard from another tab
    if (this.picker) this.picker.focus();
    else if (this.store.state.dialog && this.dialog.field && ["input", "editor"].includes(this.store.state.dialog.method)) this.dialog.field.focus();
    else this.focusComposer();
  }

  tick(cx) {
    this.stopped.retry(cx);
    this.takeSizes(cx);
    if (!this.findPlace()) this.lookupPlace(cx);
    this.applyZoom();
    if (this.store.loaded) this.renameTab();
    const me = this.myPane();
    let changed = false;
    // The dump shows the app's own state too, and nothing else marks its changes.
    if (this.debug.on) {
      const app = JSON.stringify([appWindow()?.active, focused(), spaces(), panes(), agents(), terminals()]);
      if (app !== this.lastApp) { this.lastApp = app; this.debug.mark(); }
    }
    // Layout moves only while this tab is the shown one: a chat in a
    // background tab must never pull the person over to it.
    const shown = Boolean(me) && focused()?.tab === me.tab;
    this.focusOnShow(cx);
    this.keepPin();
    if (this.healHost(cx)) changed = true;
    if (this.updateTick(cx)) changed = true;
    this.keepHostHidden(me, cx);
    if (this.redirectFocus(cx)) changed = true;
    if (shown) this.markSeen(me, cx);
    // The hand-off's terminal (in its dialog): finished, back to the chat (the
    // host resumes the agent by itself).
    if (this.handoff?.terminal && this.listsTerminals()) {
      const t = terminals().find((x) => x.address === this.handoff.terminal);
      // terminals() learns of a new terminal a moment after hc run returns.
      if (t?.state === "live" && !this.handoff.seen) { this.handoff.seen = true; this.debug.mark(); } // the dump shows it
      const gone = this.handoff.seen ? t?.state !== "live" : Date.now() - this.handoff.at > 15000;
      if (gone) this.finishHandoff(cx);
    }
    // A reopened chat in a hand-off: its TUI gone (closed while the mod was away), resume;
    // still running but never reported (the mod reloaded before it could), report it.
    if (this.store.loaded && !this.handoffChecked && this.listsTerminals() && Date.now() - (this.loadedAt ?? 0) > 1500) {
      this.handoffChecked = true;
      const h = this.store.state.handoff;
      const live = (a) => terminals().some((x) => x.address === a && x.state === "live");
      if (this.store.state.phase === "handoff" && h && !this.handoff) {
        const reported = this.reportedTerminal();
        const tui = reported ?? terminals().find((x) => x.state === "live" && x.labels?.["pi-chat.tui"] === this.chat)?.address ?? null;
        if (reported && !live(reported)) {
          this.log(`the hand-off's terminal ${reported} is gone: resume`);
          this.fire("resume", {}, cx);
        } else if (tui) {
          this.log(`hand-off in ${tui}: reported again`);
          this.req("handoff_started", { terminal: bare(tui) }, cx).catch(() => {});
        }
      }
    }
    if (this.olderWanted && !this.loadingOlder && this.conn.status === "connected") this.fetchOlder(cx);
    if (this.newerWanted && !this.loadingNewer && this.conn.status === "connected") this.fetchNewer(cx);
    if (this.turnsWanted && !this.loadingTurns && Date.now() >= this.turnsRetryAt && this.conn.status === "connected") this.fetchTurns(cx);
    this.giveMap(cx);
    // The editor, zoomed over the tab; closed, its pane goes (and the zoom with it): back to the chat.
    if (this.editorTerm && this.listsTerminals()) {
      const t = terminals().find((x) => x.address === this.editorTerm.address);
      if (t?.state === "live") this.editorTerm.seen = true;
      const tp = !this.editorTerm.focused && panes().find((p) => p.terminal === this.editorTerm.address);
      if (tp && shown) { run("pane.focus", { pane: tp.pane }); this.zoomPane(tp.pane); this.editorTerm.focused = true; }
      if (this.editorTerm.seen ? t?.state !== "live" : Date.now() - this.editorTerm.at > 15000) {
        this.editorTerm = null;
        changed = true;
        if (shown) {
          if (me) run("pane.focus", { pane: me.pane });
          this.refocus(cx);
        }
      }
    }
    if (this.conn.status === "connected" && this.store.loaded) this.syncTheme(cx);
    this.copies.load(cx);
    if (this.svgWanted.size) this.loadSizes(cx);
    if (Date.now() - (this.sweptAt ?? 0) > 30000) this.sweepOrphans(cx);
    // Elapsed seconds (a live work group) while Pi works: data, once a second.
    const sec = Math.floor(Date.now() / 1000);
    if ((this.store.working() || this.store.state.dialog) && sec !== this.lastSec) { this.lastSec = sec; changed = true; }
    if (this.copiedAt.size) for (const [k, at] of this.copiedAt) if (Date.now() - at > 1500) {
      this.copiedAt.delete(k);
      changed = true;
      if (k.startsWith("code:")) this.setCodeProps(k.slice(5), null, cx);
    }
    if (this.flashText && Date.now() - this.flashText.at > 6000) { this.flashText = null; changed = true; }
    if (this.confirmClose && Date.now() - this.confirmClose > 10000) { this.confirmClose = null; changed = true; }
    if (this.store.state.dialog?.timeoutAt) changed = true;
    if (changed) { this.debug.mark(); cx.notify(); }
  }

  // ---- the host's pane ------------------------------------------------------------

  // Feedback row 12: a host that sits in another tab (labeled for it, or its
  // pane there in the layout document) is restarted in this chat's own tab,
  // on the same session (the registry keeps it). Only once the place is
  // certain (the layout document). The new host gets a new hidden pane.
  healHost(cx) {
    // The old host, shutting down, can still take a reconnect (its welcome clears
    // autoStart): once its terminal has ended, start the new one for certain.
    const hl = this.healing;
    // An old host that said bye but hangs on its way out: ended for it.
    if (hl && !hl.restarted && !hl.killed && Date.now() - hl.at > 5000 && this.conn.status !== "connected" && terminals().some((t) => t.address === hl.terminal && t.state === "live")) {
      hl.killed = true;
      this.log(`the old host ${hl.terminal} didn't end after its shutdown: killing it`);
      run("terminal.kill", { terminal: hl.terminal });
    }
    if (hl && !hl.restarted && !terminals().some((t) => t.address === hl.terminal && t.state === "live") && this.conn.status !== "connected") {
      hl.restarted = true;
      this.byeAt = null; // (its bye was ours, not another chat's)
      this.conn.restart();
      this.log(`the old host ${hl.terminal} ended: starting its replacement`);
    }
    const term = this.conn.hostTerminal();
    // A host on a server has the server's own tab id in its label, without the prefix.
    const label = qualify(machineOf(term?.address), term?.labels?.["herdr.tab"]);
    const docTab = this.hide?.terminal === term?.address ? this.hide?.tab : null;
    const tab = label || docTab;
    if (!term || !tab || this.placeFrom !== "doc" || !this.place || tab === this.place.tab) return false;
    if (this.healing && Date.now() - this.healing.at < 15000) return false;
    this.healed = (this.healed ?? 0) + 1;
    this.log(`host ${term.address} sits in tab ${tab}, not this chat's ${this.place.tab}: restarting it here on the same session`);
    this.replaceHost(term, tab, cx);
    return true;
  }

  // A new host on the same session (the registry keeps it): the old one shuts
  // down (killed if it doesn't answer), and healHost starts the new one once
  // the old terminal has ended. `from`: why, for the dump (a tab, "update").
  replaceHost(term, from, cx) {
    this.healing = { at: Date.now(), from, terminal: term.address, oldPid: this.conn.welcome?.host?.pid ?? null };
    this.conn.restart();
    const kill = () => run("terminal.kill", { terminal: term.address });
    if (this.conn.status === "connected") this.req("shutdown", {}, cx, { timeout: 5000 }).catch(kill);
    else kill();
  }

  // The chat is in the agents list as its host's terminal, and a pin is the terminal's: it would
  // end with it. So the chat remembers its host's pin and gives it to the next host, however the
  // old one ended (an update, healHost, a crash).
  keepPin() {
    const term = this.conn.hostTerminal();
    const a = term && agents().find((x) => x.address === term.address);
    if (!a) return;
    const p = this.pin;
    if (p && p.terminal !== a.address && p.pinned && !a.pinned) {
      this.log(`host ${a.address} replaced ${p.terminal}: pinned as it was`);
      run("terminal.pin", { terminal: a.address, pinned: true });
      this.pin = { terminal: a.address, pinned: true };
      return;
    }
    if (!p || p.terminal !== a.address || p.pinned !== a.pinned) this.pin = { terminal: a.address, pinned: a.pinned };
  }

  // A replacement host is on its way (replaceHost): the old one's bye and welcome are ours.
  replacing() {
    return Boolean(this.healing && !this.healing.restarted);
  }

  // A host older than the install (update.js): restart it once the person asked and the chat is quiet.
  updateTick(cx) {
    if (this.conn.status !== "connected" || !this.store.loaded) return false;
    this.updater.tick(this.conn.welcome, cx);
    const host = this.conn.hostTerminal();
    if (!this.updater.due({ welcome: this.conn.welcome, state: this.store.state, host, replacing: this.replacing() })) return false;
    this.replaceHost(host, "update", cx);
    return true;
  }

  // Feedback row 11 (docs/dev/research/split-glitch.md): the host's pane stays in
  // the chat's tab for the chat's whole life, hidden (hostpane.js), so a
  // split is one ordinary reflow and the chat stays in Herdr's agents list.
  // A new host (started without herdr.* labels) gets a hidden node, then its
  // labels; a host that shows (a client dropped the flag) gets the flag. The
  // document is checked when the tab's panes change, and every 5 s while
  // the tab shows (30 s when it doesn't), and written only when the tab is quiet. If the flag can't be written or
  // doesn't stick, the pane is resized to 0 px instead (fallbackHide).
  keepHostHidden(me, cx) {
    const term = this.conn.hostTerminal();
    if (!me || !term || this.placeFrom !== "doc" || !this.place) return;
    // While Herdr can't reach the chat's server, nobody can read the server's document. The chat checks again once it's back.
    if (this.conn.status === "unreachable") return;
    let h = this.hide;
    if (h?.terminal !== term.address) {
      h = this.hide = { terminal: term.address, at: Date.now(), pane: null, tab: null, hidden: null, checkedAt: 0, writes: [], errors: 0, stale: true };
      this.fastUntil = Date.now() + FAST_MS;
      this.debug.mark();
    }
    const sig = panes().filter((p) => p.tab === me.tab).map((p) => p.pane).sort().join(",");
    if (sig !== this.tabSig) { this.tabSig = sig; this.tabSigAt = Date.now(); h.stale = true; }
    // Quiet: no pane moved in this tab in the last 400 ms, and none anywhere in the last second.
    const quiet = this.layoutQuiet() && Date.now() - (this.tabSigAt ?? 0) > 400;
    // Another client can drop the flag without moving a pane: checked every 5 s while the tab shows.
    const period = focused()?.tab === me.tab ? 5000 : 30000;
    const due = h.stale || h.hidden !== true || Date.now() - h.checkedAt > period;
    if (h.busy || !quiet || !due || Date.now() - h.checkedAt < 300) return;
    h.busy = true;
    h.stale = false;
    // A chat on a server: its tab and its host's pane are in the server's document.
    const machine = this.place.machine ?? null;
    cx.spawn(async (cx) => {
      try {
        const { value } = await getDoc(machine);
        const at = locate(value, this.chat, term.address, machine);
        h.checkedAt = Date.now();
        const was = h.hidden;
        h.pane = at.host?.pane ?? null;
        h.tab = at.host?.tab ?? null;
        h.hidden = at.host ? at.host.hidden : null;
        if (was !== h.hidden) this.log(`host ${term.address}: ${at.host ? `pane ${at.host.pane}${at.host.hidden ? ", hidden" : ", shown"}` : "no pane"} in the layout document`);
        // No pane of this chat in the document: closing, or not written yet. Never write then.
        if (!at.chat || at.chat.tab !== this.place.tab) return;
        if (this.fallback?.terminal === term.address) return this.fallbackHide(term, null, cx, at.host?.px);
        if (at.host && at.host.tab !== this.place.tab) return; // another tab's: healHost restarts it here
        if (!h.hidden) {
          const recent = h.writes.filter((t) => Date.now() - t < 20000);
          if (recent.length >= 3) return this.fallbackHide(term, `the hidden flag didn't stick (${recent.length} writes in 20 s)`, cx);
          // The app's own change goes first; after ~20 s of that (a mismatch inStep can't explain), write anyway.
          const r = await hideHost(this.place.tab, term.address, { machine, force: Boolean(h.waitingSince) && Date.now() - h.waitingSince >= 20000, beforeWrite: () => this.beforeAppRead(term.address, cx) });
          if (r.did === "waiting") {
            h.waits = (h.waits ?? 0) + 1;
            h.waitingSince ??= Date.now();
            h.stale = true;
            if (Date.now() - h.waitingSince >= 20000 && !h.forceLogged) {
              h.forceLogged = true;
              this.log(`host ${term.address}: the layout document still differs from the app's tabs: writing anyway`);
            }
            return;
          }
          h.waitingSince = null;
          h.forceLogged = false;
          h.writes.push(Date.now());
          h.stale = true; // read it back
          this.log(`host ${term.address}: ${r.did === "added" ? `hidden pane ${r.pane} added` : r.did === "flagged" ? `pane ${r.pane} hidden` : `pane ${r.pane} already hidden`} (layout document)`);
          return;
        }
        h.errors = 0;
        // In the document, hidden: now its labels, so `hc ls` and every client agree where it is.
        // (A host labeled for another tab is healHost's.)
        if (!term.labels?.["herdr.tab"] && !h.labeling) {
          h.labeling = true;
          await this.labelHost(term.address, this.place).catch((e) => this.log(message(e)));
          h.labeling = false;
        }
      } catch (e) {
        this.log(`hiding the host ${term.address}: ${message(e)}`);
        // A server that Herdr can't reach says nothing about whether Herdr still hides panes: the chat checks again later.
        if (machine && (await serverState(machine).catch(() => null))?.state !== "connected") {
          h.stale = true;
          return;
        }
        h.errors++;
        h.error = message(e);
        if (h.errors >= 3) this.fallbackHide(term, `the layout document can't be written: ${h.error}`, cx);
      } finally {
        h.busy = false;
        this.debug.mark();
        cx.notify();
      }
    });
  }

  // Whether no pane or tab moved anywhere in the last second (see beforeAppRead).
  layoutQuiet() {
    const world = `${spaces().flatMap((s) => s.tabs.map((t) => t.id)).join(",")}|${panes().map((p) => p.pane).join(",")}`;
    if (world !== this.worldSig) { this.worldSig = world; this.worldSigAt = Date.now(); }
    return Date.now() - (this.worldSigAt ?? 0) > 1000;
  }

  // Labels a host for the tab that holds its hidden pane, or throws. Labels on a server leave its prefix out.
  async labelHost(address, { space, tab }) {
    const r = await hc(["label", address, `herdr.space=${bare(space)}`, `herdr.tab=${bare(tab)}`]);
    if (r.code !== 0) throw new Error(`hc label ${address}: ${hcError(r, "hc label").message}`);
    this.log(`host ${address}: labeled for tab ${tab}`);
  }

  // The app reads the layout document once per loop of its own (500 ms
  // apart). A change it makes between a write of ours and that read is lost:
  // its own write then conflicts, and it takes our document instead ("Layout
  // changed elsewhere": a tab just opened with a mod in it is gone). So the
  // write is rare (once per host), waits for a second with no tab or pane
  // moving, and lands just before the app's next read: a label written now
  // shows in terminals() when the app's loop takes it in, and the next loop
  // runs about 500 ms later. The write's process is started ahead and sends
  // at that time (hostpane.js rpc `at`), so its start-up doesn't push it
  // past the read. A host that can't take the label (it just ended) gets no write.
  async beforeAppRead(address, cx) {
    const n = String(Date.now());
    const r = await hc(["label", address, `pi-chat.sync=${n}`]);
    if (r.code !== 0) return false;
    const until = Date.now() + 1500;
    while (Date.now() < until) {
      if (terminals().find((t) => t.address === address)?.labels?.["pi-chat.sync"] === n) {
        this.phased = (this.phased ?? 0) + 1;
        return Date.now() + APP_READ_AFTER_ECHO;
      }
      await cx.sleep(10);
    }
    this.unphased = (this.unphased ?? 0) + 1; // no echo: written anyway
    return null;
  }

  // The fallback (split-glitch.md §4-E): the host's pane at 0 px
  // (layout.resize, a documented command), an 8 px seam instead of a hidden
  // pane. Never parked. A host without a pane is labeled for this tab first,
  // so the app adopts it.
  fallbackHide(term, reason, cx, px = null) {
    if (reason && this.fallback?.terminal !== term.address) {
      this.fallback = { terminal: term.address, reason, at: Date.now(), resized: null, resizedAt: 0 };
      this.log(`fallback for the host ${term.address}: ${reason}`);
      this.noticeFallback(reason);
    }
    const f = this.fallback;
    const pane = panes().find((p) => p.terminal === term.address);
    if (!pane) {
      if (term.labels?.["herdr.tab"] || f.labeled) return;
      f.labeled = true;
      const { space, tab } = this.place;
      cx.spawn(async () => { await hc(["label", term.address, `herdr.space=${bare(space)}`, `herdr.tab=${bare(tab)}`]); });
      return;
    }
    if (px === 0 || (f.resized === pane.pane && Date.now() - f.resizedAt < 3000)) return; // (px: what the document says)
    f.resized = pane.pane;
    f.resizedAt = Date.now();
    run("layout.resize", { id: pane.pane, px: 0 });
    this.log(`fallback: the host's pane ${pane.pane} resized to 0 px`);
  }

  // The fallback's notice: once per Herdr version (shared, so not once per
  // chat), naming the likely cause: the hidden flag is a Herdr internal.
  noticeFallback(reason) {
    let version = null;
    try { version = updates()?.app?.version ?? null; } catch {}
    const key = "pi-chat.hiddenPaneFallback";
    if (shared(key) === (version ?? "unknown")) return;
    setShared(key, version ?? "unknown");
    notify({
      title: "Pi chat",
      body: `Herdr${version ? ` ${version}` : ""} changed how panes hide; the chat uses a fallback: the agent's terminal sits in a thin seam at the tab's edge. (${reason})`,
      level: "warning",
    });
  }

  // Any route to the agent (the agents list, agent.next, a notification)
  // lands on the host's hidden pane: give the chat the focus back at once.
  // From render too (focused() changes re-render), not only the 400 ms tick.
  redirectFocus(cx) {
    const me = this.myPane();
    const host = this.hostPane();
    if (!me || !host || host.tab !== me.tab || focused()?.pane !== host.pane || this.handoff) return false;
    if (Date.now() - (this.redirectAt ?? 0) < 250) return false;
    this.redirectAt = Date.now();
    this.redirects = (this.redirects ?? 0) + 1;
    run("pane.focus", { pane: me.pane });
    this.refocus(cx);
    return true;
  }

  // Herdr marks an agent seen only when its terminal is drawn, and the host
  // never is: while the person looks at the chat (the window active, its tab
  // shown), the host's turn is labeled seen (herdr.seen, shared by every
  // client), so "done" becomes "idle" as for any agent you look at.
  markSeen(me, cx) {
    const term = this.conn.hostTerminal();
    if (!term || term.turn == null || !appWindow()?.active || focused()?.tab !== me.tab) return;
    const key = `${term.address}:${term.turn}`;
    if (String(term.labels?.["herdr.seen"] ?? "") === String(term.turn) || this.seenSent === key) return;
    this.seenSent = key;
    cx.spawn(async () => {
      const r = await hc(["label", term.address, `herdr.seen=${term.turn}`]);
      if (r.code !== 0) { this.seenSent = null; this.log(`hc label herdr.seen: ${hcError(r, "hc label").message}`); }
    });
  }

  // A host terminal that shouldn't run, ended once two checks 30 s apart agree:
  // - an orphan: its chat has no pane any more, and it didn't end itself
  //   (host/panewatch.ts): one whose chat's pane closed before it ever saw it
  //   (never armed), one whose watch couldn't reach the core;
  // - a duplicate: a second host of a chat whose registry names another live
  //   host (one that hung until the chat gave up on it and started another,
  //   connection.js START_MAX; one that somebody started by hand);
  // - a shell that herdr-core started in a host's place, and that didn't become the host again (host/resume.ts).
  // Each host is compared with the layout document of its own machine. A machine whose document can't be
  // read now is skipped: its hosts stay.
  sweepOrphans(cx) {
    this.sweptAt = Date.now();
    cx.spawn(async () => {
      const { docs } = await readDocs();
      const chatsOn = new Map(); // machine → the chats that have a pane in its document
      const docPanes = [];
      for (const { machine, doc } of docs) {
        if (!doc?.spaces) continue;
        const found = modPanes(doc, MOD, machine);
        docPanes.push(...found);
        chatsOn.set(machine, new Set(found.map((x) => x.props?.chat).filter(Boolean)));
      }
      if (!chatsOn.size) return;
      this.docPanes = docPanes;
      this.docAt = Date.now();
      const registries = new Map(); // "<machine>/<chat>" → its registry entry, read once per sweep
      const toEnd = new Map(); // terminal → why it goes
      for (const t of terminals()) {
        const chat = t.labels?.["pi-chat.chat"];
        if (t.state !== "live" || !chat) continue;
        const machine = machineOf(t.address);
        const chats = chatsOn.get(machine);
        if (!chats) continue;
        const key = `${machine ?? ""}/${chat}`;
        if (!registries.has(key)) registries.set(key, await readRegistry(chat, machine).catch(() => undefined));
        const entry = registries.get(key);
        const host = registeredHost(entry, machine);
        let why = null;
        if (!chats.has(chat)) why = `orphan host ${t.address} (chat ${chat} has no pane)`;
        else if (entry === undefined) continue; // a registry that can't be read names no host: the sweep ends no host of that chat
        else if (host && host.address !== t.address) why = `${t.address} is a second host of chat ${chat} (its registry names ${host.address})`;
        else if (!host && !runsHost(t)) why = `${t.address} is a shell in the place of chat ${chat}'s host`;
        if (!why) continue;
        toEnd.set(t.address, why);
        if (this.orphans?.get(t.address) !== why) continue;
        this.log(`${why}: ending it`);
        run("terminal.kill", { terminal: t.address });
      }
      this.orphans = toEnd;
      // The host removes the attachments of chats closed while their host was down (protocol.md
      // "Attachments"). It keeps them for the chats in this list: so the list comes from the document of
      // the host's own machine, and isn't sent if that document couldn't be read. The catch does nothing
      // because req logs a failure.
      const open = chatsOn.get(this.conn.machine ?? null);
      if (open && this.conn.status === "connected") this.req("sweep_attachments", { open: [...open] }).catch(() => {});
      this.closedCopies = await sweepCopies(chatsOn, this.closedCopies ?? new Set());
    });
  }

  // ---- a subagent's conversation -----------------------------------------------

  // The conversation that is shown: {id, store, timeline}. The `id` is the subagent's, null for the chat's own.
  get conversation() {
    return this.subagent?.store.loaded ? this.subagent : { id: null, name: null, store: this.store, timeline: this.timeline };
  }

  // What a request about the shown conversation says besides its own arguments (protocol.md `subagent`).
  get subagentArg() {
    const { id } = this.conversation;
    return id ? { subagent: id } : {};
  }

  // The host answers with the conversation (onRecord "subagent"), then goes on sending what is new in it.
  openSubagent(id, cx) {
    const sub = (this.subagent = { id, name: null, store: new Store(), timeline: new Timeline("herdr-chat-subagent", uiScale), connects: this.conn.connects });
    this.followSubagent(sub, cx);
  }

  followSubagent(sub, cx) {
    cx.spawn(async (cx) => {
      try {
        await this.req("open_subagent", { subagent: sub.id }, cx);
      } catch (e) {
        if (this.subagent !== sub) return;
        this.leaveSubagent(cx);
        this.flash(`Couldn't open the subagent: ${message(e)}`, cx);
      }
    });
  }

  closeSubagent(cx) {
    this.leaveSubagent(cx);
    this.req("close_subagent", {}, cx).catch(() => {}); // a lost connection closes it too
  }

  leaveSubagent(cx) {
    this.subagent = null;
    this.showsOther(cx);
  }

  // Another conversation is shown now.
  showsOther(cx) {
    this.moved();
    this.turnsRev++;
    this.turnsRetryAt = 0;
    this.turns = null;
    this.olderWanted = this.newerWanted = false;
    this.quote.clear();
    this.quote.offered = !this.conversation.id; // the quote goes to the composer
    this.syncCode(cx);
    this.syncOutputs(cx);
    this.focusInput();
  }

  // ---- records ------------------------------------------------------------------

  // Finished code blocks become retained views (codeview.js): made here, in
  // the record handler (never in render), updated when their props change.
  syncCode(cx) {
    const seen = new Set();
    const { items } = this.conversation.store.shown;
    for (let i = Math.max(0, items.length - 400); i < items.length; i++) {
      const it = items[i];
      if (it.kind !== "assistant" || !it.blocks?.length) continue;
      const last = it.blocks.length - 1;
      it.blocks.forEach((b, k) => {
        // Markdown: once the stream moved past it. Code: once its fence closed.
        if (b.type === "markdown" ? it.streaming && k === last : b.type !== "code" || b.open) return;
        const key = `${it.id}:${k}`;
        seen.add(key);
        this.setCodeProps(key, b, cx);
      });
    }
    for (const [k, v] of this.codeViews) if (!seen.has(k)) { v.entity.release(); this.codeViews.delete(k); this.codeSel.delete(k); }
  }

  // An open tool card's output is a retained view (codeview.js OutputView), so a
  // selection in it lives across renders: made for each open card here (never in
  // render), its props updated when the item or its full output changes, and
  // released once the card closes or the item goes.
  syncOutputs(cx) {
    const seen = new Set();
    for (const id of this.expanded) {
      const it = this.conversation.store.get(id);
      if (it?.kind !== "tool") continue;
      const full = this.full.get(id);
      const cur = this.outputViews.get(id);
      if (cur && cur.src.it === it && cur.src.full === full) { seen.add(id); continue; }
      const o = toolOutput(it, full);
      if (!o) continue;
      const props = { owner: this.uid, key: `out:${id}`, ...o };
      if (cur) {
        cur.src = { it, full };
        cur.entity.set_props(props);
      } else if (cx?.new) this.outputViews.set(id, { entity: cx.new(OutputView, props), src: { it, full } });
      else continue;
      seen.add(id);
    }
    for (const [id, v] of this.outputViews) if (!seen.has(id)) { v.entity.release(); this.outputViews.delete(id); this.codeSel.delete(`out:${id}`); }
  }

  setCodeProps(key, b, cx) {
    const cur = this.codeViews.get(key);
    const block = b ?? cur?.block;
    if (!block) return;
    const props = block.type === "markdown" ? { owner: this.uid, key, markdown: block.text ?? "", id: `md-${key.replace(":", "-")}` }
      : { owner: this.uid, key, lang: block.lang ?? null, code: block.code ?? "", lines: block.lines ?? null,
        full: this.expanded.has(`code:${key}`), copied: this.copiedAt.has(`code:${key}`) };
    if (!cur) {
      if (!cx?.new) return;
      this.codeViews.set(key, { entity: cx.new(CodeView, props), props, block });
      return;
    }
    const p = cur.props;
    if (p.markdown === props.markdown && p.code === props.code && p.lang === props.lang && p.full === props.full && p.copied === props.copied && (p.lines?.length ?? 0) === (props.lines?.length ?? 0)) return;
    cur.props = props;
    cur.block = block;
    cur.entity.set_props(props);
  }

  // set_theme (protocol v2): the colors the host draws mermaid SVGs with.
  // After each connect, and whenever theme() changes.
  syncTheme(cx) {
    const t = theme();
    const colors = { background: t.background, foreground: t.foreground, muted: t.muted, border: t.border, accent: t.accent };
    for (let i = 0; i < 16; i++) colors[`ansi${i}`] = t[`ansi${i}`];
    const dark = Boolean(settings()?.dark ?? true);
    const key = `${this.conn.connects}:${JSON.stringify(colors)}:${dark}`;
    if (key === this.themeSent) return;
    this.themeSent = key;
    this.req("set_theme", { colors, dark }, cx).then(() => { this.themeOk = true; }, () => { this.themeOk = false; });
  }

  // The host process: another one counts its items' ids from 1 again.
  hostKey() {
    const { pid, startedAt } = this.conn.welcome?.host ?? {};
    return pid ? `${pid}:${startedAt}` : null;
  }

  onRecord(rec, cx) {
    if (rec.t === "welcome") {
      this.readSizes(cx);
      cx.spawn(async (cx) => {
        const note = await this.updater.onWelcome(rec, this.healing?.oldPid);
        if (note) this.flash(note, cx);
        this.debug.mark();
        cx.notify();
      });
    } else if (rec.t === "snapshot") {
      this.copies.from(this.conn.machine, this.conn.welcome?.host);
      const paged = Boolean(this.store.page);
      const same = this.store.snapshot(rec, this.hostKey());
      this.turnsRev++;
      this.turnsRetryAt = 0;
      this.moved();
      if (!same) {
        this.timeline.unpin();
        this.turns = null;
      }
      if (!same && paged) this.timeline.toBottom(); // what they read is gone
      this.loadedAt = Date.now();
      if (!this.cwd) this.cwd = this.store.state.cwd;
      this.full.clear();
      // The composer has this text already, but the link dropped before the host got the confirmation.
      const { editorText } = this.store.state;
      if (editorText != null && editorText === this.editorAcked) this.req("ack_editor_text", {}, cx);
      this.afterState(cx);
      this.syncCode(cx);
      this.syncOutputs(cx);
      // After a lost connection, the host doesn't know any more what this view shows.
      const sub = this.subagent;
      if (sub && sub.connects !== this.conn.connects) {
        sub.connects = this.conn.connects;
        this.followSubagent(sub, cx);
      }
    } else if (rec.t === "subagent" || rec.t === "subagent_patch") {
      const sub = this.subagent;
      if (sub?.id !== rec.subagent) return; // the person has gone back
      if (rec.t === "subagent_patch") sub.store.patch(rec);
      else {
        const opens = !sub.store.loaded;
        const paged = Boolean(sub.store.page);
        const same = sub.store.snapshot(rec, this.hostKey());
        if (!same) {
          sub.timeline.unpin();
          this.turns = null;
        }
        if (!same && paged) sub.timeline.toBottom(); // what they read is gone
        sub.name = rec.name;
        if (opens) this.showsOther(cx);
      }
      this.turnsRev++;
      this.syncCode(cx);
      this.syncOutputs(cx);
    } else if (rec.t === "patch") {
      if (!this.store.patch(rec)) {
        this.log(`seq gap at ${rec.seq} (had ${this.store.seq}): resync`);
        this.conn.resync();
        return;
      }
      if (rec.state) this.afterState(cx);
      // A turn began, or an answer ended (a stream's end comes as a delta).
      if (rec.remove?.length || rec.upsert?.some((it) => it.kind === "user" || (it.kind === "assistant" && !this.store.get(it.id)?.streaming))) this.turnsRev++;
      // A delta that only ends the stream (`streaming: false`) carries no blocks: its last markdown chunk is new to syncCode too.
      if (rec.upsert?.some((it) => it.kind === "assistant" && (it.blocks || "blocksFrom" in it || "streaming" in it))) this.syncCode(cx);
      if (this.outputViews.size || rec.upsert?.some((it) => this.expanded.has(it.id))) this.syncOutputs(cx);
    } else if (rec.t === "open_chat") {
      // Without the original space, tab.new could open the folder on another machine.
      const until = Date.now() + FAST_MS;
      const open = (cx) => {
        if (this.findPlace()?.space) return this.newChat(cx, { cwd: rec.cwd, chat: rec.chat, background: rec.background === true });
        if (Date.now() >= until) return this.flash("Couldn't find this chat's space to open a new tab.", cx);
        this.lookupPlace(cx);
        cx.timer.after(120, open);
      };
      open(cx);
    } else if (rec.t === "toast") {
      notify({ title: "Pi", body: rec.text, level: rec.level === "warning" ? "warning" : rec.level === "error" ? "error" : "info" });
      this.log(`toast ${rec.level}: ${rec.text}`);
    } else if (rec.t === "bye") {
      this.log(`bye: ${rec.reason}`);
      // Closed on purpose: another chat took the session over (not our own replaceHost).
      if (rec.reason === "shutdown" && !this.replacing()) this.byeAt = Date.now();
    }
  }

  afterState(cx) {
    const s = this.store.state;
    this.dialog.sync(s.dialog);
    this.composer.dialogKeys = s.dialog?.method === "select" || s.dialog?.method === "confirm";
    // The host drops a suggestion when a run starts: the next one shows, even with the same text as one typed over.
    if (!s.suggestion) this.composer.dropped = null;
    if (s.editorText != null && s.editorText !== this.editorAcked) {
      // The host piles up text until it is acknowledged: only what this view hasn't added yet goes in.
      const added = this.editorAcked && s.editorText.startsWith(`${this.editorAcked}\n\n`) ? s.editorText.slice(this.editorAcked.length + 2) : s.editorText;
      this.editorAcked = s.editorText;
      this.toComposer(added);
      this.req("ack_editor_text", {}, cx);
    } else if (s.editorText == null) this.editorAcked = null;
    if (this.composer.menu?.kind === "slash") this.updateMenu(cx);
  }

  // ---- ops ------------------------------------------------------------------------

  req(op, args = {}, cx, opts) {
    const at = Date.now();
    const entry = { op, at, ok: null };
    this.ops.push(entry);
    if (this.ops.length > 40) this.ops.shift();
    return this.conn.req(op, args, opts).then((data) => {
      entry.ok = true;
      entry.data = data;
      this.debug.mark();
      return data;
    }, (e) => {
      entry.ok = false;
      entry.error = message(e);
      this.log(`${op} failed: ${message(e)}`);
      this.debug.mark();
      throw e;
    });
  }

  // Run an op from an event: errors go to the flash line.
  fire(op, args, cx, then) {
    cx.spawn(async (cx) => {
      try {
        const d = await this.req(op, args, cx);
        then?.(d, cx);
      } catch (e) {
        this.flash(`${op}: ${message(e)}`, cx);
      }
      cx.notify();
    });
  }

  // Text (and image chips) handed to the composer: a queued message taken out to edit, a send
  // the agent rejected, text the host returns (`editorText`), a quote (quote.js). It goes after what is typed there,
  // never over it.
  toComposer(text, images = []) {
    const now = this.composer.value.replace(/\s+$/, "");
    if (text) this.composer.set(now.trim() ? `${now}\n\n${text}` : text);
    for (const im of images) this.composer.addChip(im.path, { size: im.size ?? null });
    this.focusComposer();
  }

  // Scrolls to the end of the conversation. As with the wheel (renderChat), the Quote button goes.
  toLatest(cx) {
    this.moved();
    this.showEnd(cx);
  }

  // The person or the host moved the view: a jump or a step that still waits for the host must not move it again.
  moved() {
    this.moves++;
    this.jump = this.dragTarget = null;
  }

  showEnd(cx) {
    const { store, timeline } = this.conversation;
    this.jump = null;
    timeline.toBottom();
    this.quote.clear();
    if (store.page) {
      store.closePage();
      this.syncCode(cx);
    }
  }

  // The rows of what the timeline shows (rows.js).
  buildRows() {
    const { store } = this.conversation;
    return buildRows(store.shown.items, store.state, Boolean(store.page));
  }

  // The host's list of turns, oldest first: {id, prompt, reply?} (protocol.md "turns").
  async listTurns(cx) {
    while (this.turns?.rev !== this.turnsRev) {
      const rev = this.turnsRev;
      const d = await this.req("turns", this.subagentArg, cx);
      if (rev === this.turnsRev) this.turns = { rev, list: d?.turns ?? [] };
    }
    return this.turns.list;
  }

  // From turn to turn (dir: -1 to the one before, 1 to the next). Steps that come faster than the host answers add up.
  stepTurn(dir, cx) {
    const { moves } = this;
    cx.spawn(async (cx) => {
      this.stepping = this.stepping.then(() => this.stepFrom(dir, moves, cx)).catch((e) => this.flash(`Couldn't find the turn: ${message(e)}`, cx));
      await this.stepping;
      this.debug.mark();
      cx.notify();
    });
  }

  // From the prompt jumped to last, else from what is at the top of the view. Past the newest turn is the end of the conversation.
  async stepFrom(dir, moves, cx) {
    if (moves !== this.moves) return;
    const { store, timeline } = this.conversation;
    if (dir > 0 && timeline.sticky && !this.jump) return; // at the end already
    const { shown } = store;
    const loaded = shown.items.filter((it) => it.kind === "user").map((it) => it.id);
    const at = this.jump?.id ?? (loaded.includes(timeline.pin) ? timeline.pin : null); // an opened notice is pinned too
    const from = at ?? (dir < 0 ? loaded[0] : loaded.at(-1));
    let to = at === null ? timeline.promptFrom(dir) : loaded.includes(at) ? loaded[loaded.indexOf(at) + dir] : null;
    if (!to && (this.jump || (dir < 0 ? shown.hasOlder : store.page))) {
      const turns = await this.listTurns(cx);
      if (moves !== this.moves) return;
      const i = turns.findIndex((x) => x.id === from);
      // No prompt is loaded: the last turn is a long one, and its prompt is further up.
      to = i >= 0 ? turns[i + dir]?.id : from === undefined && dir < 0 ? turns.at(-1)?.id : null;
    }
    if (to && !(dir > 0 && timeline.nearEnd(to))) this.goTo(to, cx);
    else if (dir > 0) this.showEnd(cx);
  }

  // Puts a prompt at the top of the view. If it isn't loaded, a page around it comes first, and until then nothing moves.
  jumpTo(id, cx) {
    this.moved();
    this.goTo(id, cx);
  }

  goTo(id, cx) {
    if (this.showTurn(id, cx)) return;
    const jump = (this.jump = { id });
    cx.spawn((cx) => this.openTurn(jump, cx));
  }

  // The minimap's drag came to this turn. A loaded one shows at once. For the others, one page is asked for at a time,
  // and then the one for where the pointer is by then: the turns it passed in between are skipped.
  dragTo(id, cx) {
    if (this.conversation.store.get(id)) return this.jumpTo(id, cx);
    this.moves++;
    this.dragTarget = id;
    if (this.loadingDrag) return;
    this.loadingDrag = true;
    cx.spawn(async (cx) => {
      while (this.dragTarget !== null) {
        const next = this.dragTarget;
        this.dragTarget = null;
        if (!this.showTurn(next, cx)) await this.openTurn((this.jump = { id: next }), cx);
      }
      this.loadingDrag = false;
    });
  }

  // Puts a loaded prompt at the top of the view. Returns whether it is loaded.
  showTurn(id, cx) {
    const { store, timeline } = this.conversation;
    if (!store.get(id)) return false;
    if (store.index.has(id)) store.closePage();
    this.jump = null;
    this.quote.clear();
    timeline.pinTo(id);
    this.syncCode(cx);
    cx.notify();
    return true;
  }

  // Loads the page around the prompt of `jump`, and shows it.
  async openTurn(jump, cx) {
    const { id } = jump;
    try {
      const d = await this.req("history", { ...this.subagentArg, around: id, limit: 100 }, cx);
      if (this.jump !== jump) return; // another jump, Latest or another conversation came first
      if (!d?.items?.some((it) => it.id === id)) throw new Error("the host doesn't have it");
      this.conversation.store.open(d.items, d.hasOlder);
      this.showTurn(id, cx);
    } catch (e) {
      if (this.jump !== jump) return;
      this.jump = null;
      this.flash(`Couldn't go to that message: ${message(e)}`, cx);
    } finally {
      this.debug.mark();
      cx.notify();
    }
  }

  // The turn being read, for the minimap: the one jumped to, the newest while following, else the one at the top of
  // the view. Null above the first prompt.
  currentTurn(turns) {
    const { store, timeline } = this.conversation;
    const { pin, sticky } = timeline;
    if (pin !== null) return pin;
    if (sticky) return turns.at(-1)?.id ?? null;
    const at = timeline.promptAtTop();
    if (at !== null) return at;
    // The top of the view is before the first loaded prompt, so in the turn before that one.
    const first = store.shown.items[0];
    return first ? turns.filter((x) => older(x, first)).at(-1)?.id ?? null : null;
  }

  // The minimap, unless the whole conversation fits. From render, so it only notices that the list of turns is out of
  // date: tick() fetches it, and until then the old one stays.
  minimapView(cx) {
    const { store, timeline } = this.conversation;
    const { shown, held } = store;
    const fits = !shown.hasOlder && !store.page && timeline.total <= timeline.viewH;
    this.turnsWanted = !fits && !held && this.turns?.rev !== this.turnsRev && (!store.working() || this.turnMissing());
    const turns = fits ? [] : this.turns?.list ?? [];
    const strip = this.pad(), { viewH } = timeline;
    const props = { owner: this.uid, n: this.mapProps.n, rev: turns.length ? this.turns.rev : null, current: this.currentTurn(turns), width: this.width, viewH, strip, text: sizes().textSize };
    // A view can't get its props during a render, so it gets them after it.
    if (Object.keys(props).some((k) => props[k] !== this.mapProps[k])) {
      this.mapProps = { ...props, n: props.n + 1 };
      cx.spawn(async (cx) => {
        await cx.sleep(1);
        this.giveMap(cx);
      });
    }
    return div().absolute().top(0).right(0).w(strip).h(viewH).child(this.mapView);
  }

  // Gives the minimap its props. Herdr sometimes says that a view is gone when it isn't, and then drops them. So a view
  // that refuses them is replaced, and tick() calls this again until the minimap has them.
  giveMap(cx) {
    if (this.minimap?.p.n === this.mapProps.n) return;
    try {
      this.mapView.set_props(this.mapProps);
    } catch (e) {
      this.log(`minimap: ${message(e)}`);
      this.mapView = cx.new(Minimap, this.mapProps);
      cx.notify();
    }
  }

  // Whether the newest prompt isn't in the list of turns. While Pi works, only that makes the minimap ask for the list
  // again: each step of a run changes no more than the preview of its reply, which can wait for the run's end.
  turnMissing() {
    const newest = this.conversation.store.items.filter((it) => it.kind === "user").at(-1);
    return !this.turns || Boolean(newest && !this.turns.list.some((x) => x.id === newest.id));
  }

  // After a failure, the minimap goes without or keeps its old marks, and asks again later. An older host fails each
  // time (protocol.md v3.16).
  fetchTurns(cx) {
    this.loadingTurns = true;
    const { store } = this.conversation;
    cx.spawn(async (cx) => {
      try {
        await this.listTurns(cx);
      } catch { // logged by req()
        if (store === this.conversation.store) this.turnsRetryAt = Date.now() + TURNS_RETRY_MS;
      } finally {
        this.loadingTurns = false;
      }
      this.debug.mark();
      cx.notify();
    });
  }

  // `mode`: "auto" (Enter: steers while the agent works) or "followUp" (Alt+Enter: after this run).
  // A follow-up taken out of its lane for editing goes back to it on Enter (its lane never changes implicitly).
  send(cx, mode = "auto") {
    // An image that the host can't read yet (a paste being saved, a file on its way to the server) and a dropped
    // file whose path isn't in the text yet: the message waits for them, as typed.
    if (this.composer.chips.some((c) => !c.path)) return this.flash("Attaching the image…", cx);
    if (this.uploading.size) return this.flashUploading(cx);
    const editing = this.editingQueued;
    if (mode === "auto" && editing?.lane === "followUp") mode = "followUp";
    this.editingQueued = null;
    // The draft as typed (its skill pills as `/skill:…`, its chips), for when the send fails.
    const draft = { text: this.composer.value.replace(/\s+$/, ""), images: this.composer.chips.map((c) => ({ path: c.path, size: c.size })) };
    const text = this.composer.message().replace(/\s+$/, "");
    const images = draft.images.map((c) => c.path);
    if (!text.trim() && !images.length) return;
    const m = /^\/(\S+)\s*([\s\S]*)$/.exec(text.trim());
    // /reload on a host older than the install restarts the host, not just the agent.
    if (m?.[1] === "reload" && !images.length && this.updater.canRestart(this.conn.welcome)) {
      this.composer.clear();
      this.updater.want();
      const quietNow = quiet(this.store.state, this.conn.hostTerminal()?.address);
      return this.flash(quietNow ? `Restarting on ${this.updater.label()}` : `Restarts on ${this.updater.label()} when Pi is done`, cx);
    }
    if (m && !images.length) {
      const cmd = this.commandList().find((c) => c.name === m[1]);
      if (cmd?.handler === "client") {
        this.composer.clear();
        this.clientCommand(m[1], m[2].trim(), cx);
        return;
      }
    }
    this.composer.clear();
    rememberWords(text, (m) => this.log(m));
    this.toLatest(cx);
    // A failed send's draft goes back to the composer (a rejection after the host answered `pending`
    // comes back as `editorText` instead). A send that timed out or lost the link may have gone through
    // all the same: the draft comes back, with a warning.
    cx.spawn(async (cx) => {
      try {
        await this.req("send", { text, ...(images.length ? { images } : {}), mode }, cx, { timeout: SEND_TIMEOUT_MS });
      } catch (e) {
        this.toComposer(draft.text, draft.images);
        this.editingQueued ??= editing;
        this.flash(sendError(e), cx);
      }
      cx.notify();
    });
  }

  // The question that the agent ended its work with, if its buttons show: once no run works, and not after a click.
  closingQuestion() {
    const s = this.store.state;
    return s.phase === "idle" && !s.dialog && !this.answering ? s.closingQuestion ?? null : null;
  }

  // A click on an answer sends it as the person's message. What is typed in the composer stays there.
  answerClosing(text, cx) {
    this.answering = true; // a second click must not send it twice
    this.timeline.toBottom();
    cx.spawn(async (cx) => {
      try {
        await this.req("send", { text, mode: "auto" }, cx, { timeout: SEND_TIMEOUT_MS });
      } catch (e) {
        this.flash(sendError(e), cx);
      } finally {
        this.answering = false;
      }
      cx.notify();
    });
  }

  // A click on the answer that closes the chat. Its tab goes, or only its pane if the person put others beside it.
  closeChat(cx) {
    const me = this.findPlace();
    if (!me) return this.flash("The chat doesn't know its tab yet. Try again in a moment.", cx);
    const host = this.hostPane()?.pane;
    const others = panes().some((p) => p.tab === me.tab && p.pane !== me.pane && p.pane !== host);
    // Without `confirmed`, Herdr asks before the space's last tab takes the space along. The buttons stay, in case the person says no.
    // (`pane.close` for a chat that is alone would skip that question: the host then closes the rest of the tab, as confirmed.)
    if (others) run("pane.close", { pane: me.pane });
    else run("tab.close", { id: me.tab });
  }

  abort(cx) {
    this.fire("abort", {}, cx, (d, cx) => {
      const restored = (d?.restored ?? []).filter(Boolean);
      if (restored.length) {
        const now = this.composer.value.trim();
        this.composer.set([...restored, ...(now ? [now] : [])].join("\n\n"));
      }
      this.focusComposer();
      cx.notify();
    });
  }

  clientCommand(name, rest, cx) {
    if (name === "model") {
      if (rest) {
        const [provider, ...id] = rest.split("/");
        return this.fire("set_model", id.length ? { provider, modelId: id.join("/") } : { model: rest }, cx);
      }
      return this.openModelPicker(cx);
    }
    if (name === "thinking") {
      if (rest) return this.fire("set_thinking", { level: rest }, cx);
      return this.openThinkingPicker(cx);
    }
    if (name === "resume") return this.openSessionsPicker(cx);
    if (name === "fork") return this.openForkPicker(cx);
    if (name === "transcript") return this.showTranscript(cx);
    if (name === "copy") {
      const text = this.store.lastAssistantText();
      if (text) {
        cx.write_to_clipboard(text);
        this.copied = text.length;
        this.flash("Copied the last answer", cx);
      } else this.flash("Nothing to copy yet", cx);
      return;
    }
    // The rest of the client built-ins come from the host (protocol.md "What
    // decides the built-in commands"): one with `argv` is a terminal utility
    // (/login, /settings…) run as it is; any other is a hand-off to Pi's own TUI
    // on this session (/tui, /tree, /export…).
    const cmd = this.store.state.commands.find((c) => c.name === name && c.handler === "client");
    if (cmd?.argv?.length) return this.startHandoff("utility", name, cx, cmd.argv, cmd.input);
    return this.startHandoff("session", name, cx, null, cmd?.input);
  }

  /** The server that the chat runs on, or null for this computer. */
  server() {
    return this.place?.machine ?? this.conn.machine;
  }

  // The chip shows at once, pending, while the clipboard's image is saved (a large one takes seconds), and
  // gets its file when the host answers. Its label stays "Pasted image": the saved file's name is made up.
  // The host reads the clipboard of its own machine, so for a chat on a server the mod reads this computer's
  // and copies the image there. A clipboard that can't be read at all (Linux: no wl-paste or xclip, no
  // display) is an error that says why, shown as it is; an empty one, "no image".
  pasteImage(cx) {
    const chip = this.composer.addChip(null, { pending: true, label: "Pasted image" });
    this.debug.mark();
    cx.notify();
    const server = this.server();
    this.settleChip(chip, server
      ? putClipboardImage(this.conn.hostTerminal()?.address, server).then((path) => this.req("attach_image", { path }, cx))
      : this.req("clipboard_image", {}, cx).then((d) => {
        if (!d?.path) throw new Error("The clipboard has no image");
        return d;
      }), cx);
  }

  drop(paths, cx) {
    const server = this.server();
    for (const p of paths) if (IMAGE.test(p)) this.attachImage(p, server, cx);
    const files = paths.filter((p) => !IMAGE.test(p));
    if (server && files.length) this.uploadFiles(files, server, cx);
    else this.mention(files);
    this.focusComposer();
    this.debug.mark();
    cx.notify();
  }

  // Names files of the chat's machine in the text, from the chat's folder where they are in it.
  mention(paths) {
    let text = this.composer.value;
    for (const p of paths) {
      const rel = this.cwd && p.startsWith(this.cwd + "/") ? p.slice(this.cwd.length + 1) : p;
      text += (text && !/\s$/.test(text) ? " " : "") + `@${rel} `;
    }
    if (text !== this.composer.value) this.composer.set(text);
  }

  // Copies dropped files to the chat's server, then names the copies in the text, in the order of the drop.
  // A file that can't be copied isn't named, and the hint line says why.
  uploadFiles(paths, server, cx) {
    const terminal = this.conn.hostTerminal()?.address;
    const files = paths.map((path) => ({ path, name: baseName(path) }));
    for (const f of files) this.uploading.add(f);
    this.flashUploading(cx);
    cx.spawn(async (cx) => {
      const failed = [];
      const copies = await Promise.all(files.map((f) => putFile(f.path, terminal, server).catch((e) => void failed.push(message(e)))));
      for (const f of files) this.uploading.delete(f);
      this.mention(copies.filter(Boolean));
      if (failed.length) this.flash(failed.join(" · "), cx);
      else if (this.flashText?.uploading) this.flashUploading(cx);
      this.debug.mark();
      cx.notify();
    });
  }

  // The hint line names the dropped files that are on their way, if any.
  flashUploading(cx) {
    const names = [...this.uploading].map((f) => f.name).join(", ");
    this.flash(names && `Copying ${names} to ${this.server()}…`, cx);
    if (this.flashText) this.flashText.uploading = true;
  }

  // A dropped image's chip holds the dropped file until the host has made the chat's copy
  // (attach_image), which the chip can show: a send in between carries the file itself.
  // A host on a server can't read the dropped file, so there the chip has no file until then.
  attachImage(path, server, cx) {
    const chip = this.composer.addChip(server ? null : path, { pending: true, label: baseName(path) });
    const file = server ? putFile(path, this.conn.hostTerminal()?.address, server) : Promise.resolve(path);
    this.settleChip(chip, file.then((path) => this.req("attach_image", { path }, cx)), cx);
  }

  // A pending chip gets the file the host made (`request`: {path, size}). A chip removed meanwhile (or
  // sent away with a cleared composer) lets go of that file; a failure takes the chip away, with its reason.
  settleChip(chip, request, cx) {
    cx.spawn(async (cx) => {
      try {
        const { path, size } = await request;
        if (this.composer.chips.includes(chip)) Object.assign(chip, { path, size: size ?? null });
        else this.req("detach_image", { path }).catch(() => {});
      } catch (e) {
        const i = this.composer.chips.indexOf(chip);
        if (i >= 0) {
          this.composer.removeChip(i);
          this.flash(message(e), cx);
        }
      }
      chip.pending = false;
      this.debug.mark();
      cx.notify();
    });
  }

  // ---- menus and pickers --------------------------------------------------------

  updateMenu(cx) {
    const w = this.composer.wanted();
    if (!w) {
      this.composer.menu = null;
      return;
    }
    const prev = this.composer.menu;
    if (w.kind === "slash") {
      const list = w.skillsOnly ? this.commandList().filter((c) => c.source === "skill") : this.commandList();
      const items = slashItems(list, w.query);
      const same = prev?.kind === "slash" && prev.query === w.query && prev.start === w.start;
      const sel = same ? Math.min(prev.sel, Math.max(0, items.length - 1)) : 0;
      this.composer.menu = items.length ? { kind: "slash", query: w.query, items, sel, start: w.start, skillsOnly: Boolean(w.skillsOnly) } : null;
      return;
    }
    if (prev?.kind === "files" && prev.query === w.query) return;
    const menu = { kind: "files", query: w.query, items: prev?.kind === "files" ? prev.items : [], sel: 0, loading: true };
    this.composer.menu = menu;
    const token = (this.filesToken = (this.filesToken ?? 0) + 1);
    cx.spawn(async (cx) => {
      try {
        const d = await this.req("files", { query: w.query, limit: 50 }, cx);
        if (token !== this.filesToken || this.composer.menu !== menu) return;
        menu.items = d?.files ?? [];
        menu.loading = false;
        if (!menu.items.length) this.composer.menu = null;
      } catch {
        if (this.composer.menu === menu) this.composer.menu = null;
      }
      this.debug.mark();
      cx.notify();
    });
  }

  // The slash commands: the host's (built-ins, then the agent's).
  commandList() {
    return this.store.state.commands ?? [];
  }

  // The shortcut a slash command shares, for the menu: "⇧⌘M" beside /model.
  slashKey(name) {
    const a = { model: "model", thinking: "effort", resume: "resume", tui: "tui" }[name];
    return a ? keyHint(a) : null;
  }

  pickMenu(i, cx, { complete = false } = {}) {
    const m = this.composer.menu;
    const it = m?.items?.[i ?? m.sel];
    if (!it) return;
    if (m.kind === "files") {
      this.composer.insertFile(it);
    } else if (it.source === "skill") { // a pill; the person goes on typing
      this.composer.insertSkill({ command: it.name, name: it.name.replace(/^skill:/, "") });
    } else if (complete || /^</.test(it.args ?? "")) { // required args: complete, let the person type them
      this.composer.set(`/${it.name} `);
      this.composer.menu = null;
    } else {
      this.composer.set(`/${it.name}`);
      this.composer.menu = null;
      this.send(cx);
    }
    // A command that opened a picker (/resume, /thinking) leaves the keyboard in it.
    if (this.picker) this.picker.focus();
    else this.focusComposer();
    this.debug.mark();
    cx.notify();
  }

  openPicker(picker, cx) {
    // A press outside the picker closed it on the way to the chip that opens it: a toggle, not a reopen.
    if (this.pickerClosed?.kind === picker.kind && Date.now() - this.pickerClosed.at < 350) return;
    this.picker = picker;
    this.composer.menu = null;
    picker.focus();
    this.debug.mark();
    cx.notify();
  }

  closePicker(cx) {
    this.picker = null;
    this.focusComposer();
    this.debug.mark();
    cx.notify();
  }

  // A press outside the open menu or picker closes it (the composer keeps its text).
  outside(cx) {
    if (this.picker) {
      this.pickerClosed = { kind: this.picker.kind, at: Date.now() };
      this.closedBy = "outside";
      return this.closePicker(cx);
    }
    if (this.composer.menu) {
      this.composer.menu = null;
      this.closedBy = "outside";
      this.debug.mark();
      cx.notify();
    }
  }

  // The mouse wheel over the open menu or picker: its rows move, the selection stays.
  wheel(dy, cx) {
    const m = this.picker ?? this.composer.menu;
    if (!m) return;
    const moved = this.picker ? this.picker.wheel(dy) : wheelMenu(m, dy, m.items?.length ?? 0);
    this.debug.mark();
    if (moved) cx.notify();
  }

  // The chat-scoped shortcuts (shortcuts.js, KEYS.md).
  shortcut(a, cx) {
    this.lastShortcut = { action: a, at: Date.now() };
    this.log(`shortcut ${a}`);
    const toggle = (kind, open) => (this.picker?.kind === kind ? this.closePicker(cx) : open());
    switch (a) {
      case "steer": return this.send(cx);
      case "followUp": return this.send(cx, "followUp");
      case "model": return toggle("model", () => this.openModelPicker(cx));
      case "effort": return toggle("thinking", () => this.openThinkingPicker(cx));
      case "cycleEffort": return this.cycleEffort(cx);
      case "stop":
        if (!this.store.working()) return this.flash("Nothing to stop", cx);
        return this.abort(cx);
      case "tui": return this.startHandoff("session", "tui", cx);
      case "resume": return toggle("sessions", () => this.openSessionsPicker(cx));
      case "latest": this.toLatest(cx); break;
      // Without a composer, a dialog's answers get ↑ and ↓ from the conversation.
      case "prevTurn": return (this.conversation.id && this.dialogKey("pichat_up", cx)) || this.stepTurn(-1, cx);
      case "nextTurn": return (this.conversation.id && this.dialogKey("pichat_down", cx)) || this.stepTurn(1, cx);
      case "focusComposer":
        if (this.picker) this.picker = null;
        if (this.subagent) this.closeSubagent(cx);
        this.focusComposer();
        break;
      case "newChat": return this.newChat(cx);
      default: this.log(`unknown shortcut ${a}`);
    }
    this.debug.mark();
    cx.notify();
  }

  hasThinking() {
    return this.thinkingLevels().length > 0;
  }

  // There is no level to choose: say why.
  noThinking(cx) {
    const { model, phase } = this.store.state;
    this.flash(model ? "Pi has no thinking levels for this model" : phase === "starting" ? "Pi hasn't started yet" : "Pi isn't running", cx);
  }

  // Shift+Tab: the next thinking level (effort) the agent lists, wrapping around.
  cycleEffort(cx) {
    if (!this.hasThinking()) return this.noThinking(cx);
    const levels = this.thinkingLevels();
    const next = levels[(levels.indexOf(this.store.state.thinking) + 1) % levels.length]; // unknown or unset: the first
    this.flash(`Thinking: ${next}`, cx);
    this.fire("set_thinking", { level: next }, cx);
  }

  // A queued row (chrome.js queueChips): × removes it, ⇄ moves it to the other
  // lane, a click takes it back into the composer (sending re-queues it).
  queueRow(op, id, cx) {
    const q = /** @type {{steeringIds?: (string | null)[]}} */ (this.store.state.queue);
    const lane = q?.steeringIds?.includes(id) ? "steer" : "followUp";
    if (op === "remove") return this.fire("queue_remove", { message: id }, cx);
    if (op === "move") {
      const to = lane === "steer" ? "followUp" : "steer";
      this.flash(to === "steer" ? "Steering with it now" : "Moved to the follow-ups: it goes after this run", cx);
      return this.fire("queue_move", { message: id, to }, cx);
    }
    if (op === "edit") {
      return this.fire("queue_edit", { message: id }, cx, (d, cx) => {
        this.toComposer(d?.text ?? "", (d?.images ?? []).map((path) => ({ path })));
        this.editingQueued = { lane };
        const k = chordOf("steer") === "enter" || !chordOf("steer") ? "Enter" : keyHint("steer");
        this.flash(lane === "followUp" ? `Editing a follow-up: ${k} queues it again` : `Editing a steer: ${k} steers with it`, cx);
        this.debug.mark();
      });
    }
    this.log(`unknown queue control ${op}`);
  }

  // A new chat tab beside this one: this folder, or `cwd` on `session` (/resume, another folder's).
  // With `background`, the person stays in this chat.
  newChat(cx, { cwd = this.cwd, session = null, background = false, chat = `c-${randomBytes(4).toString("hex")}` } = {}) {
    const place = this.findPlace();
    const hostEnv = props()?.hostEnv; // (E2E: the fake pi's scenario)
    this.lastNewChat = chat;
    run("tab.new", { name: "pi", ...(place?.space ? { space: place.space } : {}), ...(background ? { focus: false } : {}), mod: MOD,
      props: { chat, ...(cwd ? { cwd } : {}), ...(session ? { session } : {}), ...(hostEnv ? { hostEnv } : {}) } });
    if (background) this.startHostOf({ chat, cwd, hostEnv: hostEnv ?? null }, cx);
    this.debug.mark();
  }

  // Herdr runs a chat's mod only once its tab is shown. So this chat starts the host of a tab that it opened in the
  // background, as that tab's own chat would, and lets go of it once it answers. It also gives the host its hidden pane
  // and its labels, so that Herdr counts the new chat among its agents at once. What this chat can't do, such as when
  // it closes first, the new chat does when it shows (keepHostHidden).
  startHostOf({ chat, cwd, hostEnv }, cx) {
    let place = null;
    const conn = new Connection({
      chat, cwd, hostEnv, session: null, place: () => place, onRecord: () => {},
      onRelease: () => conn.close(), // it answered: after an update, a new chat's host is of a newer release than this chat
      log: (m) => this.log(`${chat}: ${m}`),
      onChange: (cx) => {
        if (conn.status === "failed") this.flash(`The new chat has no host yet: ${conn.error}`, cx);
        if (conn.status === "connected" || conn.status === "failed") conn.close();
      },
    });
    conn.start(cx);
    cx.spawn(async (cx) => {
      const until = Date.now() + BACKGROUND_HOST_MS;
      let listed = false, error = null;
      while (!(conn.closed && (listed || conn.status === "failed")) && Date.now() < until) {
        try {
          // The new tab reaches the layout document a moment late.
          if (!place) {
            const { docs } = await readDocs();
            place = docs.flatMap(({ machine, doc }) => modPanes(doc, MOD, machine)).find((x) => x.props?.chat === chat) ?? null;
          }
          if (place && !spaces().some((s) => s.tabs.some((t) => t.id === place.tab))) {
            this.log(`${chat}: its tab was closed`);
            return conn.close();
          }
          const host = place && !listed ? conn.hostTerminal() : null;
          if (host && this.layoutQuiet()) listed = await this.listHost(host.address, place, cx);
        } catch (e) {
          if (message(e) !== error) this.log(`${chat}: hiding its host: ${message(e)}`);
          error = message(e);
        }
        await cx.sleep(place ? 1000 : 120);
      }
      if (!conn.closed) this.log(`${chat}: gave up on its host (${conn.error ?? conn.status}${place ? "" : ", no tab"})`);
      else if (!listed && conn.status !== "failed") this.log(`${chat}: its host has no hidden pane yet: the new chat adds it when it shows`);
      conn.close();
    });
  }

  // One step to put the host of a chat in a background tab among Herdr's agents: whether it is done. First the hidden
  // pane, then the labels: the app would show a labeled terminal without a pane. hideHost says "already" only once the
  // app has taken the pane in (inStep), so a write of ours that the app overwrote is made again.
  async listHost(address, place, cx) {
    const r = await hideHost(place.tab, address, { machine: place.machine, beforeWrite: () => this.beforeAppRead(address, cx) });
    if (r.did !== "already") return false;
    await this.labelHost(address, place);
    return true;
  }

  openModelPicker(cx) {
    cx.spawn(async (cx) => {
      try {
        const { models } = await this.req("models", {}, cx);
        const picker = new Picker("model", "Model", [], (it, cx) => {
          this.closePicker(cx);
          this.fire("set_model", { provider: it.m.provider, modelId: it.m.id }, cx);
        }, { hint: keyHint("model") });
        // Keep the current tab when the first or last star changes the tab order.
        let scope = models.some(m => m.enabled) ? "" : null; // "" favorites, null all, otherwise provider id
        const refresh = (models, cx) => {
          const cur = this.store.state.model;
          models = [...models].sort((a, b) => Number(Boolean(b.enabled)) - Number(Boolean(a.enabled)));
          const providers = [...new Set(models.map(m => m.provider))].sort();
          const tabs = [null, ...(providers.length > 1 ? providers : [])];
          if (models.some(m => m.enabled)) tabs.unshift("");
          if (!tabs.includes(scope)) scope = null;
          const show = (i, cx) => {
            scope = tabs[i];
            const rows = models.filter(m => scope === "" ? m.enabled : !scope || m.provider === scope)
              .map(m => ({ value: `${m.provider}/${m.id}`, label: m.name || m.id, detail: `${m.enabled ? "★ " : ""}${m.provider}/${m.id}`, current: cur?.provider === m.provider && cur.id === m.id, m }));
            picker.setItems(rows, {}, cx);
            this.debug.mark();
          };
          picker.scopes = tabs.length === 1 ? null : {
            labels: tabs.map(p => p === "" ? "Favorites" : p ? modelTab(p) : "All"), index: tabs.indexOf(scope), onChange: show,
          };
          show(tabs.indexOf(scope), cx);
        };
        refresh(models, cx);
        let saving = false;
        picker.onFavorite = (cx) => {
          const m = picker.items()[picker.sel]?.m;
          if (!m) return;
          if (saving) return this.flash("Still saving the last favorite. Try again shortly.", cx);
          saving = true;
          cx.spawn(async cx => {
            try {
              const d = await this.req("set_favorite", { provider: m.provider, modelId: m.id, favorite: !m.enabled }, cx);
              if (this.picker === picker) { refresh(d.models, cx); cx.notify(); }
            } catch (e) {
              this.flash(`favorite: ${message(e)}`, cx);
            } finally { saving = false; }
          });
        };
        this.openPicker(picker, cx);
      } catch (e) {
        this.flash(`models: ${message(e)}`, cx);
      }
    });
  }

  openThinkingPicker(cx) {
    if (!this.hasThinking()) return this.noThinking(cx);
    const cur = this.store.state.thinking ?? "off";
    const items = this.thinkingLevels().map((l) => ({ value: l, label: l, current: l === cur }));
    this.openPicker(new Picker("thinking", "Thinking level", items, (it, cx) => {
      this.closePicker(cx);
      this.fire("set_thinking", { level: it.value }, cx);
    }, { hint: keyHint("effort") }), cx);
  }

  // Whether the cost shows (the footer's and each run's): settings.json doesn't hide it
  // (`"cost": false`; readConfig, as the updater last read it: at start and on each welcome).
  costShown() {
    return this.updater.cfg?.showCost !== false;
  }

  // The thinking levels to choose from; none until the host says.
  thinkingLevels() {
    return this.store.state.thinkingLevels;
  }

  // /resume: this folder's sessions, or every folder's (Tab, as in Pi's own picker),
  // every one, newest first. The host searches them (name, first message, folder, the
  // text of the messages) as the filter changes, and is asked again while it's still reading them (`loading`).
  // This folder's switches this chat; another folder's opens in a chat tab there.
  openSessionsPicker(cx) {
    const SCOPES = ["cwd", "all"];
    let seq = 0;
    const row = (s, scope, now) => ({
      value: s.path, s, current: s.path === this.store.state.sessionFile,
      label: oneLine(s.name || s.firstMessage) || baseName(s.path),
      match: s.match,
      meta: [scope === "all" && s.cwd ? tildePath(s.cwd, this.homeDir) : null, s.messageCount == null ? null : plural(s.messageCount, "message"), relTime(s.modified, now)]
        .filter(Boolean).join(" · "),
    });
    const load = (cx, refresh) => {
      const n = ++seq;
      const live = () => n === seq && this.picker === picker;
      cx.spawn(async (cx) => {
        try {
          for (let again = refresh; ; again = false) {
            const scope = SCOPES[picker.scopes.index];
            const d = await this.req("sessions", { scope, query: picker.query, refresh: again }, cx);
            if (!live()) return;
            const now = Date.now();
            picker.empty = scope === "all" ? "No sessions yet" : "No sessions in this folder yet";
            picker.setItems((d?.sessions ?? []).map((s) => row(s, scope, now)), { progress: d?.loading ?? null }, cx);
            this.debug.mark();
            cx.notify();
            if (!d?.loading) return;
            await cx.sleep(300);
            if (!live()) return;
          }
        } catch (e) {
          if (!live()) return;
          picker.setItems([], {}, cx);
          this.flash(`sessions: ${message(e)}`, cx);
        }
      });
    };
    const picker = new Picker("sessions", "Resume a session", [], (it, cx) => {
      this.closePicker(cx);
      if (it.s.here) this.fire("switch_session", { path: it.value }, cx);
      else this.newChat(cx, { cwd: it.s.cwd, session: it.value });
    }, {
      hint: keyHint("resume"), loading: true,
      scopes: { labels: ["This folder", "All folders"], index: 0, onChange: (_i, cx) => load(cx, true) },
      onQuery: (cx) => load(cx, false),
    });
    this.openPicker(picker, cx);
    load(cx, true);
  }

  // /fork: the person's messages, newest first. The pick makes a new session up to
  // that message (the agent's own fork; this one stays as it was) and puts the
  // message back in the composer, to edit and send.
  openForkPicker(cx) {
    cx.spawn(async (cx) => {
      try {
        const d = await this.req("fork_points", {}, cx);
        const items = (d?.points ?? []).map((p, i) => ({ value: p.id, label: oneLine(p.text) || "(an image)", detail: i === 0 ? "the last message" : null }));
        if (!items.length) return this.flash("Nothing to fork from yet", cx);
        this.openPicker(new Picker("fork", "Fork from a message", items, (it, cx) => {
          this.closePicker(cx);
          this.fire("fork", { point: it.value }, cx, (r, cx) => {
            this.composer.set(r?.text ?? "");
            this.focusComposer();
          });
        }), cx);
      } catch (e) {
        this.flash(`fork: ${message(e)}`, cx);
      }
    });
  }

  // ---- keys ---------------------------------------------------------------------

  // ↑, ↓ and Enter in the open dialog's list of answers. Returns whether there is one.
  dialogKey(a, cx) {
    const dlg = this.store.state.dialog;
    if (!dlg || !this.composer.dialogKeys || !["pichat_up", "pichat_down", "pichat_enter"].includes(a)) return false;
    const n = dlg.method === "select" ? (dlg.options ?? []).length : 2;
    if (a === "pichat_enter") {
      if (dlg.method === "select") this.answer("option", dlg.options[this.dialog.sel]?.id, cx);
      else this.answer("confirm", this.dialog.sel === 0, cx);
    } else if (n) { this.dialog.sel = (this.dialog.sel + (a === "pichat_up" ? -1 : 1) + n) % n; this.dialog.reveal(); }
    this.debug.mark();
    cx.notify();
    return true;
  }

  action(a, cx) {
    this.log(`action ${a}`);
    const pk = this.picker;
    const m = this.composer.menu?.items?.length ? this.composer.menu : null;
    if (!pk && !m && !this.composer.value.trim() && this.dialogKey(a, cx)) {
      // The dialog's card took it.
    } else if (pk) {
      if (a === "pichat_up") pk.move(-1);
      else if (a === "pichat_down") pk.move(1);
      else if (a === "pichat_enter") pk.choose(null, cx);
      else if (a === "pichat_tab") pk.tab(cx);
      else if (a === "pichat_escape") this.closePicker(cx);
    } else if (a === "pichat_up" && m) this.composer.moveSel(-1);
    else if (a === "pichat_down" && m) this.composer.moveSel(1);
    else if (a === "pichat_enter" && m) return this.pickMenu(null, cx);
    else if (a === "pichat_tab" && m) return this.pickMenu(null, cx, { complete: true });
    else if (a === "pichat_tab") this.composer.takeSuggestion();
    else if (a === "pichat_up") this.composer.recall(this.store.sentPrompts(), -1);
    else if (a === "pichat_down") this.composer.recall(this.store.sentPrompts(), 1);
    else if (a === "pichat_enter") this.send(cx);
    else if (a === "pichat_stop") this.abort(cx);
    else if (a === "pichat_escape") {
      if (m) this.composer.menu = null;
      else if (this.store.state.dialog) this.answer("cancel", null, cx);
      else if (this.store.working()) this.abort(cx);
    }
    this.debug.mark();
    cx.notify();
  }

  answer(kind, value, cx) {
    const d = this.store.state.dialog;
    if (!d) return;
    let args;
    if (kind === "cancel") args = { dialog: d.id, cancelled: true };
    else if (kind === "confirm") args = { dialog: d.id, confirmed: Boolean(value) };
    else if (kind === "submit") args = { dialog: d.id, value: this.dialog.value() };
    else args = { dialog: d.id, option: value };
    this.lastAnswer = { ...args, at: Date.now() };
    this.fire("dialog_answer", args, cx);
    this.focusComposer();
  }

  toggle(id, cx) {
    if (id.startsWith("g-")) {
      const r = this.buildRows().find((x) => x.id === id);
      const now = this.groups.get(id) ?? (r ? defaultOpen(r) : false);
      this.groups.set(id, !now);
      this.animateGroup(id, now ? "close" : "open", cx);
    } else {
      const { store, timeline } = this.conversation;
      const isNotice = store.get(id)?.kind === "notice";
      if (this.expanded.has(id)) {
        this.expanded.delete(id);
        if (isNotice) timeline.closing(id);
      } else {
        this.expanded.add(id);
        if (isNotice) timeline.opening(id);
      }
    }
    if (id.startsWith("code:")) this.setCodeProps(id.slice(5), null, cx);
    else this.syncOutputs(cx);
    this.debug.mark();
    cx.notify();
  }

  // A group's cards slide open or shut: step 0 draws the start height, step
  // 1 the end one (the transition runs natively between them), then the
  // explicit height goes. `groupH` keeps each open group's natural height.
  animateGroup(id, target, cx) {
    const a = { target, step: 0, h: this.groupH.get(id) ?? null, at: Date.now() };
    this.groupAnims.set(id, a);
    cx.spawn(async (cx) => {
      if (target === "close" || a.h != null) {
        await cx.sleep(20);
        if (this.groupAnims.get(id) !== a) return;
        a.step = 1;
        cx.notify();
      }
      await cx.sleep(240);
      if (this.groupAnims.get(id) === a) { this.groupAnims.delete(id); cx.notify(); }
    });
  }

  // h: as on_size_change reports it (window pt); kept in layout px, the unit .h() takes.
  groupMeasured(id, pt, cx) {
    const h = pt / uiScale();
    if (Math.abs((this.groupH.get(id) ?? -1) - h) < 0.01) return;
    this.groupH.set(id, h);
    const a = this.groupAnims.get(id);
    if (a?.target === "open" && a.h == null) {
      a.h = h;
      a.step = 1;
      cx.notify();
    }
  }

  setHover(id, on, cx) {
    const next = on ? id : this.hover === id ? null : this.hover;
    if (next === this.hover) return;
    this.hover = next;
    this.debug.mark();
    cx.notify();
  }

  // The diagram under the pointer (rich.js shows its ⤢ enlarge hint).
  setSvgHover(key, on, cx) {
    const next = on ? key : this.svgHover === key ? null : this.svgHover ?? null;
    if (next === (this.svgHover ?? null)) return;
    this.svgHover = next;
    this.debug.mark();
    cx.notify();
  }

  // The status chips' popover (chrome.js), opened and closed by its trigger.
  setStatusesOpen(open, cx) {
    this.statusesOpen = open;
    this.debug.mark();
    cx.notify();
  }

  // Text selected in a code block or a tool's output (codeview.js) or in answers (copySelected), on ⌘C.
  copySelection(text, cx) {
    cx.write_to_clipboard(text);
    this.lastCopy = { id: "code-selection", len: text.length, text: text.slice(0, 500) };
    this.flash(`Copied ${text.length} character${text.length === 1 ? "" : "s"}`, cx);
  }

  copy(id, text, cx) {
    cx.write_to_clipboard(text ?? "");
    this.copied = (text ?? "").length;
    this.copiedAt.set(id, Date.now());
    this.lastCopy = { id, len: (text ?? "").length };
    if (id.startsWith("code:")) this.setCodeProps(id.slice(5), null, cx);
    this.debug.mark();
    cx.notify();
  }

  // Edit and resend: the message's text back in the composer. The person's own messages
  // only: a report card (`from`) is another agent's.
  editResend(it, cx) {
    if (it.kind !== "user" || it.from) return;
    this.composer.set(typedText(it));
    this.focusComposer();
    this.debug.mark();
    cx.notify();
  }

  // An image or diagram, big, in a dialog over the window.
  enlarge(path, size, cx) {
    if (this.copies.pending(path)) return this.flash(`${baseName(path)} is still being copied from ${this.conn.machine}`, cx);
    const why = this.copies.why(path);
    if (why) {
      this.copies.retry(path);
      return this.flash(why, cx);
    }
    const rel = homeRel(this.copies.here(path), appHome());
    if (!rel) return this.flash("Can't show a file outside the app's folder", cx);
    const w = Math.min(1400, Math.max(320, (size?.w ?? 900) + 48));
    const h = Math.min(1000, Math.max(240, (size?.h ?? 600) + 80));
    this.enlarged = path;
    openOverlay({ mod: MOD, kind: "dialog", width: 0.85, height: 0.85, props: { release: ownRelease(), viewer: { path: rel, w: size?.w ?? null, h: size?.h ?? null, want: [w, h] } } });
    this.debug.mark();
  }

  // An SVG's natural size, from its viewBox / width / height (read once, off
  // render). Raster images come with theirs (items' `imageSizes`): the mod
  // can't read them (no fs.read grant), and a size read late would resize a drawn row.
  svgSize(path) {
    if (!path) return null;
    if (this.svgSizes.has(path)) return this.svgSizes.get(path);
    if (/\.svg$/i.test(path) && this.copies.here(path)) this.svgWanted.add(path);
    return null;
  }

  loadSizes(cx) {
    // A new host can have replaced the copies since svgSize() asked. Such a file is left out: svgSize() asks again once its new copy is here.
    const want = [...this.svgWanted].map((p) => [p, this.copies.here(p)]).filter(([, file]) => file);
    this.svgWanted.clear();
    for (const [p] of want) this.svgSizes.set(p, null);
    cx.spawn(async (cx) => {
      for (const [p, file] of want) {
        try {
          const sz = await readSvgSize(file);
          if (sz) this.svgSizes.set(p, sz);
        } catch {}
      }
      cx.notify();
    });
  }

  absPath(path) {
    return path.startsWith("/") ? path : `${this.folder}/${path}`;
  }

  // The folder that the shown conversation works in: a subagent can have a worktree of its own.
  get folder() {
    return (this.conversation.id && this.conversation.store.state.cwd) || (this.cwd ?? this.store.state.cwd);
  }

  // A file a tool touched, in an editor (files.js).
  openFile(path, line, cx) {
    const me = this.myPane();
    const abs = this.absPath(path);
    this.lastOpen = { path: abs, line, at: Date.now(), how: null };
    cx.spawn(async (cx) => {
      try {
        const r = await openFile({ path: abs, line, cwd: this.folder, pane: me?.pane, tab: me?.tab, space: this.place?.space, machine: this.place?.machine });
        this.lastOpen.how = r.how;
        if (r.terminal) {
          this.editorTerm = { address: r.terminal, at: Date.now(), seen: false };
        }
      } catch (e) {
        this.lastOpen.how = "failed";
        this.flash(`open ${path}: ${message(e)}`, cx);
      }
      this.debug.mark();
      cx.notify();
    });
  }

  // A link clicked in markdown the chat draws (links.js): a web page in the browser, a file on the chat's
  // machine in the editor, as a tool card's path. Anything else is refused out loud, not dropped.
  openLink(url, cx) {
    const to = linkTarget(url);
    if (to.kind === "web") cx.open_url(to.url);
    else if (to.kind === "file") {
      // A tool's path exists; a link's may not (or be a folder): say so, not an empty editor. fs/promises
      // reads only under home; readTextFile reads anywhere: null when absent, an error for a folder (and for
      // a binary or a big file, which open).
      cx.spawn(async (cx) => {
        const why = await readTextFile(this.absPath(to.path), { on: this.place?.machine ?? null }).then((t) => (t === null ? "no such file" : null),
          (e) => (/directory|os error 21\b/i.test(message(e)) ? "it's a folder" : null));
        if (why === "no such file") await this.openMatch(to.path, to.line, cx);
        else if (why) this.flash(`Not opening ${to.path}: ${why}`, cx);
        else this.openFile(to.path, to.line, cx);
      });
    } else this.flash(`Not opening ${to.url || "an empty link"}: only web pages and local files open`, cx);
  }

  // A path that isn't a file as written, such as a file name alone: the host looks for the files that it can
  // mean (protocol.md `find_file`). One opens; of several, the person picks.
  async openMatch(path, line, cx) {
    let files, partial;
    try {
      ({ files, partial } = await this.req("find_file", { path }, cx));
    } catch (e) {
      return this.flash(`Not opening ${path}: no such file in the chat's folder, and the search failed: ${message(e)}`, cx);
    }
    if (!files.length) return this.flash(`Not opening ${path}: ${partial ? "not found, but the folder holds too many files to search them all" : "no such file"}`, cx);
    if (files.length === 1) return this.openFile(files[0], line, cx);
    const root = `${this.cwd ?? this.store.state.cwd}/`;
    const items = files.map((file) => {
      const shown = file.startsWith(root) ? file.slice(root.length) : file;
      return { value: file, label: baseName(file), detail: shown.slice(0, -baseName(file).length - 1) };
    });
    this.pickerClosed = null; // the click may have closed another path's list, which is no reason to keep this one shut
    this.openPicker(new Picker("path", `Open ${path}`, items, (it, cx) => {
      this.closePicker(cx);
      this.openFile(it.value, line, cx);
    }), cx);
  }

  // Extension statuses: the non-empty ones, minus those hidden from the footer.
  visibleStatuses() {
    const hidden = new Set(this.prefs.hiddenStatuses);
    return this.store.state.statuses.map((x) => ({ key: x.key, spans: x.spans, text: spansText(x.spans).trim() }))
      .filter((x) => x.text && !hidden.has(x.key));
  }

  hiddenStatuses() {
    const hidden = new Set(this.prefs.hiddenStatuses);
    return this.store.state.statuses.filter((x) => hidden.has(x.key) && spansText(x.spans).trim());
  }

  widgetOpen(key) {
    return Boolean(this.prefs.widgetsOpen[key]);
  }

  more(id, cx) {
    this.fire("tool_output", { ...this.subagentArg, item: id }, cx, (d) => {
      this.full.set(id, d?.text ?? "");
      this.syncOutputs(cx);
      this.debug.mark();
    });
  }

  // The click handlers' code, by name (also `pi-chat.click:<name>`).
  control(name, cx) {
    const what = name;
    if (what.startsWith("proposal:")) return this.proposalControl(what, cx);
    switch (what) {
      case "chip:model": return this.openModelPicker(cx);
      case "chip:thinking": return this.openThinkingPicker(cx);
      case "handoff:return": return this.returnToChat(cx);
      case "handoff:show": return this.showHandoff(cx);
      case "handoff:close": return this.closeTui(cx);
      case "handoff:cancel": this.confirmClose = null; break;
      case "busy:open": return this.openBusyTui(cx);
      case "busy:restart": return this.restartBusyTui(cx);
      case "busy:cancel": this.busyTui = null; break;
      case "conflict:go": return this.goToConflict(cx);
      case "conflict:take": return this.fire("take_over", {}, cx);
      case "statuses": return this.setStatusesOpen(!this.statusesOpen, cx);
      case "update:restart": this.updater.want(); break;
      case "update:install": this.updater.install(cx); break;
      case "protocol:restart": {
        const host = this.conn.hostTerminal();
        if (host) this.replaceHost(host, "update", cx);
        break;
      }
      case "branch": {
        const what = this.store.state.git?.name;
        if (!what) return;
        cx.write_to_clipboard(what);
        this.copied = what.length;
        this.lastCopy = { id: "branch", len: what.length, text: what };
        return this.flash(`Copied ${what}`, cx);
      }
      case "status:toggle-hidden": this.showHidden = !this.showHidden; break;
      case "latest": this.toLatest(cx); break;
      case "back": this.closeSubagent(cx); break;
      case "send": return this.send(cx);
      case "stop": return this.abort(cx);
      case "restart":
        if (this.conn.status === "stopped" || this.conn.status === "failed") { this.byeAt = null; this.conn.restart(); }
        else this.fire("resume", {}, cx);
        break;
      case "dialog:submit": return this.answer("submit", null, cx);
      case "dialog:cancel": return this.answer("cancel", null, cx);
      default:
        if (what.startsWith("dialog:value:")) { this.dialog.field?.set_value?.(what.slice(13)); break; }
        if (what.startsWith("picker:scope:")) return this.picker?.scope(Number(what.slice(13)), cx);
        if (what.startsWith("picker:")) return this.picker?.choose(Number(what.slice(7)), cx);
        if (what.startsWith("copy:")) {
          const it = this.conversation.store.get(what.slice(5));
          if (it) this.copy(`msg:${it.id}`, it.kind === "user" ? typedText(it) : it.text ?? "", cx);
          break;
        }
        if (what.startsWith("edit:")) {
          const it = this.conversation.store.get(what.slice(5));
          if (it) this.editResend(it, cx);
          break;
        }
        if (what.startsWith("enlarge:chip:")) {
          const ch = this.composer.chips[Number(what.slice(13))];
          if (ch?.path) this.enlarge(ch.path, ch.size, cx);
          break;
        }
        if (what.startsWith("chip-x:")) {
          this.composer.removeChip(Number(what.slice(7)));
          break;
        }
        if (what.startsWith("enlarge:")) {
          const [, id, k] = what.split(":");
          const it = this.conversation.store.get(id);
          const svg = it?.blocks?.[Number(k)]?.svg;
          const img = svg ?? it?.images?.[Number(k)] ?? it?.imagePaths?.[Number(k)];
          if (img) this.enlarge(img, svg ? this.svgSize(svg) : it.imageSizes?.[Number(k)] ?? null, cx);
          break;
        }
        if (what.startsWith("open:")) {
          const it = this.conversation.store.get(what.slice(5));
          const d = it?.detail;
          if (d?.path) this.openFile(d.path, lineOf(d), cx);
          break;
        }
        if (what.startsWith("answer:")) {
          const q = this.closingQuestion();
          const text = q?.answers[Number(what.slice(7))];
          if (text && text === q.closesChat) this.closeChat(cx);
          else if (text) this.answerClosing(text, cx);
          break;
        }
        if (what.startsWith("queue:")) {
          const [, op, id] = what.split(":");
          return this.queueRow(op, id, cx);
        }
        if (what.startsWith("subagent:")) return this.openSubagent(what.slice(9), cx);
        if (what.startsWith("widget:")) {
          const k = what.slice(7);
          this.prefs.widgetsOpen[k] = !this.prefs.widgetsOpen[k];
          savePrefs(this.prefs);
          break;
        }
        if (what.startsWith("status:hide:") || what.startsWith("status:show:")) {
          const k = what.slice(12);
          const set = new Set(this.prefs.hiddenStatuses);
          if (what.startsWith("status:hide:")) set.add(k); else set.delete(k);
          this.prefs.hiddenStatuses = [...set];
          savePrefs(this.prefs);
          break;
        }
        this.log(`unknown control ${name}`);
    }
    this.debug.mark();
    cx.notify();
  }

  commands(cx) {
    const queue = [];
    let wake = null;
    cx.spawn(async () => {
      for (;;) {
        queue.push(await nextCommand());
        if (wake) wake();
      }
    });
    cx.spawn(async (cx) => {
      for (;;) {
        if (!queue.length) await new Promise((r) => (wake = r));
        wake = null;
        const c = queue.shift();
        try {
          this.command(c, cx);
        } catch (e) {
          this.log(`command ${c}: ${message(e)}`);
        }
        this.debug.mark();
        cx.notify();
      }
    });
  }

  command(c, cx) {
    this.log(`command ${c}`);
    // codesel:<block key>:<line>:<col>:<line>:<col>: select in a code block, as a drag does (E2E).
    if (c.startsWith("codesel:")) {
      const [r0, c0, r1, c1] = c.split(":").slice(-4).map(Number);
      const key = c.slice(8).split(":").slice(0, -4).join(":");
      const v = this.codeSel.get(key);
      if (v) { v.sel = { a: { r: r0, c: c0 }, b: { r: r1, c: c1 } }; v.focus.focus(); cx.notify(this.viewOf(key)); }
      else this.log(`codesel: no code block ${key}`);
      return;
    }
    if (c === "focus") this.focusInput(); else if (c.startsWith("toggle:")) this.toggle(c.slice(7), cx);
    else if (c.startsWith("click:")) this.control(c.slice(6), cx);
    else if (c.startsWith("scroll:by:")) {
      const dy = Number(c.slice(10));
      if (Number.isFinite(dy)) this.conversation.timeline.scrollBy(dy); else this.log(`scroll:by: not a number: ${c.slice(10)}`);
    }
    else if (c === "scroll:up") this.conversation.timeline.scrollBy(600);
    else if (c === "scroll:down") this.conversation.timeline.scrollBy(-600);
    else if (c.startsWith("key:")) this.action(`pichat_${c.slice(4)}`, cx);
    else if (c.startsWith("drop:")) this.drop(c.slice(5).split(","), cx);
    else if (c.startsWith("hover:")) this.setHover(c.slice(6) || this.hover, Boolean(c.slice(6)), cx);
    else if (c.startsWith("svghover:")) this.setSvgHover(c.slice(9) || this.svgHover, Boolean(c.slice(9)), cx);
    else if (c === "clear") this.composer.clear();
    else if (c.startsWith("wheel:")) this.wheel(Number(c.slice(6)), cx);
    else if (c === "outside") this.outside(cx);
    else if (c.startsWith("shortcut:")) this.shortcut(c.slice(9), cx);
    else if (c.startsWith("type:")) { this.composer.set(this.composer.value + c.slice(5)); this.updateMenu(cx); } // E2E: when the window drops keys
  }

  // ---- terminal hand-offs ----------------------------------------------------------

  showTranscript(cx) {
    // The host's pane is hidden (a zoom can't show it): a peek over the tab.
    const term = this.conn.hostTerminal();
    if (!term) return this.flash("The chat's host isn't running", cx);
    run("terminal.peek", { terminal: term.address });
    this.transcript = "peek";
    this.debug.mark();
    cx.notify();
  }

  // mode "session": the chat's session in the agent's TUI (op handoff → its
  // argv, then resume); "utility": a built-in's own argv (/login, /settings),
  // in the chat's folder, then resume. Either runs in a terminal with no pane,
  // shown in a dialog over the chat (openTermDialog): the chat stays where it
  // is, and the dialog closes when the terminal ends. `input`: typed into the
  // terminal once the agent is idle ("/login"), so the person lands on that screen.
  startHandoff(mode, name, cx, utilityArgv, input) {
    if (this.handoff) return this.flash("Pi's terminal is already open", cx);
    const machine = this.conn.machine; // the session, the login and the settings are where the chat's host runs
    this.handoff = { mode, name, terminal: null, at: Date.now(), overlay: null };
    this.debug.mark();
    cx.spawn(async (cx) => {
      try {
        // The terminal's name is taken while it runs, as when another computer opened it: the person opens or ends it.
        const busy = await this.busyTerminal(machine);
        if (busy) {
          this.handoff = null;
          this.busyTui = { terminal: busy.address, name: busy.labels?.["pi-chat.tui.command"] ?? null, retry: [mode, name, utilityArgv, input] };
          this.log(`/${name}: ${busy.address} still runs`);
          this.debug.mark();
          cx.notify();
          return;
        }
        const cfg = await readConfig(machine);
        // The TUI's command: the adapter's (`pi --session <file>`). The
        // person's settings `pi.tui` replaces the program, keeping its arguments.
        const prog = cfg.pi.tui;
        let argv;
        if (mode === "session") {
          const d = await this.req("handoff", {}, cx, { timeout: 20000 });
          if (!d?.argv?.length) throw new Error("this chat has no session yet");
          argv = prog ? withProgram(d.argv, prog) : [...d.argv];
        } else argv = prog ? withProgram(utilityArgv, prog) : [...utilityArgv];
        // No herdr.space/tab labels: no pane, so the layout and the chat's tab stay as they are.
        const out = await hcOutput("run", ...(machine ? ["--on", machine] : []), "--bg", "--json", "--no-parent", "--name", `chat-tui-${this.chat}`, "--cwd", this.cwd ?? this.store.state.cwd ?? "/",
          "--label", `pi-chat.tui=${this.chat}`, "--label", `pi-chat.tui.command=${name}`, "--", ...argv);
        this.handoff.terminal = JSON.parse(out).address;
        this.handoff.argv = argv;
        this.log(`handoff ${name}: ${argv.join(" ")} in ${this.handoff.terminal}`);
        this.openTermDialog();
        // The host owns the hand-off: it watches this terminal and resumes when it ends.
        if (mode === "session") this.req("handoff_started", { terminal: bare(this.handoff.terminal) }, cx)
          .then(() => { this.handoff && (this.handoff.reported = true); }, () => {});
        if (input) this.typeWhenIdle(this.handoff.terminal, input);
      } catch (e) {
        this.flash(`/${name}: ${message(e)}`, cx);
        const wasSession = this.handoff?.mode === "session"; // (a utility never stopped the agent)
        this.handoff = null;
        if (wasSession && this.store.state.phase === "handoff") this.fire("resume", {}, cx);
      }
      this.debug.mark();
      cx.notify();
    });
  }

  // The live terminal named chat-tui-<chat> on the chat's machine, as hc says, or null. If hc can't tell, `hc run` says what is wrong.
  async busyTerminal(machine) {
    try {
      const t = JSON.parse(await hcOutput("get", qualify(machine, `chat-tui-${this.chat}`), "--json"));
      return t.state === "live" ? { ...t, address: qualify(machine, t.address) } : null;
    } catch {
      return null;
    }
  }

  // A terminal still open: Open it shows it here, as if this computer had started it.
  openBusyTui(cx) {
    const h = this.busyTui;
    this.busyTui = null;
    if (!h || this.handoff) return;
    // The host's hand-off goes on without this computer; it resumes by itself when the terminal ends.
    const reported = h.terminal === this.reportedTerminal();
    const name = h.name ?? (reported ? "tui" : null);
    this.handoff = { mode: reported ? "session" : "utility", name, terminal: h.terminal, at: Date.now(), overlay: null, reported };
    this.log(`handoff ${name ?? "?"}: opened ${h.terminal}`);
    this.openTermDialog();
    this.debug.mark();
    cx.notify();
  }

  // A terminal still open: End it and start again ends it, then starts what the person asked for.
  restartBusyTui(cx) {
    const h = this.busyTui;
    this.busyTui = null;
    if (!h) return;
    this.debug.mark();
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        // The command `hc kill` returns once the terminal has ended, so its name is free again.
        await hcOutput("kill", h.terminal, "--json");
      } catch (e) {
        if (e.kind !== "not_found") return this.flash(`/${h.retry[1]}: ${message(e)}`, cx);
      }
      this.log(`ended ${h.terminal}`);
      const [mode, name, argv, input] = h.retry;
      this.startHandoff(mode, name, cx, argv, input);
    });
  }

  // The terminal that the host says the hand-off is in, as this computer names it: the host leaves its server's name out.
  reportedTerminal() {
    return qualify(this.conn.machine, this.store.state.handoff?.terminal) ?? null;
  }

  // Whether terminals() has the terminals of the chat's machine. It has none of a server that Herdr can't reach, so
  // a terminal missing from it may still run. The chat's host is on the same machine: if it's listed, the others are too.
  listsTerminals() {
    return !this.conn.machine || Boolean(this.conn.hostTerminal());
  }

  // The hand-off's terminal in a dialog over the window, under termbar.js's bar.
  openTermDialog() {
    const reported = this.reportedTerminal();
    const h = this.handoff ?? (reported ? { mode: "session", name: "tui", terminal: reported } : null);
    if (!h?.terminal) return;
    const termbar = { terminal: h.terminal, mode: h.mode, title: h.name === "tui" ? "Pi · terminal UI" : h.name ? `Pi · /${h.name}` : "Pi · terminal" };
    h.overlay = openOverlay({ kind: "dialog", modal: true, width: 0.86, height: 0.86, layout: { type: "column", children: [
      { type: "block", size: { px: boxPx(40) }, content: { mod: MOD, props: { release: ownRelease(), termbar } } },
      { type: "block", content: { terminal: h.terminal } },
    ] } });
    if (!this.handoff) this.handoff = { ...h, at: Date.now(), seen: true, reported: true };
  }

  // Types `text` into a terminal once its agent is idle (`hc wait`, then `hc send --if idle`).
  typeWhenIdle(terminal, text) {
    hc(["wait", terminal, "--timeout", "30", "--json"])
      .then(() => hc(["send", terminal, text, "--if", "idle", "--json"]))
      .then((r) => this.log(`typed ${text} into ${terminal}: ${(r?.stdout ?? "").trim()}`), (e) => this.log(`typing ${text} into ${terminal}: ${message(e)}`));
  }

  finishHandoff(cx) {
    const h = this.handoff;
    this.handoff = null;
    this.confirmClose = null;
    if (h.overlay) closeOverlay(h.overlay);
    this.log(`handoff ${h.name} finished`);
    if (h.mode === "utility" || !h.reported) this.fire("resume", {}, cx);
    const me = this.myPane();
    if (me) run("pane.focus", { pane: me.pane });
    this.refocus(cx);
    this.debug.mark();
  }

  // The banner's Show it: the hand-off's terminal in its dialog again (closed, or
  // gone with an app restart), else its tab when Open as tab gave it one.
  showHandoff(cx) {
    const term = this.handoff?.terminal ?? this.reportedTerminal();
    if (!term) return;
    const pane = panes().find((p) => p.terminal === term);
    if (pane) run("pane.focus", { pane: pane.pane });
    else this.openTermDialog();
    this.debug.mark();
    cx.notify();
  }

  // The banner's Return to chat: a TUI still running is closed first, after a confirm.
  returnToChat(cx) {
    const term = this.reportedTerminal() ?? this.handoff?.terminal ?? null;
    const live = term && terminals().some((t) => t.address === term && t.state === "live");
    if (live) {
      this.confirmClose = Date.now();
      this.debug.mark();
      cx.notify();
      return;
    }
    this.closeTui(cx);
  }

  closeTui(cx) {
    const term = this.reportedTerminal() ?? this.handoff?.terminal ?? null;
    this.confirmClose = null;
    // Herdr couldn't end the TUI now, and a resume would start a second Pi on its session.
    if (term && !this.listsTerminals()) return this.flash(`Herdr doesn't list the terminals of ${this.conn.machine} now, so the chat can't close Pi's terminal UI. Try again in a moment.`, cx);
    if (term) run("terminal.kill", { terminal: term });
    if (this.handoff?.overlay) closeOverlay(this.handoff.overlay);
    this.log(`return to chat${term ? `: closed ${term}` : ""}`);
    this.handoff = null;
    this.fire("resume", {}, cx);
    const me = this.myPane();
    if (me) run("pane.focus", { pane: me.pane });
    this.refocus(cx);
    this.debug.mark();
    cx.notify();
  }

  // A proposed chat's card (cards.js): `proposal:<start|dismiss|go>:<item>`.
  proposalControl(what, cx) {
    const [, act, item] = what.split(":");
    if (act === "start") return this.fire("start_proposal", { item }, cx);
    if (act === "dismiss") return this.fire("dismiss_proposal", { item }, cx);
    const d = this.conversation.store.get(item)?.detail;
    // A chat whose tab was closed opens again, on the session that it had.
    if (d?.chat) this.goToChat(d.chat, cx, (cx) => this.newChat(cx, { cwd: d.folder, chat: d.chat }));
  }

  // The conflict banner's Go to that chat: its own pane (the layout document), else its host's terminal.
  // Its Go to that terminal: the terminal where Pi has the session open.
  goToConflict(cx) {
    const c = this.store.state.conflict;
    if (!c) return;
    const terminal = qualify(this.conn.machine, c.terminal);
    if (!c.chat) {
      if (terminal) run("agent.focus", { terminal });
      this.debug.mark();
      return cx.notify();
    }
    this.goToChat(c.chat, cx, (cx) => {
      if (terminal) run("agent.focus", { terminal });
      else this.flash("The other chat isn't open in this window", cx);
    });
  }

  // Shows the tab of another chat. `closed`: what to do if no tab has it.
  goToChat(chat, cx, closed) {
    cx.spawn(async (cx) => {
      const { docs } = await readDocs();
      if (docs.length) this.docPanes = docs.flatMap(({ machine, doc }) => modPanes(doc, MOD, machine));
      const other = this.docPanes?.find((x) => x.props?.chat === chat && panes().some((p) => p.pane === x.pane));
      if (other) {
        run("tab.select", { id: other.tab });
        run("pane.focus", { pane: other.pane });
      } else closed(cx);
      this.debug.mark();
      cx.notify();
    });
  }

  // The chat has a host of another release: the launcher releases this view, and the view of that release goes on with what
  // only this one knows. Views of other releases read this, so a key keeps its meaning.
  leaveTo(release) {
    this.log(`the host runs ${release}, this view is ${ownRelease()}`);
    owners.delete(this.uid);
    this.conn.close();
    this.launcher.changeTo(release, { draft: this.composer.value, images: this.composer.chips.filter((c) => c.path).map(({ path, size }) => ({ path, size })), pin: this.pin ?? null, updatingTo: this.updater.updatingTo });
  }

  // What the view before this one left (leaveTo), or null.
  takeOver(state) {
    if (state?.draft || state?.images?.length) this.toComposer(state.draft, state.images);
    if (state?.pin) this.pin = state.pin;
    if (state?.updatingTo) this.updater.updatingTo = state.updatingTo;
  }

  async close(cx) {
    if (this.viewer || this.termbar || this.reclose) return;
    owners.delete(this.uid);
    // The chat's pane closed alone leaves the host's hidden pane, a tab that
    // shows nothing. The host watches for that itself (host/panewatch.ts): it
    // closes its pane, and the tab with it.
    this.conn?.close();
    await watchClosed(this.place, cx);
  }

  // ---- what the E2E reads -------------------------------------------------------

  dump() {
    const s = this.store.state;
    const host = this.conn.hostTerminal();
    const me = this.myPane();
    const m = this.composer.menu;
    const { timeline } = this.conversation;
    // Built here too, not taken from the last render: a window that isn't drawn (locked screen) doesn't render.
    const rows = this.buildRows();
    const group = (r) => ({ items: r.items.map((x) => x.id), open: this.groups.get(r.id) ?? defaultOpen(r), live: r.live });
    return {
      release: ownRelease(),
      chat: this.chat, cwd: this.cwd, props: props(), renders: this.renders ?? 0,
      connection: { status: this.conn.status, error: this.conn.error, gap: this.versionGap()?.text ?? null, connects: this.conn.connects, autoStart: this.conn.autoStart, link: this.conn.link?.kind ?? null },
      seq: this.store.seq, snapshots: this.store.snapshots,
      phase: s.phase, error: s.error, model: s.model ? `${s.model.provider}/${s.model.id}` : null, thinking: s.thinking,
      sessionFile: s.sessionFile, sessionName: s.sessionName, usage: s.usage, queue: s.queue,
      dialog: s.dialog ? { id: s.dialog.id, method: s.dialog.method, title: s.dialog.title, value: this.dialog.field ? this.dialog.value() : null } : null,
      statuses: s.statuses.map((x) => ({ key: x.key, text: x.spans.map((y) => y.text).join("") })),
      widgets: s.widgets.map((w) => w.key), commands: s.commands.length, commandNames: s.commands.map((c) => c.name),
      items: this.store.items.map((it) => ({ id: it.id, kind: it.kind, ...(it.status ? { status: it.status } : {}), ...(it.streaming ? { streaming: true } : {}),
        ...(it.kind === "user" ? { text: it.text.slice(0, 200), source: it.source, from: it.from ?? null, skills: skillsOf(it).map((s) => s.name) } : {}),
        ...(it.kind === "tool" ? { name: it.name, title: it.title, images: it.images ?? [] } : {}),
        ...(it.kind === "assistant" ? { len: it.text.length, stopReason: it.stopReason ?? null } : {}),
        ...(it.kind === "notice" ? { level: it.level, text: (it.text ?? "").slice(0, 200), source: it.source ?? null } : {}) })),
      subagent: this.conversation.id ? { id: this.conversation.id, name: this.conversation.name, phase: this.conversation.store.state.phase, items: this.conversation.store.items.map((it) => ({ id: it.id, kind: it.kind, ...(it.status ? { status: it.status } : {}), text: (it.text ?? "").slice(0, 200) })) } : null,
      closingQuestion: this.closingQuestion(), hasOlder: this.store.hasOlder, held: this.store.held, page: this.store.page?.items.map((it) => it.id) ?? null, pin: timeline.pin, loadingOlder: this.loadingOlder || Boolean(this.olderWanted),
      expanded: [...this.expanded], full: [...this.full.keys()],
      minimap: this.minimap?.dump() ?? null, sticky: timeline.sticky, top: Math.round(timeline.top), viewH: timeline.viewH, scale: uiScale(), sizes: sizes(), rowsAt: timeline.rowsAt(), shown: timeline.shown,
      composer: { text: this.composer.value, pills: this.composer.tokens().map((x) => ({ ...x.range, id: x.token.id, label: x.token.label ?? null })), cursor: this.composer.cursor, message: this.composer.message(), chips: this.composer.chips.map((c) => c.path), pending: this.composer.chips.filter((c) => c.pending).length, chipImages: this.composer.chips.map((c) => homeRel(c.path, appHome())), chipSizes: this.composer.chips.map((c) => c.size), chipsDrawn: this.composer.drawn, focused: this.composer.focused, context: this.composer.context(), suggestion: this.composer.shownSuggestion(), history: this.composer.history ? this.composer.history.i : null },
      menu: m ? { kind: m.kind, query: m.query, start: m.start ?? null, sel: m.sel, top: m.top ?? 0, count: m.items.length,
        items: m.items.slice(0, 12).map((x) => (typeof x === "string" ? x : x.name)) } : null,
      picker: this.picker ? pickerDump(this.picker) : null,
      closedBy: this.closedBy ?? null, footerTier: this.footerTier, footerStatuses: this.footerStatuses, bottomH: this.bottomH ?? null, queueLabels: queueLabels(s).map((x) => x[0]), byeAt: this.byeAt ?? null,
      handoff: this.handoff, busyTui: this.busyTui, transcript: this.transcript, hostHandoff: s.handoff ?? null, conflict: s.conflict ?? null,
      confirmClose: Boolean(this.confirmClose),
      placeFrom: this.placeFrom, placeError: this.placeError ?? null, healed: this.healed ?? 0,
      hostHidden: this.hide?.hidden ?? null, hostNodePane: this.hide?.pane ?? null, hostNodeTab: this.hide?.tab ?? null, hideWrites: this.hide?.writes.length ?? 0, hideWaits: this.hide?.waits ?? 0, hidePhased: this.phased ?? 0, hideUnphased: this.unphased ?? 0,
      hideError: this.hide?.error ?? null, widths: this.widths,
      hostAgent: ((a) => (a ? { pane: a.pane, tab: a.tab, status: a.status, pinned: a.pinned } : null))(host && agents().find((x) => x.address === host.address)),
      windowActive: Boolean(appWindow()?.active), tabStatus: spaces().flatMap((sp) => sp.tabs).find((x) => x.id === me?.tab)?.status ?? null, fallback: this.fallback, redirects: this.redirects ?? 0, redirectsFromRender: this.redirectsFromRender ?? 0, seenSent: this.seenSent ?? null,
      hostTab: host?.labels?.["herdr.tab"] ?? null, tabPanes: panes().filter((p) => p.tab === me?.tab).map((p) => ({ pane: p.pane, terminal: p.terminal, mod: p.mod ?? null })),
      shortcuts: this.keysReady ? shortcuts() : null, keyErrors: keyErrors, lastShortcut: this.lastShortcut ?? null, lastNewChat: this.lastNewChat ?? null,
      reports: this.store.items.filter((it) => it.kind === "user" && it.from).map((it) => it.id),
      hover: this.hover, hoverActions: this.hover && this.hoverActions?.id === this.hover ? this.hoverActions.list : null,
      place: this.place, zoomed: me?.zoomed ?? null, zoomedPane: panes().find((p) => p.tab === me?.tab && p.zoomed)?.pane ?? null, paneTitle: me?.title ?? null, name: this.displayName(),
      tabName: spaces().flatMap((sp) => sp.tabs).find((x) => x.id === me?.tab)?.name ?? null, host: host ? { address: host.address, status: host.status } : null,
      hostPane: this.hostPane()?.pane ?? null, focusedPane: focused()?.pane ?? null,
      flash: this.flashText?.text ?? null, lastAnswer: this.lastAnswer ?? null, copied: this.copied ?? null,
      ops: this.ops.slice(-20).map((o) => ({ op: o.op, ok: o.ok, error: o.error, data: o.op === "send" || o.op === "abort" || o.op === "handoff" ? o.data : undefined })),
      log: this.logLines.slice(-30),
      // v2 view state
      width: this.width, colW: this.colW(), empty: this.isEmpty(),
      rows: space(rows).map((r) => ({ id: r.id, kind: r.kind, gap: r.gap, slot: r.slot, ...(r.kind === "group" ? group(r) : {}),
        ...(r.footer ? { footer: r.footer } : {}), ...(r.kind === "item" ? { item: r.item.kind } : {}) })),
      activity: this.activity(), lastCopy: this.lastCopy ?? null,
      codeViews: [...this.codeViews.keys()], codeBlocks: [...this.codeSel].map(([key, v]) => ({ key, linesW: Math.round(v.linesW), lineH: v.lineH, viewW: Math.round(v.viewW), sel: v.sel, focused: Boolean(v.focus?.is_focused?.()) })), lastOpen: this.lastOpen ?? null, editorTerm: this.editorTerm ?? null,
      statusesShown: this.visibleStatuses().map((x) => x.key), statusesHidden: this.prefs.hiddenStatuses, footerChips: this.footerChips, branch: this.branchShown,
      update: { ...this.updater.dump(this.conn.welcome), healing: this.healing ?? null },
      widgetsOpen: this.prefs.widgetsOpen, themeSent: Boolean(this.themeSent), themeOk: this.themeOk ?? null,
      quote: this.quote.parts.size ? this.quote.text(this.conversation.store.shown.items) : null, quoteShown: this.quote.shown,
      enlarged: this.enlarged ?? null, svgHover: this.svgHover ?? null, svgSizes: Object.fromEntries(this.svgSizes),
      copies: [...this.copies.files.values()].map(({ path, to, state, why }) => ({ path, to, state, why })),
      heightsSeen: this.timeline.heightsSeen?.dump() ?? null, thumbsSeen: this.thumbsSeen?.dump() ?? null,
      blocks: this.store.items.filter((it) => it.kind === "assistant" && it.blocks?.length).map((it) => ({ id: it.id, types: it.blocks.map((b) => b.type + (b.open ? "*" : "")) })),
      renderError: this.renderError ?? null,
      settings: { font_family: settings()?.font_family ?? null, font: settings()?.font ?? null, dark: settings()?.dark ?? null },
    };
  }

  // ---- view -------------------------------------------------------------------------

  /** What a connected chat says if its host speaks another version of the protocol, or null. */
  versionGap() {
    return this.conn.status === "connected" ? protocolGap(this.conn.welcome?.v, this.place?.machine ?? null) : null;
  }

  banner(t) {
    const c = this.conn;
    const s = this.store.state;
    // buttons: [[id, label, control]] (the first is the main one). A long text scrolls, so
    // the composer stays on screen in a chat that is at least about 490 px high.
    const row = (color, iconEl, text, buttons = []) => h_flex().w_full().px(12).py(8).gap(10).items_center().rounded(10).border_1()
      .border_color(alpha(color, 0.35)).bg(alpha(color, 0.08)).text_size(textPx(12.5)).text_color(t.foreground)
      .child(iconEl.text_color(color)).child(div().id("banner-text").flex_1().min_w(0).max_h(240).overflow_y_scroll().child(text))
      .children(buttons.map(([id, label, what], i) => h_flex().id(id).flex_none().h(boxPx(26)).px(10).items_center().rounded(6).cursor_pointer()
        .bg(i === 0 ? t.solid : t.raised).text_color(i === 0 ? t.solid_foreground : t.foreground)
        .border_1().border_color(i === 0 ? t.solid : t.input).text_size(textPx(12)).hover((x) => x.opacity(0.85))
        .on_click((_e, cx) => this.control(what, cx)).child(label)));
    const restart = (label) => [["banner-btn", label, "restart"]];
    if (c.status === "stopped" && this.byeAt) return row(t.muted, icon("info", 13), "This chat was closed: its session moved to another chat (Take over there).", restart("Reopen here"));
    if (c.status === "stopped") return row(t.blocked, icon("alert", 13), "The chat's host stopped. The session is kept.", restart("Restart"));
    if (c.status === "unreachable") return row(t.blocked, spinner(12), `${c.error} The chat connects again once the server answers.`);
    if (c.status === "failed") return row(t.ansi1, icon("alert", 13), c.error ?? "Couldn't start the host", restart("Retry"));
    if (c.status === "incompatible") {
      // An updated server needs a new host; an updated computer reloads the chat by itself.
      const button = c.gap?.hostOlder && c.hostTerminal();
      return row(t.ansi1, icon("alert", 13), c.error, button ? [["protocol-restart", "Restart", "protocol:restart"]] : []);
    }
    if (c.status === "starting") return row(t.muted, spinner(12), "Starting Pi…");
    if (c.status === "connecting" && !this.store.loaded) return row(t.muted, spinner(12), c.error ? `Connecting… (${c.error})` : "Connecting…");
    if (c.status === "reconnecting" || c.status === "connecting") return row(t.blocked, spinner(12), "Reconnecting…");
    if (s.phase === "exited" || s.phase === "error") return row(t.ansi1, icon("alert", 13), s.error ?? "Pi exited", restart("Restart Pi"));
    if (this.busyTui) {
      const what = this.busyTui.name === "tui" ? "Pi's terminal UI" : this.busyTui.name ? `Pi's /${this.busyTui.name}` : "Pi's terminal";
      return row(t.blocked, icon("terminal", 13), `${what} is still open, maybe from another computer. /${this.busyTui.retry[1]} can start once it ends.`,
        [["busy-open", "Open it", "busy:open"], ["busy-restart", "End it and start again", "busy:restart"], ["busy-cancel", "Cancel", "busy:cancel"]]);
    }
    if (s.phase === "handoff") {
      if (this.confirmClose) return row(t.blocked, icon("terminal", 13), "Close Pi's terminal UI? What it's doing there stops.",
        [["handoff-close", "Close it", "handoff:close"], ["handoff-cancel", "Cancel", "handoff:cancel"]]);
      return row(t.muted, icon("terminal", 13), "Pi is open in its terminal UI. Quit it there, or come back here.",
        [["handoff-show", "Show it", "handoff:show"], ["handoff-return", "Return to chat", "handoff:return"]]);
    }
    if (s.phase === "conflict") {
      const k = s.conflict ?? {};
      const where = k.chat ? "another chat" : `another Pi${k.pid ? ` (${k.terminal ? `terminal ${qualify(c.machine, k.terminal)}, ` : ""}pid ${k.pid})` : ""}`;
      if (!k.chat) return row(t.blocked, icon("alert", 13), `This session is open in ${where}. Quit it there, then check again.`,
        [...(k.terminal ? [["conflict-go", "Go to that terminal", "conflict:go"]] : []), ["conflict-again", "Check again", "restart"]]);
      return row(t.blocked, icon("alert", 13), `This session is open in ${where}. Two writers would corrupt it.`,
        [["conflict-go", "Go to that chat", "conflict:go"], ["conflict-take", "Take over", "conflict:take"]]);
    }
    const u = this.updater.bar(c.welcome);
    if (u) return row(u.failed ? t.ansi1 : t.muted, icon(u.failed ? "alert" : "rotate", 13), u.text, u.button ? [u.button] : []);
    const gap = this.versionGap();
    if (gap) return row(t.muted, icon("info", 13), gap.text);
    return null;
  }

  // A new chat: nothing said yet (startup notices don't count).
  isEmpty() {
    return !this.conversation.id && this.store.loaded && !this.store.hasOlder && !this.store.items.some((it) => it.kind !== "notice") && !this.store.working();
  }

  // What the activity line says while Pi works or waits. A step at work has its group's row instead (rows.js).
  activity() {
    const { items, state: s } = this.conversation.store;
    if (s.dialog) return { text: "Waiting for you", waiting: true };
    if (s.phase === "compacting") return { text: "Compacting…" };
    if (s.phase !== "working") return null;
    const writing = items.filter((it) => it.kind === "user" || (it.kind === "assistant" && it.streaming)).at(-1);
    return { text: writing?.kind === "assistant" && writing.text ? "Writing" : "Working" };
  }

  // The one column everything shares: at most sizes.js columnWidth, centered, 24 px padding (12 below 600 px).
  column(el) {
    return div().w_full().flex().justify_center().child(el.w_full().max_w(sizes().columnWidth).px(this.pad()));
  }

  // The widths the chat was laid out at, newest last (the E2E counts a split's reflows).
  sized(w) {
    this.widths.push(Math.round(w));
    if (this.widths.length > 16) this.widths.shift();
    this.debug.mark();
  }

  // Layout px: the width as reported, at the zoom now (a zoom change needn't re-report it).
  get width() {
    return this.widthPt / uiScale();
  }

  pad() {
    return this.width && this.width < 600 ? 12 : 24;
  }

  colW() {
    return Math.min(sizes().columnWidth, this.width || sizes().columnWidth) - 2 * this.pad();
  }

  ctx(t) {
    return {
      t, mono: monoFont(), expanded: this.expanded, full: this.full, cwd: this.folder, colW: this.colW(), now: Date.now(),
      hover: this.hover, activity: this.activity(),
      codeView: (key) => this.codeViews.get(key)?.entity ?? null, outputView: (id) => this.outputViews.get(id)?.entity ?? null,
      toggle: (id, cx) => this.toggle(id, cx), more: (id, cx) => this.more(id, cx), control: (name, cx) => this.control(name, cx),
      copy: (id, text, cx) => this.copy(id, text, cx), copied: (id) => this.copiedAt.has(id),
      enlarge: (p, size, cx) => this.enlarge(p, size, cx), svgSize: (p) => this.svgSize(p), copies: this.copies, quote: this.quote, traceThumb: (p, w, h) => this.thumbsSeen?.add(p, w, h),
      traceActions: (id, list) => { this.hoverActions = { id, list }; },
      openFile: (p, line, cx) => this.openFile(p, line, cx), openLink: (url, cx) => this.openLink(url, cx), editResend: (it, cx) => this.editResend(it, cx),
      setHover: (id, on, cx) => this.setHover(id, on, cx), svgHover: this.svgHover ?? null,
      setSvgHover: (key, on, cx) => this.setSvgHover(key, on, cx), groupOpen: (id) => this.groups.get(id),
      groupAnim: (id) => this.groupAnims.get(id) ?? null, groupMeasured: (id, h, cx) => this.groupMeasured(id, h, cx),
      modelName: (m) => this.modelName(m), showCost: this.costShown(),
      color: (fg) => (fg?.startsWith("#") ? fg : theme()[fg] ?? null),
    };
  }

  modelName(m) {
    const s = this.store.state.model;
    if (s && (`${s.provider}/${s.id}` === m || s.id === m)) return s.name || s.id;
    return String(m).split("/").pop();
  }

  render(cx) {
    if (this.viewer) return this.viewer.render(cx);
    if (this.termbar) return this.termbar.render(cx);
    if (this.reclose) return this.reclose.render();
    // The host's hidden pane took the focus (agent.focus, the agents list, cmd-]): a
    // focus change re-renders, so give it back now, not on the next tick.
    const fp = focused()?.pane;
    this.focusOnShow(cx);
    if (fp && fp === this.hide?.pane && !this.handoff) cx.spawn(async (cx) => { await cx.sleep(1); if (this.redirectFocus(cx)) { this.redirectsFromRender = (this.redirectsFromRender ?? 0) + 1; this.debug.mark(); cx.notify(); } });
    let el;
    this.stopped.began("chat");
    try {
      el = this.renderChat(cx);
    } catch (e) {
      this.stopped.ended("chat");
      // A render that throws keeps the last frame: say why in the dump (and on screen).
      this.renderError = `${message(e)} ${String(e?.stack ?? "").split("\n").slice(0, 4).join(" | ")}`;
      this.debug.mark();
      return div().p(16).text_color(/** @type {Record<string, import("gpui-kit").Color>} */ (theme()).ansi1).child(`render failed: ${this.renderError}`);
    }
    this.stopped.ended("chat");
    this.renderError = null;
    return el;
  }

  renderChat(cx) {
    this.renders = (this.renders ?? 0) + 1;
    const t = /** @type {Record<string, import("gpui-kit").Color>} */ (theme());
    const s = this.store.state;
    const rows = (this.rows = space(this.buildRows()));
    const c = this.ctx(t);
    const empty = this.isEmpty();
    const sub = this.conversation.id ? this.conversation : null;
    const banner = this.banner(t);
    const above = s.widgets.filter((w) => w.placement !== "belowEditor");
    const below = s.widgets.filter((w) => w.placement === "belowEditor");
    // The open menu or picker: an overlay above the composer (a Popup anchored to it,
    // painted over the timeline), never in the flow.
    const menu = this.picker ? this.picker.view(t, (a, cx) => this.action(a, cx), { onOutside: (cx) => this.outside(cx) })
      : menuView(this.composer.menu, t, { onPick: (i, cx) => this.pickMenu(i, cx), onWheel: (dy, cx) => this.wheel(dy, cx),
        onOutside: (cx) => this.outside(cx), keys: (name) => this.slashKey(name) });
    const working = this.store.working();
    const closing = this.closingQuestion();
    // A suggestion for the next prompt waits while a run works: the host drops it when the next run starts.
    // The answers to a closing question take its place.
    this.composer.suggestion = working || closing ? null : s.suggestion ?? null;
    const footer = footerControls(this, t, { width: this.colW() - 54 });
    const keyName = (a, plain) => (chordOf(a) === "enter" ? plain : keyHint(a));
    const sendKey = keyName("steer", "Enter");
    const followKey = keyName("followUp", null);
    const hintText = this.flashText?.text ?? (s.dialog ? "Answer above · Esc cancels" : sub ? "Esc goes back to the chat" : working
      ? [sendKey && `${sendKey} steers`, followKey && `${followKey} after this run`, "Esc stops"].filter(Boolean).join(" · ")
      : this.composer.focused && !this.composer.value ? [this.composer.shownSuggestion() && "Tab takes the suggestion", sendKey && `${sendKey} sends`, "Shift+Enter new line", "/ commands", "@ files"].filter(Boolean).join(" · ") : null);
    // A subagent's conversation has no composer. A picker still opens at its place.
    const composer = Popup.new("composer-anchor", sub ? div().w_full() : this.composer.view(t, { ...c, working, footer, action: (a, cx) => this.action(a, cx) }))
      .anchor("bottom_left").w_full()
      .when(Boolean(menu), (e) => e.content(div().w(this.colW()).pb(8).child(menu)));
    // Its height is in the dump: an open menu must not change it (an overlay, not the flow).
    const bottom = v_flex().id("chat-bottom").w_full().gap(8)
      .on_size_change((sz, cx) => { if (sz.height !== this.bottomH) { this.bottomH = sz.height; this.debug.mark(); } })
      .when(Boolean(s.dialog), (e) => e.child(this.dialog.view(s.dialog, s.dialogsPending, t, (k, v, cx) => this.answer(k, v, cx), c)))
      .children(sub ? [] : [widgetTray(this, above, t), queueChips(this, s, t), closingQuestionView(this, closing, t)].filter(Boolean))
      .child(composer)
      .children(sub ? [] : [widgetTray(this, below, t)].filter(Boolean))
      // The hint line, and the branch at its right end.
      .child(h_flex().h(boxPx(16)).px(6).gap(10).items_center()
        .child(div().flex_1().min_w(0).text_size(textPx(11)).truncate().text_color(this.flashText ? t.blocked : t.dim).child(hintText ?? ""))
        .children(sub ? [] : [branchChip(this, t, { width: this.colW() })].filter(Boolean)));
    let root = v_flex().id("herdr-chat").key_context("PiChat").size_full().min_h(0).bg(t.background).text_color(t.foreground).text_size(textPx(13))
      .on_size_change((sz, cx) => { if (Math.abs(sz.width - this.widthPt) > 0.5) { this.widthPt = sz.width; this.sized(this.width); cx.notify(); } })
      .when(!sub, (e) => e.on_drop((e, cx) => this.drop(e.paths ?? [], cx)))
      .children(banner ? [div().flex_none().pt(10).child(this.column(div().child(banner)))] : [])
      .children(sub ? [div().flex_none().border_b_1().border_color(t.border).child(this.column(subagentHeader(this, sub.name, t)))] : []);
    for (const a of Object.keys(SHORTCUTS)) root = root.on_action(actionName(a), (_e, cx) => this.shortcut(a, cx));

    if (empty) {
      this.quote.clear();
      // Startup notices (an extension's warning) don't end the empty state: they show under it.
      const notes = rows.filter((r) => r.kind === "item" && r.item.kind === "notice").slice(-3);
      // min_h(0) down to `bottom`, the rest flex_none: a dialog taller than the chat scrolls its list
      // here too (dialogs.js), and the composer stays on screen.
      return this.hud(root.child(v_flex().flex_1().min_h(0).justify_center().pb(40)
        .child(this.column(v_flex().min_h(0).gap(18).child(div().flex_none().child(emptyState(this, t))).child(bottom.min_h(0))
          .when(notes.length > 0, (e) => e.child(v_flex().flex_none().gap(2).children(notes.map((r) => row(r, c)))))).min_h(0))));
    }
    const { store, timeline } = this.conversation;
    const rowsView = timeline.view(rows, (r) => this.column(row(r, c)), {
      onNearTop: () => this.wantOlder(),
      onNearBottom: () => { this.newerWanted = true; }, more: Boolean(store.page),
      onScroll: () => { this.moved(); this.quote.clear(); },
      sizes: sizes(),
    });
    this.quote.keep((id) => timeline.rowAt(id), timeline.viewH);
    return this.hud(root
      // min_h: a dialog card taller than the chat gives way first (its list scrolls), and the chat keeps
      // a few lines to read (#52).
      .child(div().relative().flex_1().min_h(TIMELINE_MIN).flex().flex_col()
        .key_context("PiChatConversation").track_focus(this.reading)
        .on_mouse_down("left", (e) => { this.pressedAt = e.position; this.takeKeyboard(); })
        .on_window_mouse_up("left", (e, cx) => this.pressReleased(e, cx))
        .on_action("pichat_conversation_copy", (_e, cx) => this.copySelected(cx))
        .on_key_down((e, cx) => this.conversationKey(e, cx))
        .on_action("pichat_conversation_escape", (_e, cx) => {
          if (sub && !this.store.state.dialog && !this.picker) this.control("back", cx);
          else if (this.store.working() || this.store.state.dialog) this.action("pichat_escape", cx);
          else this.focusInput();
        })
        .child(rowsView)
        // Scrolled up: a band of background at the bottom edge, so ↓ Latest sits on it, never on text.
        .when(!timeline.sticky, (e) => e.child(div().absolute().bottom(0).left(0).right(0).h(boxPx(16)).bg(alpha(t.background, 0.92))))
        .child(this.minimapView(cx)))
      // ↓ Latest sits on the timeline's bottom edge, over the gap above the composer, not the text.
      // pt: room between the last output and the composer (feedback row 5)
      // It shrinks to the chat's height when a dialog card is taller than that (many or long
      // options): the card's list scrolls (dialogs.js), and the composer stays on screen.
      .child(div().relative().flex_shrink_1().min_h(0).flex().flex_col().pt(20).pb(6).child(this.column(bottom).min_h(0))
        .when(!timeline.sticky, (e) => e.child(div().absolute().top(-14).left(0).right(0).flex().justify_center()
          .child(h_flex().id("latest").h(boxPx(26)).px(11).gap(6).items_center()
            .rounded(13).bg(t.popover).border_1().border_color(t.input).text_size(textPx(12)).text_color(t.foreground).cursor_pointer().shadow_md()
            .hover((x) => x.bg(t.hover)).on_click((_e, cx) => this.control("latest", cx))
            .child(icon("arrow-down", 12)).child("Latest"))))));
  }

  // The FPS HUD (debug/fps): on top of the chat, last child of the root.
  hud(el) {
    return this.debug?.fps ? el.relative().child(fps_monitor()) : el;
  }

  // From render: only notice; tick() fetches.
  wantOlder() {
    const { shown } = this.conversation.store;
    if (shown.hasOlder && !this.loadingOlder && shown.items.length) this.olderWanted = true;
  }

  fetchOlder(cx) {
    this.olderWanted = false;
    const { store, timeline } = this.conversation;
    this.fetchPage("loadingOlder", { before: store.shown.items[0]?.id }, cx, (d) => {
      timeline.prepended();
      store.prepend(d?.items ?? [], d?.hasOlder);
    });
  }

  fetchNewer(cx) {
    this.newerWanted = false;
    const { store } = this.conversation;
    if (!store.page) return;
    this.fetchPage("loadingNewer", { after: store.page.items.at(-1)?.id }, cx, (d) => store.append(d?.items ?? []));
  }

  // More items next to the shown ones, unless others are shown by the time they come.
  fetchPage(flag, next, cx, add) {
    this[flag] = true;
    const { store } = this.conversation;
    const { shown, snapshots } = store;
    cx.spawn(async (cx) => {
      try {
        const d = await this.req("history", { ...this.subagentArg, ...next, limit: 100 }, cx);
        if (store !== this.conversation.store || shown !== store.shown || snapshots !== store.snapshots) return;
        add(d);
        this.syncCode(cx);
      } catch (e) {
        this.flash(`history: ${message(e)}`, cx);
      } finally {
        this[flag] = false;
        this.debug.mark();
        cx.notify();
      }
    });
  }
}

// The open picker in the debug dump: its first 12 rows.
function pickerDump(pk) {
  const items = pk.items();
  const top = items.slice(0, 12);
  return {
    kind: pk.kind, sel: pk.sel, top: pk.top ?? 0, count: items.length, hint: pk.hint,
    items: top.map((x) => x.value), labels: top.map((x) => x.label), metas: top.map((x) => x.meta ?? null),
    matches: top.map((x) => x.match ?? null),
    scope: pk.scopes?.index ?? null, scopeLabels: pk.scopes?.labels ?? null, loading: pk.loading, stale: pk.stale, progress: pk.progress,
  };
}

// A message on one line, for a picker row.
function oneLine(text) {
  const t = (text ?? "").replace(/\s+/g, " ").trim();
  return t.length > 140 ? t.slice(0, 139).trimEnd() + "…" : t;
}

// An argv with its program replaced (settings `pi.tui`), keeping an
// `env K=V…` prefix (Pi's hand-off: `env HERDR_CHAT_HANDOFF=… pi --session <f>`).
function withProgram(argv, prog) {
  let i = 0;
  if (/(^|\/)env$/.test(argv[0] ?? "")) {
    i = 1;
    while (i < argv.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(argv[i])) i++;
  }
  return [...argv.slice(0, i), ...prog, ...argv.slice(i + 1)];
}

// Per-key choices that outlive the chat: statuses hidden from the footer,
// widgets left open (localStorage, per mod copy).
function loadPrefs() {
  try {
    const p = JSON.parse(localStorage.getItem("herdr-chat.prefs") ?? "{}");
    return { hiddenStatuses: Array.isArray(p.hiddenStatuses) ? p.hiddenStatuses : [], widgetsOpen: p.widgetsOpen ?? {} };
  } catch {
    return { hiddenStatuses: [], widgetsOpen: {} };
  }
}

function savePrefs(p) {
  try {
    localStorage.setItem("herdr-chat.prefs", JSON.stringify(p));
  } catch {}
}
