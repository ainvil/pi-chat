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
      executionMode: "sequential",
      description: "Ask the user to choose between a few options. For yes or no, ask in chat instead. The user can also type another answer. Ask one question at a time.",
      parameters: Type.Object({
        question: Type.String({ pattern: "\\S" }),
        options: Type.Array(Type.Object({
          label: Type.String({ description: "Short, distinct label. Do not include Other…" }),
          description: Type.Optional(Type.String()),
        }), { minItems: 2 }),
      }),
      async execute(_id, { question, options }, signal, _onUpdate, ctx) {
        // The chat strips terminal controls, so different labels could look alike.
        const fields = [question, ...options.flatMap((o) => [o.label, o.description ?? ""])];
        if (fields.some((s) => /[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(s))) {
          throw new Error("Use plain text without terminal control characters.");
        }
        const labels = options.map((o) => o.label.trim());
        if (labels.includes("")) throw new Error("An option label cannot be blank.");
        if (labels.includes(other)) throw new Error("Omit Other… because the dialog adds it.");
        if (new Set(labels).size !== labels.length) throw new Error("Give each option a distinct label.");
        const rows = labels.map((label, i) => {
          const description = options[i].description?.trim();
          return description ? `${label} — ${description}` : label;
        });
        // Pi returns the displayed string, not the row number.
        const duplicate = rows.findIndex((row, i) => rows.indexOf(row) !== i);
        if (duplicate !== -1) {
          throw new Error(`Options ${rows.indexOf(rows[duplicate]) + 1} and ${duplicate + 1} show the same text. Change a label or description.`);
        }
        const choice = await ctx.ui.select(`Choose an option\n${question}`, [...rows, other], { signal });
        let answer;
        if (choice === other) answer = await ctx.ui.input(`Your answer\n${question}`, undefined, { signal });
        else if (choice !== undefined) answer = labels[rows.indexOf(choice)];
        if (signal?.aborted) throw new Error("The run was stopped before the user answered.");
        // The chat draws a card from the details. A skipped question isn't a failure, so it doesn't throw.
        if (!answer?.trim()) {
          return { content: [{ type: "text", text: "No answer. Do not assume a choice or reopen the dialog." }], details: { question, answer: null } };
        }
        return { content: [{ type: "text", text: answer }], details: { question, answer } };
      },
    });
  });
}
