// A pi extension for tests/host/real-pi.test.ts.
// It does what an extension can do in a chat: it opens dialogs, sets a status and a widget, fails, sends messages
// and holds up a compaction.
import type { ExtensionAPI, ExtensionUIContext } from "@earendil-works/pi-coding-agent";

export default function extension(pi: ExtensionAPI) {
  pi.registerCommand("ask", {
    description: "Opens each kind of dialog, then shows the answers",
    handler: async (_args, { ui }) => {
      const branch = await ui.select("Which branch?", ["main", "next"], { timeout: 50_000 });
      const deploy = await ui.confirm("Deploy?", "This restarts the server.");
      const version = await ui.input("Which version?", "1.2.3");
      const notes = await ui.editor("Release notes", "- fixed a bug");
      ui.notify(JSON.stringify({ branch, deploy, version, notes }), "warning");
    },
  });
  pi.registerCommand("decorate", {
    description: "Sets a status, a widget, the title, the session's name, the thinking level and the composer's text",
    handler: async (_args, { ui }) => {
      ui.setStatus("ci", "CI is green");
      ui.setWidget("todo", ["2 open", "1 done"], { placement: "belowEditor" });
      ui.setTitle("Release 1.2.3");
      pi.setSessionName("Release day");
      pi.setThinkingLevel("high");
      ui.setEditorText("/deploy now");
    },
  });
  pi.registerCommand("undecorate", {
    description: "Removes the status and the widget",
    handler: async (_args, { ui }) => {
      ui.setStatus("ci", undefined);
      ui.setWidget("todo", undefined);
    },
  });
  pi.registerCommand("crash", {
    description: "Throws an error",
    handler: async () => {
      throw new Error("no such server");
    },
  });
  // These two send their message only after a yes.
  // The command is over by then, so the run that the message starts is the extension's own.
  // If a command starts a run at once, the chat often doesn't say who started it (ainvil/pi-chat#52).
  const onYes = (ui: ExtensionUIContext, send: () => void) => void ui.confirm("Send the message?", "").then((yes) => yes && send());
  pi.registerCommand("remind", {
    description: "Starts a run with a message of the extension's own type",
    handler: async (_args, { ui }) => onYes(ui, () => pi.sendMessage({ customType: "reminder", content: "The build is red.", display: true }, { triggerTurn: true })),
  });
  pi.registerCommand("say", {
    description: "Sends a user message, which waits for the end of a run",
    handler: async (args, { ui }) => onYes(ui, () => pi.sendUserMessage(args, { deliverAs: "followUp" })),
  });
  pi.on("session_before_compact", async ({ customInstructions }, { ui }) => ({ cancel: !(await ui.confirm("Compact now?", customInstructions ?? "")) }));
}
