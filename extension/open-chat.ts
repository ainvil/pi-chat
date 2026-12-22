// The host loads this extension only for the Pi it starts in RPC mode.
import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "@earendil-works/pi-ai";
import { ChatClient } from "../host/client.ts";

export default function openChat(pi: ExtensionAPI) {
  const { PI_CHAT_ID: parent, PI_CHAT_STATE_DIR: stateDir } = process.env;
  if (!parent || !stateDir) return;
  pi.registerTool({
    name: "open_chat",
    label: "Open chat",
    description: "Open a new pi-chat tab in this space and send its first message. Use /skill:name for a Pi skill.",
    parameters: Type.Object({
      folder: Type.String({ description: "Absolute folder path on this machine" }),
      message: Type.String({ description: "First message for the new chat" }),
    }),
    async execute(_id, { folder, message }, signal) {
      if (!message.trim()) throw new Error("The new chat needs a first message.");
      if (!isAbsolute(folder) || !(await stat(folder)).isDirectory()) throw new Error(`Expected an absolute folder path: ${folder}`);
      const send = { text: message, from: parent };
      ChatClient.requestLine("send", send); // Check the size before opening a tab.
      const source = await ChatClient.fromRegistry(stateDir, parent);
      let chat: string;
      try {
        signal?.throwIfAborted();
        ({ chat } = await source.req("open_chat", { cwd: folder }));
      } finally {
        source.close();
      }
      // Keep the message out of the tab's saved props: reopening a tab must never send it again.
      const target = await ChatClient.waitForHost(stateDir, chat, 30_000);
      try {
        await target.waitFor((c) => c.state.phase !== "starting", 30_000, `Pi in ${chat} to start`);
        if (target.state.phase !== "idle") throw new Error(`Chat ${chat} isn't ready: ${target.state.error ?? target.state.phase}`);
        // Pi can be idle before the host knows which leading commands to expand together.
        const skill = /^\/(skill:\S+)/.exec(message)?.[1];
        if (skill) await target.waitFor((c) => c.state.commands.some((cmd: { name: string }) => cmd.name === skill), 15_000, `/${skill} in ${chat}`);
        signal?.throwIfAborted();
        const { disposition } = await target.req("send", send, 120_000);
        if (disposition === "pending") {
          return { content: [{ type: "text", text: `Chat ${chat} opened, but Pi hasn't confirmed the message. Check the tab before retrying.` }], details: { chat, disposition } };
        }
      } finally {
        target.close();
      }
      return { content: [{ type: "text", text: `Sent the first message to chat ${chat}.` }], details: { chat } };
    },
  });
}
