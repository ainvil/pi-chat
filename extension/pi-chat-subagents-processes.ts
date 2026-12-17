// Lists the running subagents, workflows and background processes in a chat, one line for each.
//
// They belong to the extensions @tintinweb/pi-subagents and @aliou/pi-processes, which have panels for them in Pi's TUI.
// Pi drops such panels in RPC mode, so a chat doesn't get them.
// But both extensions answer requests for their lists on Pi's event bus.
// After each event that may have changed a list, this extension asks for that list again.
// It sends the chat what is running, as plain text, which Pi passes on in RPC mode.
// If one of the two extensions isn't installed, nobody answers the requests for its lists, and the chat shows nothing for it.
//
// The chat lists only what its session started itself, and not what its subagents or workflows start.
//
// A chat's host sets HERDR_CHAT_HOST=1 for its own Pi.
// Without that variable, as in the TUI, this extension does nothing, because the TUI has the panels.
//
// It belongs in ~/.pi/agent/extensions/.

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

// What this extension reads of the two extensions' own types.
type Subagent = { type: string; description?: string; status: string; parentAgentId?: string; workflowId?: string };
type Workflow = { name: string; description: string; status: string };
type Process = { name: string; pid: number; status: string };

// What the chat says for each status of a process.
// A process with any other status has ended, so the chat doesn't list it.
const STATUS: Record<string, string> = {
  running: "running",
  terminating: "stopping",
  terminate_timeout: "did not stop in time",
};

/** Whether a process or one of its children still runs. A process and its children form a process group, whose ID is the PID of the process. */
function stillRuns(pid: number): boolean {
  try {
    return process.kill(-pid, 0); // with the signal 0, this only checks whether there is such a group
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM"; // the group belongs to another user
  }
}

export default function piChatSubagentsProcesses(pi: ExtensionAPI) {
  if (process.env.HERDR_CHAT_HOST !== "1") return;

  let ui: ExtensionContext["ui"] | null = null; // the chat, while a session is open
  // There are three widgets, because the chat shows only the first line of a widget until somebody opens it.
  const show = (key: "subagents" | "workflows" | "processes", lines: string[]) => ui?.setWidget(key, lines.length ? lines : undefined);

  const askForSubagents = () => pi.events.emit("subagents:rpc:list", { requestId: "pi-chat" });
  pi.events.on("subagents:rpc:list:reply:pi-chat", (reply) => {
    const { agents } = (reply as { data: { agents: Subagent[] } }).data;
    // A subagent with a parentAgentId or a workflowId reports to the subagent or workflow that started it, and not to the chat's session.
    const running = agents.filter((a) => a.status === "running" && !a.parentAgentId && !a.workflowId);
    show("subagents", running.map((a) => (a.description ? `${a.type} · ${a.description}` : a.type)));
  });
  const askForWorkflows = () => pi.events.emit("subagents:rpc:workflow_list", { requestId: "pi-chat" });
  pi.events.on("subagents:rpc:workflow_list:reply:pi-chat", (reply) => {
    const { workflows } = (reply as { data: { workflows: Workflow[] } }).data;
    // A workflow can also be "paused", but a user can pause it only in the TUI.
    show("workflows", workflows.filter((w) => w.status === "running").map((w) => `${w.name} · ${w.description}`));
  });
  // If a process did not stop in time and ends later, pi-processes doesn't notice (aliou/pi-processes#184).
  // So this extension checks for itself whether each process still runs.
  // Once somebody has told a process to stop, the extension repeats this check every five seconds until that process has ended.
  let nextCheck: NodeJS.Timeout | undefined;
  const showProcesses = (all: Process[]) => {
    const running = all.filter((p) => STATUS[p.status] && stillRuns(p.pid));
    show("processes", running.map((p) => `${p.name} · ${STATUS[p.status]}`));
    clearTimeout(nextCheck);
    if (ui && running.some((p) => p.status !== "running")) nextCheck = setTimeout(showProcesses, 5000, all);
  };
  const askForProcesses = () => pi.events.emit("processes:request:list", { reply: showProcesses });

  for (const change of ["started", "completed", "failed"]) pi.events.on(`subagents:${change}`, askForSubagents);
  // If a subagent is resumed in the foreground, pi-subagents doesn't send these three events.
  // So this extension also asks for the list after each message of a subagent, and after each tool call.
  // The tool call that resumed a subagent ends when the subagent ends.
  pi.events.on("subagents:usage", askForSubagents);
  pi.on("tool_execution_end", askForSubagents);
  for (const change of ["started", "settled"]) pi.events.on(`subagents:workflow_${change}`, askForWorkflows);
  pi.events.on("processes:changed", askForProcesses);

  pi.on("session_start", (_event, ctx) => {
    ui = ctx.ui;
    askForSubagents();
    askForWorkflows();
    askForProcesses();
  });
  pi.on("session_shutdown", () => {
    // After /new, the same chat shows another session, and Pi starts a new instance of this extension for it.
    // So this instance takes its lists away, and shows nothing from here on.
    show("subagents", []);
    show("workflows", []);
    show("processes", []);
    ui = null;
  });
}
