// Diagrams and images of a chat on a server. The host saves them as files on the server.
// The app draws only files in its own folder, so the mod copies each one into its data folder first:
//
//   copies/<server>/<chat>/<host>/<the file's name>
//
// A file's name stands for one picture only as long as its host runs: the next host of the chat starts again at the
// first id, so it saves other pictures under the same names. The app also keeps what it drew from a path. So each host
// has a folder of its own, `<host>`. The first copy from a new host removes the folders of the earlier ones.

import { exec } from "herdr";
import { hcError } from "./hcerror.js";
import { baseName, message, stateDir } from "./util.js";

// The command `hc exec` passes on this much. It cuts off the rest and still ends with exit code 0, so SEND checks the size first.
export const MAX_BYTES = 8 * 1024 * 1024;
export const TOO_LARGE = 75; // the exit code for a larger file: no other step of the copy ends with it
const AT_ONCE = 4;

// On the server: the file, if hc can pass all of it on.
const SEND = `n=$(wc -c < "$1") || exit 1; [ "$n" -le ${MAX_BYTES} ] || exit ${TOO_LARGE}; exec cat "$1"`;

// Here: $1 the chat's folder, $2 the host, $3 the file's name, $4 the server, $5 the path there, $6 SEND.
// The shell writes the file, because a mod gets a program's output only as text. The file gets its own name last, so a
// file with that name is always complete.
const COPY = `umask 077
[ -e "$1/$2/$3" ] && exit 0
mkdir -p "$1/$2" || exit 1
for d in "$1"/*; do [ "$d" = "$1/$2" ] || rm -rf "$d"; done
part="$1/$2/$3.$$"
hc exec --on "$4" --timeout 100 -- /bin/sh -c "$6" sh "$5" > "$part" && mv "$part" "$1/$2/$3" && exit 0
code=$?
rm -f "$part"
exit $code`;

const root = () => `${stateDir()}/copies`;
const sh = (script, ...args) => exec("/bin/sh", ["-c", script, "sh", ...args], { timeout: 120_000 });

export class Copies {
  // The options: {chat, log, onChange: (cx) => void, called when a copy is there or failed}.
  constructor(options) {
    this.o = options;
    this.machine = null; // the chat's server, null for this computer
    this.host = null; // the host's folder
    this.files = new Map(); // the copy's path → {path (on the server), state: "wanted" | "copying" | "here" | "failed", why}
    this.copying = 0;
  }

  /** The conversation comes from the host `host` ({pid, startedAt}) on `machine` (null: this computer). Copies that failed are tried again. */
  from(machine, host) {
    const now = `${host?.pid}-${host?.startedAt}`;
    // A file that still waits for its copy from an earlier host must not be copied: that would remove the new host's folder.
    if (now !== this.host) this.files.clear();
    this.machine = machine;
    this.host = now;
    for (const [to, f] of this.files) if (f.state === "failed") this.files.delete(to);
  }

  file(path) {
    const to = `${root()}/${this.machine}/${this.o.chat}/${this.host}/${baseName(path)}`;
    let f = this.files.get(to);
    if (!f) this.files.set(to, (f = { path, to, machine: this.machine, host: this.host, state: "wanted", why: null }));
    return f;
  }

  /** The host's file `path` on this computer, or null while it has no copy here. Asking for it gets it copied (load). */
  here(path) {
    if (!path || !this.machine) return path ?? null;
    const f = this.file(path);
    return f.state === "here" ? f.to : null;
  }

  /** Whether the copy of `path` is still on its way. */
  pending(path) {
    return Boolean(path && this.machine) && ["wanted", "copying"].includes(this.file(path).state);
  }

  /** Why `path` can't be copied, or null. */
  why(path) {
    return path && this.machine ? this.file(path).why : null;
  }

  /** Tries a failed copy again. */
  retry(path) {
    const f = this.machine ? this.file(path) : null;
    if (f?.state === "failed") Object.assign(f, { state: "wanted", why: null });
  }

  /** Copies what was asked for, a few files at once. */
  load(cx) {
    for (const f of this.files.values()) {
      if (this.copying >= AT_ONCE) return;
      if (f.state !== "wanted") continue;
      f.state = "copying";
      this.copying++;
      cx.spawn(async (cx) => {
        f.why = await this.copy(f).catch(message);
        f.state = f.why ? "failed" : "here";
        if (f.why) this.o.log(`copy of ${f.path}: ${f.why}`);
        this.copying--;
        this.o.onChange(cx);
        this.load(cx);
      });
    }
  }

  /** Copies a file: why it failed, or null. */
  async copy({ path, machine, host }) {
    const r = await sh(COPY, `${root()}/${machine}/${this.o.chat}`, host, baseName(path), machine, path, SEND);
    if (r.code === 0) return null;
    if (r.code === TOO_LARGE) return `${baseName(path)} is larger than 8 MB, the most that Herdr copies from ${machine}`;
    return `Can't copy ${baseName(path)} from ${machine}: ${hcError(r, "hc exec").message}`;
  }
}

/**
 * Removes the copies of closed chats. `chatsOn`: machine → the chats that have a pane there, for each machine whose
 * layout document could be read. `gone`: what this function returned last time, the folders without a pane.
 * A document can lag behind, so a folder goes only once two calls in a row find no pane.
 */
export async function sweepCopies(chatsOn, gone) {
  const servers = [...chatsOn.keys()].filter(Boolean);
  if (!servers.length) return new Set();
  const r = await sh('cd "$1" 2>/dev/null || exit 0; shift; for s; do for d in "$s"/*/; do [ -d "$d" ] && echo "$d"; done; done; exit 0', root(), ...servers);
  const closed = r.stdout.split("\n").filter(Boolean).map((line) => line.replace(/\/$/, "")).filter((dir) => {
    const at = dir.lastIndexOf("/");
    return !chatsOn.get(dir.slice(0, at))?.has(dir.slice(at + 1));
  });
  const twice = closed.filter((dir) => gone.has(dir));
  if (twice.length) await sh('cd "$1" && shift && rm -rf -- "$@"', root(), ...twice);
  return new Set(closed.filter((dir) => !gone.has(dir)));
}
