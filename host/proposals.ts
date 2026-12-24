// The chats that the agent proposed (protocol.md v3.17), and what the person did with each.
// The session holds the proposal itself, as the result of a tool call that has ended before the person clicks.
// So what they did with it goes in a file per proposal, <stateDir>/proposals/<id>.json, not under the chat or the session:
// another chat can open the session, and a fork has a copy of the call.
import { linkSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { atomicWrite } from "./registry.ts";

/** What the tool `propose_chat` returns as its `details.proposal` (extension/open-chat.ts). */
export type Proposal = { id: string; title: string; reason: string; folder: string; message: string };

/** The `chat` is the one that the start opened. The `problem` says why the first message may be missing there. */
export type Outcome = { state: "started"; chat: string; problem?: string } | { state: "dismissed" };

const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** The proposal in a tool's result, or null. The `id` names a file, so only a UUID counts. */
export function proposalOf(result: unknown): Proposal | null {
  const p = (result as { details?: { proposal?: Record<string, unknown> } } | null | undefined)?.details?.proposal;
  if (!p || typeof p !== "object") return null;
  const { id, title, reason, folder, message } = p;
  if (typeof id !== "string" || !ID.test(id)) return null;
  if (typeof title !== "string" || typeof reason !== "string" || typeof folder !== "string" || typeof message !== "string") return null;
  return { id, title, reason, folder, message };
}

export class Outcomes {
  private dir: string;

  constructor(stateDir: string) {
    this.dir = join(stateDir, "proposals");
  }

  private path(id: string): string {
    return join(this.dir, `${id}.json`);
  }

  /** What the person did with the proposal, or null if nothing yet. */
  read(id: string): Outcome | null {
    let text: string;
    try {
      text = readFileSync(this.path(id), "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw e;
    }
    return JSON.parse(text) as Outcome;
  }

  /** Records the first outcome. False if there is one already, also one that another chat's host has just written. */
  claim(id: string, outcome: Outcome): boolean {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const mine = join(this.dir, `.${id}.${randomUUID()}.tmp`);
    writeFileSync(mine, JSON.stringify(outcome) + "\n", { mode: 0o600 });
    try {
      linkSync(mine, this.path(id)); // Fails if the file exists, and never shows half a file.
      return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw e;
    } finally {
      rmSync(mine, { force: true });
    }
  }

  update(id: string, outcome: Outcome): void {
    atomicWrite(this.path(id), JSON.stringify(outcome) + "\n");
  }
}
