// Lists the running subagents and background processes in a chat, one line for each.
//
// The extensions @tintinweb/pi-subagents and @aliou/pi-processes draw these lists as panels in Pi's TUI.
// Pi drops such panels in RPC mode, so a chat doesn't get them.
// Both extensions also tell other extensions what is running, on Pi's event bus.
// This extension sends that to the chat as plain text, which RPC mode passes on.
// If one of the two isn't installed, its list stays empty.
//
// It does this only in a chat host's own Pi (HERDR_CHAT_HOST=1).
// In the TUI, the panels are there.
//
// It belongs in ~/.pi/agent/extensions/.

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

// What this extension reads of the two extensions' own types.
type Subagent = { id: string; type: string; description: string; parentAgentId?: string; workflowId?: string };
type Process = { name: string; status: string };

export default function piChatRunning(pi: ExtensionAPI) {
  if (process.env.HERDR_CHAT_HOST !== "1") return;

  let ui: ExtensionContext["ui"] | null = null; // the chat, while a session is open
  const subagents = new Map<string, string>(); // the line of each running subagent, by its id

  // Two widgets, because the chat shows only the first line of each one until somebody opens it.
  const show = (key: "subagents" | "processes", lines: string[]) => ui?.setWidget(key, lines.length ? lines : undefined);
  const showSubagents = () => show("subagents", [...subagents.values()]);
  const showProcesses = () => {
    let list: Process[] = [];
    // The reply comes before emit() returns, or never if pi-processes isn't installed.
    pi.events.emit("processes:request:list", { reply: (all: Process[]) => (list = all) });
    // The list also has the processes that have ended.
    // One that is being stopped still runs.
    const running = list.filter((p) => p.status !== "exited" && p.status !== "killed");
    show("processes", running.map((p) => `${p.name} · ${p.status}`));
  };

  pi.events.on("subagents:started", (event) => {
    const a = event as Subagent;
    if (a.parentAgentId || a.workflowId) return; // started by another subagent or by a workflow
    subagents.set(a.id, `${a.type} · ${a.description}`);
    showSubagents();
  });
  const ended = (event: unknown) => {
    if (subagents.delete((event as Subagent).id)) showSubagents();
  };
  pi.events.on("subagents:completed", ended);
  pi.events.on("subagents:failed", ended); // also one that was stopped
  pi.events.on("processes:changed", showProcesses);

  pi.on("session_start", (_event, ctx) => {
    ui = ctx.ui;
    // Even if nothing runs yet: the chat still shows the lists of a Pi that crashed or was restarted.
    showSubagents();
    showProcesses();
  });
  pi.on("session_shutdown", () => {
    show("subagents", []);
    show("processes", []);
    // The two extensions may still send events after this, but not for everything that they stop now.
    // A list shown from here on would stay in the chat.
    ui = null;
  });
}
