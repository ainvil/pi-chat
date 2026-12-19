// Open a file a tool touched (visual-v2.md §6, "clickable file paths"):
// 1. herdr-nvim installed (mods/herdr-nvim/bin/herdr-nvim, as gitview's
//    nvim.js finds it): `herdr-nvim open --tab <tab> --space <space> <file>:<line>`;
// 2. else $EDITOR (the login shell's; vi without one) in a terminal pane
//    of the chat's tab (beside it, like the TUI hand-off), in the chat's folder.
// In a chat on a server, the file is there, and so is the editor: always 2, on the server (herdr-nvim runs on
// this computer).

import { appHome, exec, readTextFile } from "herdr";
import { hcError } from "./hcerror.js";
import { bare } from "./machine.js";
import { hcOutput } from "./util.js";

// Machine (null: this computer) → its editor's argv.
const editors = new Map();

// Prints the login shell's $VISUAL or $EDITOR on a line of its own, after whatever the person's profile prints.
// /bin/sh reads the variables, because the login shell can be one with another syntax, such as fish.
const ASK_EDITOR = ["-c", '"${SHELL:-/bin/sh}" -lc "$1"', "sh", `/bin/sh -c 'printf "\\n%s" "\${VISUAL:-$EDITOR}"'`];

async function herdrNvim() {
  const bin = `${appHome()}/mods/herdr-nvim/bin/herdr-nvim`;
  try {
    return (await readTextFile(bin)) !== null ? bin : null;
  } catch {
    return null;
  }
}

// Throws if the server can't be reached or its login shell fails, so that only a real answer is kept.
async function editorArgv(machine) {
  let argv = editors.get(machine);
  if (!argv) {
    const r = await exec("/bin/sh", ASK_EDITOR, { on: machine });
    if (r.code !== 0) throw hcError(r, "the login shell");
    argv = (r.stdout.split("\n").at(-1).trim() || "vi").split(/\s+/);
    editors.set(machine, argv);
  }
  return argv;
}

// {path (absolute), line, cwd, tab, space, machine (null: this computer)} → {how: "herdr-nvim" | "editor", terminal?}
export async function openFile(o) {
  const machine = o.machine ?? null;
  const nvim = machine ? null : await herdrNvim();
  if (nvim && o.tab) {
    const args = ["open", "--tab", String(o.tab)];
    if (o.space) args.push("--space", String(o.space));
    args.push(`${o.path}:${o.line || 1}`);
    const r = await exec(nvim, args, { cwd: o.cwd });
    if (r.code === 0) return { how: "herdr-nvim" };
  }
  const ed = await editorArgv(machine);
  const argv = /(^|\/)(n?vim?|vi|hx|helix|kak|micro|nano|emacs)$/.test(ed[0]) ? [...ed, `+${o.line || 1}`, o.path] : [...ed, o.path];
  if (!o.space || !o.tab) throw new Error("no tab to open the editor in");
  const out = await hcOutput("run", ...(machine ? ["--on", machine] : []), "--bg", "--json", "--no-parent", "--cwd", o.cwd ?? "/",
    "--label", `herdr.space=${bare(o.space)}`, "--label", `herdr.tab=${bare(o.tab)}`, "--label", "pi-chat.editor=1", "--", ...argv);
  return { how: "editor", terminal: JSON.parse(out).address, argv };
}
