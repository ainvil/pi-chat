// Usage: add-programs.mjs < programs.json > new. Adds the names that a chat's host reports for a pull request (host/terminal.ts
// `appName`) to the Herdr app's table of programs, with their icons (herdr-app/mods/chat/icons/pr).
// An entry that is there already stays as it is, so the user can change ours.
// Empty input stands for a missing file.
// The Mac may have no Node, so bin/install runs this on the server. The app tests run it here.
import { readFileSync } from "node:fs";

const text = readFileSync(0, "utf8");
const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
let table;
try {
  table = text.trim() ? JSON.parse(text) : {};
  if (!isObject(table) || !isObject(table.programs ?? {})) throw new Error("it isn't a table of programs");
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
const programs = { ...table.programs };
const missing = ["draft", "open", "queued", "merged", "closed"].filter((state) => !Object.hasOwn(programs, `pi-pr-${state}`));
// The name is Pi's, so that notifications read the same with every icon.
for (const state of missing) programs[`pi-pr-${state}`] = { name: "Pi", icon: `mods/pi-chat/icons/pr/${state}.svg`, tint: false };
process.stdout.write(missing.length ? JSON.stringify({ ...table, programs }, null, 2) + "\n" : text);
