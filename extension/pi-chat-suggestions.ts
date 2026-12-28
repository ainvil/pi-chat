// Suggests the prompt that the person is likely to send next, once a run has ended.
// The chat shows the suggestion in its empty composer, and Tab puts it there.
//
// After each run that ends with a reply, this extension sends the last user message and the reply to a model,
// and asks it for the next prompt. Each suggestion costs a call to that model, and the extension adds that call to the session's usage.
// So the extension does nothing until the person names the model in the chat's settings ("suggestions", README).
// The chat passes that model on to its host, and the host to its Pi, as PI_CHAT_SUGGESTIONS.
//
// The extension sends the suggestion with setStatus, under the key below.
// The chat's host takes a status with that key as the suggestion, and doesn't show it as a status (host/providers/pi/adapter.ts).
// The host drops the suggestion when a run starts or the chat changes sessions.
//
// A chat's host sets HERDR_CHAT_HOST=1 for its own Pi.
// Without that variable, as in the TUI, this extension does nothing.
//
// The host passes this extension to its Pi with -e (host/providers/pi/adapter.ts).

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

/** The key of the status that carries the suggestion. The host's adapter knows it too. */
const SUGGESTION_KEY = "pi-chat-suggestion";

/** How long the model may take. A suggestion that comes later is of little use, and the next run may be on its way. */
const TIMEOUT_MS = 30_000;
/** How much of each message the model gets. A reply keeps its end, where a question or a proposed step usually stands. */
const MAX_CHARS = 6000;
/** A longer answer is not a prompt that the person would type. */
const MAX_SUGGESTION = 200;

const SYSTEM_PROMPT = [
  "You predict what a person will type next to a coding assistant.",
  "You get the person's last message and the assistant's reply.",
  "If the reply ends on a question or proposes a next step, answer with the short prompt that the person would most likely send next, such as \"yes, go ahead\" or \"run the tests\".",
  "Write it as the person would, in their language, in one line of at most 12 words, without quotes.",
  "If no next prompt is likely, answer with NONE.",
].join("\n");

type Block = { type?: string; text?: string };
type Message = { role?: string; content?: unknown; stopReason?: string; toolName?: string; isError?: boolean };
type Entry = { id?: string; type: string; message?: Message };

const textOf = (content: unknown): string =>
  typeof content === "string" ? content
    : Array.isArray(content) ? (content as Block[]).filter((b) => b?.type === "text" && typeof b.text === "string").map((b) => b.text).join("\n")
    : "";

/**
 * The person's last message and the reply that the run gave to it, or null.
 * The person's message and the reply must both come after `after`, the last entry before the run started.
 * So a run doesn't get a suggestion if it has no reply of its own, or if an extension started it without a message from the person.
 */
function lastExchange(branch: Entry[], after: string | null): { user: string; reply: string } | null {
  const start = after ? branch.findIndex((e) => e.id === after) + 1 : 0;
  for (let i = branch.length - 1; i >= start; i--) {
    const m = branch[i]!.type === "message" ? branch[i]!.message : undefined;
    if (m?.role === "user") return null; // the run's last word is the person's
    if (m?.role !== "assistant") continue;
    if (m.stopReason === "error" || m.stopReason === "aborted") return null;
    const reply = textOf(m.content).trim();
    if (!reply) continue; // a message with only tool calls
    for (let j = i - 1; j >= start; j--) {
      const u = branch[j]!.type === "message" ? branch[j]!.message : undefined;
      if (u?.role !== "user") continue;
      // The chat shows the likely answers to a closing question as buttons (ask-closing-question.ts).
      if (branch.slice(j, i).some((e) => e.message?.role === "toolResult" && e.message.toolName === "ask_closing_question" && !e.message.isError)) return null;
      const user = textOf(u.content).trim();
      return user ? { user, reply } : null;
    }
    return null;
  }
  return null;
}

/** The suggestion in the model's answer, or null for none. */
function suggestionOf(answer: string): string | null {
  const line = answer.trim().split("\n")[0]!.trim().replace(/^["'“”`]+|["'“”`]+$/g, "").trim();
  if (!line || /^none\.?$/i.test(line) || line.length > MAX_SUGGESTION) return null;
  return line;
}

export default function piChatSuggestions(pi: ExtensionAPI) {
  if (process.env.HERDR_CHAT_HOST !== "1") return;
  const setting = process.env.PI_CHAT_SUGGESTIONS?.trim();
  if (!setting) return;
  const slash = setting.indexOf("/");
  const provider = slash > 0 ? setting.slice(0, slash) : "";
  const id = slash > 0 ? setting.slice(slash + 1) : "";

  let runStart: string | null | undefined; // the last entry before the run started; undefined: no run since the last one ended
  let pending: AbortController | null = null; // the request for the suggestion, while it runs
  let warned = false;
  const cancel = () => {
    pending?.abort();
    pending = null;
  };
  const warnOnce = (ctx: ExtensionContext, text: string) => {
    if (warned) return;
    warned = true;
    ctx.ui.notify(text, "warning");
  };

  pi.on("agent_start", (_event, ctx) => {
    cancel();
    // A run can have several low-level runs (a retry, a follow-up): the first one counts.
    if (runStart === undefined) runStart = ctx.sessionManager.getLeafId() ?? null;
  });

  pi.on("agent_settled", (event, ctx) => {
    const after = runStart ?? null;
    runStart = undefined;
    cancel();
    if (event.aborted) return;
    const exchange = lastExchange(ctx.sessionManager.getBranch() as Entry[], after);
    if (!exchange) return;
    const model = ctx.modelRegistry.find(provider, id);
    if (!model) return warnOnce(ctx, `No suggestions for the next prompt: pi has no model "${setting}" (the chat's setting "suggestions").`);
    // The handler doesn't wait for the model, because Pi waits for the handler before it tells the chat that the run has ended.
    const request = (pending = new AbortController());
    const timer = setTimeout(() => request.abort(), TIMEOUT_MS);
    void (async () => {
      try {
        const answer = await ctx.modelRegistry.complete(model, {
          systemPrompt: SYSTEM_PROMPT,
          messages: [{
            role: "user",
            content: [{ type: "text", text: `<message>\n${exchange.user.slice(0, MAX_CHARS)}\n</message>\n\n<reply>\n${exchange.reply.slice(-MAX_CHARS)}\n</reply>` }],
            timestamp: Date.now(),
          }],
        }, { signal: request.signal, cacheRetention: "none" });
        if (request.signal.aborted) return;
        // The session's cost, in the chat's footer, counts the call.
        pi.appendUsage({ kind: "suggestion", provider: answer.provider, model: answer.model, usage: answer.usage });
        if (answer.stopReason === "error") return warnOnce(ctx, `No suggestions for the next prompt: ${answer.errorMessage ?? `the model "${setting}" failed`}.`);
        const suggestion = suggestionOf(textOf(answer.content));
        if (suggestion) ctx.ui.setStatus(SUGGESTION_KEY, suggestion);
      } catch (e) {
        if (!request.signal.aborted) warnOnce(ctx, `No suggestions for the next prompt: ${(e as Error).message}`);
      } finally {
        clearTimeout(timer);
        if (pending === request) pending = null;
      }
    })();
  });

  pi.on("session_shutdown", () => {
    cancel();
    runStart = undefined;
  });
}
