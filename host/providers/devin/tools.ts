// Devin's tools, by its own names: ACP names a call by its `kind` and a title, and Devin's name for the tool comes
// in `_meta["cognition.ai/inferenceToolName"]` (profile.ts toolMeta). A shell's exit code arrives as
// `_meta.terminal_exit`, which the ACP mapper puts in the result as `exit_code`.
import { num, type ToolMap } from "../../tools.ts";

export const DEVIN_TOOLS: ToolMap = {
  names: {
    exec: "bash", shell_command: "bash",
    read: "read",
    edit: "edit", apply_patch: "edit", notebook_edit: "edit",
    write: "write",
    grep: "search", find_file_by_name: "search",
  },
  exitCode(r, isError) {
    if ("exit_code" in r) return num(r.exit_code) ?? null;
    return isError ? null : undefined;
  },
};
