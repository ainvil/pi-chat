import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

const other = "Other…";

export default function askUser(pi: ExtensionAPI) {
  pi.on("session_start", (_event, ctx) => {
    const chat = ctx.mode === "rpc" && process.env.HERDR_CHAT_HOST === "1";
    if (!ctx.hasUI || (ctx.mode !== "tui" && !chat)) return;
    if (pi.getAllTools().some((tool) => tool.name === "ask_user")) return;

    pi.registerTool({
      name: "ask_user",
      label: "Ask the user",
      description: "Ask the user to choose between a few options. For yes or no, ask in chat instead. The user can also type another answer. Ask one question at a time.",
      parameters: Type.Object({
        question: Type.String({ pattern: "\\S" }),
        options: Type.Array(Type.Object({
          label: Type.String({ description: "Short, distinct label. Do not include Other…" }),
          description: Type.Optional(Type.String()),
        }), { minItems: 2 }),
      }),
      async execute(_id, { question, options }, signal, _onUpdate, ctx) {
        const labels = options.map((o) => o.label.trim());
        const rows = labels.map((label, i) => {
          const description = options[i].description?.trim();
          return description ? `${label} — ${description}` : label;
        });
        // Pi returns the displayed string, not the row number.
        if (labels.includes("") || new Set([...labels, other]).size !== labels.length + 1 || new Set(rows).size !== rows.length) {
          throw new Error("Give each option a distinct, nonblank label and omit Other…");
        }
        const choice = await ctx.ui.select(`Choose an option\n${question}`, [...rows, other], { signal });
        let answer;
        if (choice === other) answer = await ctx.ui.input(`Your answer\n${question}`, undefined, { signal });
        else if (choice !== undefined) answer = labels[rows.indexOf(choice)];
        if (!answer?.trim()) throw new Error("No answer. Do not assume a choice or reopen the dialog.");
        return { content: [{ type: "text", text: answer }], details: {} };
      },
    });
  });
}
