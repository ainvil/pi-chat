// Sends the first message to a chat whose tab a chat view has just opened: for the tool `open_chat`, and for a proposal that the person starts.
import { ChatClient } from "./client.ts";

const HOST_START_MS = 60_000;
const PI_START_MS = 30_000;
const COMMANDS_MS = 15_000;
const SEND_MS = 120_000;

/** Rejects with `text`, which the person or the agent reads, if `wait` fails. */
async function or<T>(text: string, wait: Promise<T>): Promise<T> {
  try {
    return await wait;
  } catch (cause) {
    throw new Error(text, { cause });
  }
}

/** Resolves with what the new chat's `send` answered. The message is `from` the chat that asked. */
export async function sendFirstMessage(stateDir: string, chat: string, text: string, from: string, signal?: AbortSignal): Promise<string> {
  // The message stays out of the tab's saved props: reopening a tab must never send it again.
  const target = await or("The new chat didn't start. Open its tab to see why.", ChatClient.waitForHost(stateDir, chat, HOST_START_MS));
  try {
    await or("Pi didn't start in the new chat. Open its tab to see why.", target.waitFor((c) => c.state.phase !== "starting", PI_START_MS));
    if (target.state.phase !== "idle") throw new Error(`Pi isn't ready in the new chat: ${target.state.error ?? target.state.phase}`);
    // Pi can be idle before the host knows which leading commands to expand together.
    const skill = /^\/(skill:\S+)/.exec(text)?.[1];
    if (skill) {
      const known = target.waitFor((c) => c.state.commands.some((cmd: { name: string }) => cmd.name === skill), COMMANDS_MS);
      await or(`Pi has no /${skill} in the new chat's folder.`, known);
    }
    signal?.throwIfAborted();
    return (await target.req("send", { text, from }, SEND_MS)).disposition;
  } finally {
    target.close();
  }
}
