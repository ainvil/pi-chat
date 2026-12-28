// Which pi-chat a host runs: package.json's version, `release`, which names the chat view that belongs to the host
// (herdr-app/mods/launcher/main.js), and `build`, a hash of the host's own code (host/). An install writes the same into
// mods/pi-chat/config.json (`herdr-chat-host build`), so the chat can tell a host
// started before the install from one started after it. Only the host's code
// counts for `build`.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

export type Build = { version: string; release: string; build: string };

/** The release of a host that runs from a checkout, which has no file VERSION. */
const CHECKOUT = "checkout";

/** "0.2.0", or "main-1a2b3c4" for a build of main, whose file VERSION holds "main (1a2b3c4)". As in bin/copy-view. */
function hostRelease(): string {
  try {
    return readFileSync(join(HOST_DIR, "..", "VERSION"), "utf8").trim().replace(/^main \((.*)\)$/, "main-$1");
  } catch {
    return CHECKOUT;
  }
}

const HOST_DIR = dirname(fileURLToPath(import.meta.url));

function files(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...files(p));
    else if (e.isFile() && /\.(ts|js|mjs)$/.test(e.name)) out.push(p);
  }
  return out;
}

let cached: Build | null = null;

/** Read once, at start: what this process loaded. */
export function hostBuild(): Build {
  if (cached) return cached;
  let version = "0.0.0"; // no package.json beside host/ (never in a clone)
  try {
    const pkg: unknown = JSON.parse(readFileSync(join(HOST_DIR, "..", "package.json"), "utf8"));
    if (pkg && typeof pkg === "object" && "version" in pkg && typeof pkg.version === "string") version = pkg.version;
  } catch {}
  const h = createHash("sha256");
  for (const f of files(HOST_DIR).sort()) {
    h.update(relative(HOST_DIR, f)).update("\0").update(readFileSync(f)).update("\0");
  }
  cached = { version, release: hostRelease(), build: h.digest("hex").slice(0, 12) };
  return cached;
}
