// The host loads this extension only for the Pi it starts in RPC mode.
// The chat shows the question once the run has ended, with a button for each answer (protocol.md v3.15).
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "@earendil-works/pi-ai";

export default function askClosingQuestion(pi: ExtensionAPI) {
  if (process.env.HERDR_CHAT_HOST !== "1") return;
  pi.registerTool({
    name: "ask_closing_question",
    label: "Ask a closing question",
    description: [
      "End your work with a question that the user can answer with one click, such as \"Should I file this issue?\".",
      "Call it once, when your work is done, and only if the next step is the user's decision.",
      "It returns at once and doesn't wait for the answer. Then write your last message. The question and a button for each answer appear below it.",
      "The user can click a button, which sends its text as their next message, or type something else.",
      "To offer to close the chat, name one of the answers in closesChat. A click on it closes the chat and stops you, and you get no message.",
      "If you can't go on without the answer, don't use this tool.",
    ].join(" "),
    parameters: Type.Object({
      question: Type.String({ description: "One short question that makes sense on its own", maxLength: 200 }),
      answers: Type.Array(Type.String({ maxLength: 60 }), {
        description: "The likely answers, in the user's words and at most about four words each, such as \"File it\". Put the one you recommend first.",
        minItems: 1, maxItems: 4,
      }),
      closesChat: Type.Optional(Type.String({
        description: "The one of the answers that closes the chat instead of being sent, such as \"Close the chat\". It can be the only answer. Without it, give at least two answers.",
      })),
    }),
    async execute(_id, params) {
      const line = (s: string) => s.replace(/[\s\x00-\x1f\x7f-\x9f]+/g, " ").trim();
      const question = line(params.question);
      const answers = params.answers.map(line);
      if (!question || answers.includes("")) throw new Error("The question and its answers can't be blank.");
      if (new Set(answers).size !== answers.length) throw new Error("Give each answer a distinct text.");
      const closesChat = params.closesChat === undefined ? undefined : line(params.closesChat);
      if (closesChat !== undefined && !answers.includes(closesChat)) throw new Error("closesChat must be the text of one of the answers.");
      if (answers.length < 2 && closesChat === undefined) throw new Error("Give at least two answers, or name the only one in closesChat.");
      return {
        content: [{ type: "text", text: "The chat shows the question and its answers below your last message. Write that message now, and don't list the answers in it." }],
        details: { question, answers, ...(closesChat === undefined ? {} : { closesChat }) }, // the host's adapter reads these, also from a saved session
      };
    },
  });
}
