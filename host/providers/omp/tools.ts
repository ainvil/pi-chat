// omp's tools (oh-my-pi, a fork of Pi: lowercase names, snake_case args; its ACP tool calls carry them as
// `name` and `rawInput`). The ones without a card of their own (eval, todo, lsp, debug…) are generic cards.
import type { ToolMap } from "../../tools.ts";

export const OMP_TOOLS: ToolMap = {
  names: {
    bash: "bash", shell: "bash", exec: "bash",
    read: "read",
    edit: "edit", ast_edit: "edit",
    write: "write",
    grep: "search", glob: "search", find: "search", ast_grep: "search",
    web_search: "web_search", fetch: "web_fetch",
    task: "agent",
  },
};
