// A pi extension with a model for the tests that start the real pi (tests/host/real-pi.ts).
// The model needs neither a login nor the network: the message says what it does.
// A message is a script if each of its lines is `<step> {json}`:
//
//   bash {"command":"ls"}              calls this tool; several lines call several tools in one answer
//   stall {"text":"Once upon"}         writes this text, then nothing more until it is stopped
//   stall {"thinking":"Let me see"}    the same, while it thinks
//   stall {"tool":"write","args":"{"}  the same, in the middle of a tool call
//   fail {"error":"…","times":1}       fails with this error, this many times
//   then {}                            ends this answer: the steps after it come in the next one, with the results of tools
//
// In the arguments of a tool, "$PROC" stands for the last pi-processes ID in the conversation, such as proc_1a2b,
// and "$AGENT" for the ID of the last subagent that pi-subagents named.
// With the results of tools, and no answer left in the script, the model answers "Done."
// It answers any other message with the user messages that it was sent, as JSON.
// So a test can check what pi told the model, such as after a fork.
// At a thinking level, the model first thinks "Thinking at <level>."
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { AssistantMessage, AssistantMessageEvent, Context, Message, Model, SimpleStreamOptions, ToolCall } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

type Step = { name: string; args: Record<string, any> };

function textOf(m: Message): string {
  if (typeof m.content === "string") return m.content;
  return m.content.map((b) => (b.type === "text" ? b.text : b.type === "image" ? `[${b.mimeType}]` : "")).join("\n");
}

function scriptOf(text: string): Step[] {
  const lines = text.split("\n").map((line) => /^(\w+) (\{.*\})$/.exec(line));
  return lines.every((m) => m !== null) ? lines.map((m) => ({ name: m[1]!, args: JSON.parse(m[2]!) })) : [];
}

/** The model sends a text in pieces, as a real one does. The pieces are short, so that even a short text comes in several. */
const pieces = (text: string) => text.match(/.{1,8}/gs) ?? [];

/** How often the model failed on a user message, by the message's time. */
const failures = new Map<number, number>();

async function answer(message: AssistantMessage, context: Context, options: SimpleStreamOptions | undefined, push: (e: AssistantMessageEvent) => void): Promise<void> {
  const signal = options?.signal;
  // Pi handles each event before the next one comes, as it does with a model that writes over the network.
  const send = async (e: AssistantMessageEvent) => {
    signal?.throwIfAborted();
    push(e);
    await new Promise((r) => setImmediate(r));
  };
  const stopped = async () => {
    signal?.throwIfAborted();
    await new Promise((_, reject) => signal?.addEventListener("abort", () => reject(signal.reason), { once: true }));
  };

  const write = async (type: "text" | "thinking", text: string, stall = false) => {
    const contentIndex = message.content.length;
    let written = "";
    const add = (delta: string) => {
      written += delta;
      message.content[contentIndex] = type === "text" ? { type, text: written } : { type, thinking: written };
    };
    add("");
    await send({ type: `${type}_start`, contentIndex, partial: message });
    for (const delta of pieces(text)) {
      add(delta);
      await send({ type: `${type}_delta`, contentIndex, delta, partial: message });
    }
    if (stall) await stopped();
    await send({ type: `${type}_end`, contentIndex, content: text, partial: message });
  };

  const call = async (name: string, json: string, stall = false) => {
    const contentIndex = message.content.length;
    const toolCall: ToolCall = { type: "toolCall", id: `call_${Date.now()}_${contentIndex}`, name, arguments: {} };
    message.content.push(toolCall);
    await send({ type: "toolcall_start", contentIndex, partial: message });
    for (const delta of pieces(json)) await send({ type: "toolcall_delta", contentIndex, delta, partial: message });
    if (stall) await stopped();
    toolCall.arguments = JSON.parse(json);
    await send({ type: "toolcall_end", contentIndex, toolCall, partial: message });
  };

  await send({ type: "start", partial: message });
  if (options?.reasoning) await write("thinking", `Thinking at ${options.reasoning}.`);
  const users = context.messages.filter((m) => m.role === "user");
  const last = users.at(-1)!;
  const answers = [[]] as Step[][];
  for (const step of scriptOf(textOf(last))) step.name === "then" ? answers.push([]) : answers.at(-1)!.push(step);
  // With the results of tools, the model goes on with the answer after those it has given since the script.
  let at = 0;
  if (context.messages.at(-1)?.role === "toolResult") {
    at = context.messages.slice(context.messages.indexOf(last)).filter((m) => m.role === "assistant").length;
    if (at >= answers.length) return write("text", "Done.");
  }
  const said = context.messages.map(textOf).join("\n");
  const ids = { $PROC: said.match(/proc_[0-9a-f]{4}/g)?.at(-1) ?? "", $AGENT: said.match(/Agent ID: ([0-9a-f-]{17})/gi)?.at(-1)?.slice(-17) ?? "" };
  for (const { name, args } of answers[at]!) {
    if (name === "fail") {
      const failed = failures.get(last.timestamp) ?? 0;
      failures.set(last.timestamp, failed + 1);
      if (failed < args.times) throw new Error(args.error);
    } else if (name === "stall") {
      await (args.tool ? call(args.tool, args.args, true) : args.thinking ? write("thinking", args.thinking, true) : write("text", args.text, true));
    } else {
      message.stopReason = "toolUse";
      await call(name, JSON.stringify(args).replaceAll("$PROC", ids.$PROC).replaceAll("$AGENT", ids.$AGENT));
    }
  }
  if (message.stopReason !== "toolUse") await write("text", JSON.stringify(users.map(textOf)));
}

function streamSimple(model: Model<any>, context: Context, options?: SimpleStreamOptions) {
  const stream = createAssistantMessageEventStream();
  const message: AssistantMessage = {
    role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id, stopReason: "stop", timestamp: Date.now(),
    usage: { input: 12_000, output: 34, cacheRead: 5, cacheWrite: 6, totalTokens: 12_045, cost: { input: 0.001, output: 0.001, cacheRead: 0, cacheWrite: 0, total: 0.002 } },
  };
  answer(message, context, options, (e) => stream.push(e))
    .then(() => stream.push({ type: "done", reason: message.stopReason as "stop" | "toolUse", message }))
    .catch((e: Error) => {
      const reason = options?.signal?.aborted ? "aborted" : "error";
      stream.push({ type: "error", reason, error: Object.assign(message, { stopReason: reason, errorMessage: e.message }) });
    })
    .finally(() => stream.end());
  return stream;
}

export default function scriptedModel(pi: ExtensionAPI) {
  const limits = { cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100_000, maxTokens: 4096 };
  pi.registerProvider("fake", {
    name: "Fake", baseUrl: "http://127.0.0.1:9", apiKey: "none", api: "fake-api", streamSimple,
    models: [
      { id: "scripted", name: "Scripted", reasoning: true, input: ["text", "image"], ...limits },
      { id: "plain", name: "Plain", reasoning: false, input: ["text"], ...limits },
    ],
  });
}
