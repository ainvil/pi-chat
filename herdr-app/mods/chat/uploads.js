// Files for a chat on a server: a pasted image or a dropped file is on this computer, and the chat's host can't read it.
// So the mod first copies it to the server with `hc put`, which puts it beside the host's terminal.
// Herdr deletes that copy once it no longer lists the terminal. The host makes its own copy of an image (attach_image).

import { exec } from "herdr";
import { MAX_BYTES, TOO_LARGE } from "./copies.js";
import { hcError } from "./hcerror.js";
import { PLATFORM } from "./platform.js";
import { baseName } from "./util.js";

const NO_IMAGE = 76; // an exit code that hc doesn't use, as TOO_LARGE

// $1 the host's terminal, $2 the file. The command `hc put` takes as much as `hc exec` passes on, and its error for a
// larger file has no kind of its own, so the size is checked first. A file that can't be read is left to hc, which says why.
const PUT = `n=$( (wc -c < "$2") 2>/dev/null )
[ "\${n:-0}" -le ${MAX_BYTES} ] || exit ${TOO_LARGE}
hc put --json -- "$1" "$2"`;

// The clipboard's image, as a host on a Mac saves it (host/clipboard.ts). The script's argument is the file.
const SAVE_IMAGE = [
  "on run argv",
  "set png to (the clipboard as «class PNGf»)",
  "set f to open for access (POSIX file (item 1 of argv)) with write permission",
  "set eof f to 0",
  "write png to f",
  "close access f",
  "end run",
].join("\n");

// $1 the host's terminal, $2 SAVE_IMAGE. The file on this computer goes as soon as the server has its copy.
const PUT_CLIPBOARD = `dir=$(mktemp -d) || exit 1
trap 'rm -rf "$dir"' EXIT
osascript -e "$2" "$dir/paste.png" >/dev/null 2>&1
[ -s "$dir/paste.png" ] || exit ${NO_IMAGE}
set -- "$1" "$dir/paste.png"
${PUT}`;

/** Runs `script` for the host's terminal `terminal` on `server`: the path of the copy there. An error calls the file `what`. */
async function put(script, arg, what, terminal, server) {
  if (!terminal) throw new Error(`Can't copy ${what} to ${server}: the chat has no connection to its host there`);
  const r = await exec("/bin/sh", ["-c", script, "sh", terminal, arg], { timeout: 120_000 });
  if (r.code === 0) return JSON.parse(r.stdout).path;
  if (r.code === NO_IMAGE) throw new Error("The clipboard has no image");
  if (r.code === TOO_LARGE) throw new Error(`Can't copy ${what} to ${server}: it is larger than 8 MB, the most that Herdr copies`);
  throw new Error(`Can't copy ${what} to ${server}: ${hcError(r, "hc put").message}`);
}

/** Copies the file `path` to `server`, beside the host's terminal: its path there. Throws with a message for the person. */
export const putFile = (path, terminal, server) => put(PUT, path, baseName(path), terminal, server);

/** Copies the clipboard's image to `server`, as putFile() does a file. Only macOS has a way to read it here. */
export async function putClipboardImage(terminal, server) {
  if (!PLATFORM.mac) throw new Error(`Only the Mac app can paste an image into a chat on ${server}. Drop the image's file instead.`);
  return put(PUT_CLIPBOARD, SAVE_IMAGE, "the pasted image", terminal, server);
}
