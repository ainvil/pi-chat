// herdr-chat-lock: keeps Pi in a terminal and a Herdr chat (herdr-chat-host) from writing the same session.
// Pi has no session-file lock, and two Pi processes appending to one session JSONL corrupt it.
//
// A chat's host holds the lock `<sessionFile>.herdr-chat.lock` while its Pi child runs (host/registry.ts).
// This extension, installed into the person's normal Pi, takes the same lock when this Pi opens a session or starts a
// run in it, so a chat refuses to open that session. If another process holds the lock already, the extension acts:
//   - on `/resume` into that session: cancels the switch, says why;
//   - when the session opens (`pi --session <file>`, `-c`): asks whether to quit, and warns if the person stays;
//   - when a run starts there: warns again.
// Without a UI (`pi -p`), it only reports an error when the session opens.
// A lock whose pid is dead is stale and ignored.
// The host's own Pi child runs with HERDR_CHAT_HOST=1, where this extension does nothing.
//
// Install it with `pi install <path to this file>`. Pi then loads it from here, because it uses the host's code.
// A copy in ~/.pi/agent/extensions/ wouldn't find that code, and Pi would refuse to start.

import { existsSync, renameSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { lockHolder, releaseLock, takeLock } from "../host/registry.ts";
import type { LockInfo } from "../host/registry.ts";

function where(lock: LockInfo): string {
  if (!lock.chat) return `another Pi (${lock.terminal ? `terminal ${lock.terminal}, ` : ""}pid ${lock.pid})`;
  return lock.terminal ? `a Herdr chat (terminal ${lock.terminal})` : "a Herdr chat";
}

// A TUI opened by a chat's hand-off (`/tui`, `/fork`…) runs with HERDR_CHAT_HANDOFF
// set to a file. Every session it opens (the hand-off's, then a fork or a
// /resume) is written there, so the chat continues on the session the TUI
// ended on.
// Only the TUI writes there. A subagent runs in the same Pi with a session of its
// own, and a `pi -p` started from the TUI inherits the variable. Both run in
// print mode, and the chat must not continue on their sessions.
function reportHandoffSession(ctx: ExtensionContext, file: string | undefined) {
  const out = process.env.HERDR_CHAT_HANDOFF;
  if (!out || !file || ctx.mode !== "tui") return;
  try {
    mkdirSync(dirname(out), { recursive: true });
    const tmp = `${out}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ sessionFile: file, pid: process.pid, at: Date.now() }));
    renameSync(tmp, out);
  } catch {
    // best effort: the chat then resumes the session it handed off
  }
}

const warnOfTwoWriters = (ctx: ExtensionContext, lock: LockInfo) =>
  ctx.ui.notify(`Session also open in ${where(lock)}: don't send messages from both.`, "warning");

export default function herdrChatLock(pi: ExtensionAPI) {
  if (process.env.HERDR_CHAT_HOST === "1") return;

  pi.on("session_before_switch", async (event, ctx) => {
    if (event.reason !== "resume" || !event.targetSessionFile) return;
    const lock = lockHolder(event.targetSessionFile, null);
    if (!lock) return;
    if (ctx.hasUI) {
      const wayOut = lock.chat ? `Close the chat (or use its "TUI" button) before resuming it here.` : "Quit it there before resuming it here.";
      ctx.ui.notify(`That session is open in ${where(lock)}. ${wayOut}`, "warning");
    }
    return { cancel: true };
  });

  pi.on("session_start", (_event, ctx: ExtensionContext) => {
    const file = ctx.sessionManager.getSessionFile();
    reportHandoffSession(ctx, file);
    if (!file) return; // --no-session
    // Pi may create the folder of a new session only with the first message. The lock then waits for that too
    // (agent_start), so that a Pi that is opened and closed leaves no empty folder.
    const lock = existsSync(dirname(file)) ? takeLock(file, null) : null;
    if (!lock) return;
    if (!ctx.hasUI) throw new Error(`This session is open in ${where(lock)}. Two Pi processes writing one session file corrupt it.`);
    // Not awaited: Pi awaits session_start handlers before it reads input, so a
    // dialog awaited here could never be answered in RPC mode (verified on Pi
    // 1.5.0) and would delay startup in the TUI.
    void (async () => {
      const quit = await ctx.ui.confirm(
        "This session is already open",
        `It is open in ${where(lock)}. Two Pi processes writing one session file corrupt it. Quit this Pi?`,
      );
      if (quit) {
        ctx.shutdown();
        return;
      }
      warnOfTwoWriters(ctx, lock);
    })();
  });

  // The lock of a new session, or of one that another process had open when it opened here and has closed since.
  pi.on("agent_start", (_event, ctx) => {
    const file = ctx.sessionManager.getSessionFile();
    const lock = file ? takeLock(file, null) : null;
    if (lock && ctx.hasUI) warnOfTwoWriters(ctx, lock);
  });

  pi.on("session_shutdown", (event, ctx) => {
    const file = ctx.sessionManager.getSessionFile();
    // After a /reload, Pi goes on with the same session: no chat may open it in between.
    if (file && event.reason !== "reload") releaseLock(file);
  });
}
