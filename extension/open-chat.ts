// The host loads this extension only for the Pi it starts in RPC mode.
// The host opens the tabs and sends their first messages (host/server.ts, host/firstmessage.ts).
import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "@earendil-works/pi-ai";
import { ChatClient } from "../host/client.ts";
import type { Proposal } from "../host/proposals.ts";

/** Longer than the host's own waits together, so that its error reaches the agent. */
const OPEN_MS = 240_000;

async function check(folder: string, message: string): Promise<void> {
  if (!message.trim()) throw new Error("The new chat needs a first message.");
  if (!isAbsolute(folder) || !(await stat(folder)).isDirectory()) throw new Error(`Expected an absolute folder path: ${folder}`);
}

export default function openChat(pi: ExtensionAPI) {
  const { PI_CHAT_ID: parent, PI_CHAT_STATE_DIR: stateDir } = process.env;
  if (!parent || !stateDir) return;
  pi.registerTool({
    name: "open_chat",
    label: "Open chat",
    description: "Open a new pi-chat tab in this space and send its first message, at once. Use it only if the user asked for a new chat; to suggest one yourself, use propose_chat. Use /skill:name for a Pi skill.",
    parameters: Type.Object({
      folder: Type.String({ description: "Absolute folder path on this machine" }),
      message: Type.String({ description: "First message for the new chat" }),
    }),
    async execute(_id, { folder, message }, signal) {
      const source = await ChatClient.fromRegistry(stateDir, parent);
      // The host stops before it sends the message if this connection closes.
      const stopped = new Promise<never>((_, reject) => {
        const stop = () => reject(signal!.reason);
        if (signal?.aborted) stop();
        else signal?.addEventListener("abort", stop, { once: true });
      });
      try {
        const { chat, disposition } = await Promise.race([stopped, source.req("open_chat", { cwd: folder, text: message }, OPEN_MS)]);
        const text = disposition === "pending"
          ? `Chat ${chat} opened, but Pi hasn't confirmed the message. Check the tab before retrying.`
          : `Sent the first message to chat ${chat}.`;
        return { content: [{ type: "text", text }], details: { chat, disposition } };
      } finally {
        source.close();
      }
    },
  });
  pi.registerTool({
    name: "propose_chat",
    label: "Propose chat",
    description: [
      "Suggest a new chat for work that belongs in a conversation of its own, such as an issue you just filed or an unrelated bug you noticed.",
      "The user sees a card with your title and reason, and starts the chat with a click, or never. This returns at once: don't wait for the click, and don't do the proposed work here.",
      "Propose each piece of work once, in a call of its own. If the user asked you to open a chat, use open_chat instead.",
    ].join(" "),
    parameters: Type.Object({
      title: Type.String({ pattern: "\\S", maxLength: 100, description: "What the new chat will do, in a few words" }),
      reason: Type.String({ pattern: "\\S", maxLength: 500, description: "One sentence that says why the work is worth doing" }),
      folder: Type.String({ description: "Absolute path of the folder for the new chat, on this machine" }),
      message: Type.String({
        maxLength: 64 * 1024,
        description: "First message for the new chat. The new chat doesn't see this conversation, so name the files, issues and findings that it needs. It can be a Pi skill, such as /skill:fix 167.",
      }),
    }),
    async execute(_id, { title, reason, folder, message }) {
      await check(folder, message);
      const proposal: Proposal = { id: randomUUID(), title: title.trim(), reason: reason.trim(), folder, message };
      return { content: [{ type: "text", text: "The user sees the proposal, and can start it at any time. You won't hear whether they do." }], details: { proposal } };
    },
  });
}
