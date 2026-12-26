// Follows a session file that another Pi session writes, as a subagent's does.
// Pi appends each message as one line once the message is finished.
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { entryMessage, historyEvents } from "./adapter.ts";
import type { NormalizedEvent, SessionTail } from "../types.ts";

type Rec = Record<string, any>;

/** The sender of the messages that a subagent gets: the chat's own agent. */
const MAIN_AGENT = "the main agent";

export class PiSessionTail implements SessionTail {
  cwd: string | null = null;
  private path: string;
  private at = 0;
  /** The start of a line whose end Pi hasn't written yet. */
  private rest: Buffer = Buffer.alloc(0);

  constructor(path: string) {
    this.path = path;
  }

  read(): NormalizedEvent[] {
    const bytes = this.newBytes();
    if (!bytes.length) return [];
    const all = Buffer.concat([this.rest, bytes]);
    const end = all.lastIndexOf(10) + 1;
    this.rest = all.subarray(end);
    const messages: Rec[] = [];
    for (const line of all.toString("utf8", 0, end).split("\n")) {
      let e: Rec | null;
      try {
        e = JSON.parse(line);
      } catch {
        continue; // Pi skips such a line too
      }
      if (e?.type === "session" && typeof e.cwd === "string") this.cwd = e.cwd;
      const m = e && entryMessage(e);
      if (m) messages.push(m);
    }
    return historyEvents(messages).map((ev) => (ev.type === "user_message" ? { ...ev, source: "extension", from: MAIN_AGENT } : ev));
  }

  /** What Pi has appended since the last call. Nothing if Pi hasn't created the file yet. */
  private newBytes(): Buffer {
    let fd: number;
    try {
      fd = openSync(this.path, "r");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return Buffer.alloc(0);
      throw e;
    }
    try {
      const buf = Buffer.alloc(Math.max(0, fstatSync(fd).size - this.at));
      const n = readSync(fd, buf, 0, buf.length, this.at);
      this.at += n;
      return buf.subarray(0, n);
    } finally {
      closeSync(fd);
    }
  }
}
