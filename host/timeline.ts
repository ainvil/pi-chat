// Normalized events → timeline Items (protocol.md "Item"). Pure: no I/O except
// through the injected image saver. Callers read `dirty` to know which items changed.
import { stripAnsi, toSpans } from "./ansi.ts";
import type { Span } from "./ansi.ts";
import { presentTool, applyResult, prettyArgs } from "./tools.ts";
import type { Proposal } from "./proposals.ts";
import type { NormalizedEvent, EventOf, ImageBlock, AssistantBlock, SkillRef, ClosingQuestion } from "./providers/types.ts";
import { imageSize, type ImageFile, type ImageSize } from "./imagesize.ts";
import { senderOf } from "./sender.ts";
import { typedText } from "./skill.ts";

export type { ImageBlock, SkillRef };

export const LIMITS = {
  imagesPerItem: 8,
  output: 16 * 1024,
  args: 4 * 1024,
  fullOutput: 1024 * 1024,
  text: 256 * 1024,
  /** Characters of a turn's prompt and reply in the list of turns. */
  preview: 160,
};

export type UserSource = "composer" | "external" | "queued" | "extension";
export type StopReason = "stop" | "length" | "toolUse" | "error" | "aborted";

export type ToolDetail =
  | { type: "bash"; command: string; exitCode?: number | null }
  | { type: "read"; path: string; offset?: number; limit?: number }
  | { type: "edit"; path: string; diff: string | null; added?: number; removed?: number; diffLines?: DiffLine[] }
  | { type: "write"; path: string; bytes?: number }
  | { type: "search"; tool: string; query?: string; path?: string }
  | { type: "generic"; server?: string; tool: string }
  | { type: "question"; question: string; answer: string | null }
  | ProposalDetail;

/**
 * A chat that the agent proposed (proposals.ts). `starting`: the tab is open, and its first message is on the way.
 * `chat`: the chat that the start opened. `problem`: why the first message may be missing there.
 */
export type ProposalDetail = { type: "proposal"; state: "open" | "starting" | "started" | "dismissed"; chat?: string; problem?: string } & Proposal;

/**
 * `skills`: the skills the message invokes, in order, drawn as pills; `text` is then what the person wrote after them.
 * `from`: who sent it, when not the person (sender.ts): an `hc send` sender, or "an extension".
 */
export type UserItem = {
  id: string; kind: "user"; ts: number; text: string; images: number; imageFiles?: ImageFile[];
  source: UserSource; from?: string; skills?: SkillRef[];
};
export type DiffLine = { kind: "hunk" | "add" | "del" | "ctx" | "meta"; old?: number; new?: number; spans: Span[] };
export type Block =
  | { type: "markdown"; text: string }
  | { type: "code"; lang: string | null; code: string; open: boolean; lines?: Span[][] }
  | { type: "mermaid"; source: string; open: boolean; svg?: string; ascii?: Span[][]; error?: string };
export type Usage = { input: number; output: number; cacheRead: number; cacheWrite: number; cost: number | null };
export type AssistantItem = {
  id: string; kind: "assistant"; ts: number; text: string; streaming: boolean; stopReason?: StopReason; error?: string; autonomous?: true;
  blocks?: Block[]; model?: string; durationMs?: number; usage?: Usage;
};
export type ThinkingItem = { id: string; kind: "thinking"; ts: number; text: string; streaming: boolean; durationMs?: number };
export type ToolItem = {
  id: string; kind: "tool"; ts: number; toolCallId: string; name: string; title: string;
  status: "pending" | "running" | "done" | "error"; args: string; output: string; outputTruncated: boolean;
  /** When it began to run: `ts` is when the agent began to write the call. */
  startedAt?: number;
  durationMs?: number; imageFiles?: ImageFile[]; outputLines?: Span[][]; detail: ToolDetail;
};
/** `summary`: Markdown that the notice opens to: what the agent wrote in place of the messages it no longer sees. */
export type NoticeItem = { id: string; kind: "notice"; ts: number; level: "info" | "warning" | "error"; source: "notify" | "retry" | "compaction" | "extension_error" | "host"; text: string; spans?: Span[]; summary?: string };
export type CustomItem = { id: string; kind: "custom"; ts: number; customType: string; text: string };
export type Item = UserItem | AssistantItem | ThinkingItem | ToolItem | NoticeItem | CustomItem;

/**
 * An item as the wire carries it. Saved images go as parallel arrays, paths
 * (`imagePaths` on user items, `images` on tool items) and `imageSizes` (v3.7).
 */
type WireImages<K extends string> = { [P in K]?: string[] } & { imageSizes?: (ImageSize | null)[] };
export type WireItem =
  | Exclude<Item, UserItem | ToolItem>
  | (Omit<UserItem, "imageFiles"> & WireImages<"imagePaths">)
  | (Omit<ToolItem, "imageFiles"> & WireImages<"images">);

/** A user message and what followed it. `prompt` and `reply` are previews; `reply` is absent until an answer is finished. */
export type Turn = { id: string; prompt: string; reply?: string };

/** The start of a text, on one line. */
function preview(text: string): string {
  // Only the start is read: a message can hold 256 KiB. Cut by code points, so no emoji is cut in half.
  const line = [...text.trimStart().slice(0, LIMITS.preview * 8).replace(/\s+/g, " ").trim()];
  return line.length > LIMITS.preview ? line.slice(0, LIMITS.preview - 1).join("").trimEnd() + "…" : line.join("");
}

/** Markdown without its markup: a preview shows it as plain text. */
function unmarked(md: string): string {
  const code: string[] = []; // set aside, since what looks like markup in code isn't
  return md
    .replace(/^[ \t]*(?:`{3,}|~{3,}).*$/gm, "")
    .replace(/`+([^`\n]+)`+/g, (_all, text: string) => `\uE000${code.push(text) - 1}\uE001`)
    .replace(/^[ \t]*(?:(?:>|#{1,6}|[-*+])[ \t]+)+/gm, "")
    .replace(/!?\[([^[\]\n]*)\]\((?:[^()\n]|\([^()\n]*\))*\)/g, "$1")
    .replace(/(\*\*|__|~~)(?=\S)(.+?)(?<=\S)\1/g, "$2")
    .replace(/(?<![\w*])([*_])(?=[^\s*_])([^*_\n]+)(?<=\S)\1(?![\w*])/g, "$2")
    .replace(/\uE000(\d+)\uE001/g, (_all, i: string) => code[Number(i)] ?? "");
}

const attached = (images: number): string => (images === 1 ? "1 image" : images ? `${images} images` : "");

export function toWire(item: Item): WireItem {
  const it = structuredClone(item);
  if (it.kind === "user") {
    const { imageFiles, ...rest } = it;
    return imageFiles ? { ...rest, imagePaths: imageFiles.map((f) => f.path), imageSizes: imageFiles.map((f) => f.size) } : rest;
  }
  if (it.kind === "tool") {
    const { imageFiles, ...rest } = it;
    return imageFiles ? { ...rest, images: imageFiles.map((f) => f.path), imageSizes: imageFiles.map((f) => f.size) } : rest;
  }
  return it;
}

let idCounter = 0;
export function newId(prefix = "i"): string {
  return `${prefix}${(++idCounter).toString(36)}`;
}

function bounded(text: string): string {
  if (text.length <= LIMITS.text) return text;
  return text.slice(0, LIMITS.text) + "\n\n… [truncated]";
}

/** Writes an item's `n`th image; returns its absolute path, or null. Injected so the timeline stays pure. */
export type ImageSaver = (img: { itemId: string; n: number; bytes: Buffer; mimeType: string }) => string | null;

type MsgCtx = { blocks: Map<number, string>; thinkingStart: Map<number, number>; toolArgsText: Map<number, string>; autonomous: boolean; startedAt?: number };

function addUsage(a: Usage | undefined, b: Usage | undefined): Usage | undefined {
  if (!a) return b;
  if (!b) return a;
  return {
    input: a.input + b.input, output: a.output + b.output, cacheRead: a.cacheRead + b.cacheRead, cacheWrite: a.cacheWrite + b.cacheWrite,
    cost: a.cost === null && b.cost === null ? null : (a.cost ?? 0) + (b.cost ?? 0),
  };
}

const STOP_REASONS = new Set<string>(["stop", "length", "toolUse", "error", "aborted"]);

export class Timeline {
  items: Item[] = [];
  byId = new Map<string, Item>();
  dirty = new Set<string>();
  removed = new Set<string>();
  toolsByCall = new Map<string, string>(); // toolCallId -> item id
  fullOutput = new Map<string, string>(); // tool item id -> full text (≤ 1 MiB)
  rawOutput = new Map<string, string>(); // tool item id -> output tail with its ANSI escapes, for `outputLines`
  /** Usage and time of assistant messages with no text item yet; added to the next one (so a run's items sum to its total). */
  private carry: { usage?: Usage; durationMs?: number } = {};
  /** The agent's last closing question, until the person writes or another run starts. `stop`: how the assistant message after it ended. */
  private asked: (ClosingQuestion & { stop?: StopReason }) | null = null;
  cwd: string;
  /** Set by the session while a run nobody prompted is active. */
  autonomous = false;
  saveImage: ImageSaver | null = null;
  /** The message being streamed. */
  private msg: MsgCtx | null = null;

  constructor(cwd: string, saveImage: ImageSaver | null = null) {
    this.cwd = cwd;
    this.saveImage = saveImage;
  }

  private attachImages(item: UserItem | ToolItem, blocks: ImageBlock[]): void {
    if (!this.saveImage) return;
    const files: ImageFile[] = [];
    for (const img of blocks.slice(0, LIMITS.imagesPerItem)) {
      const bytes = Buffer.from(img.data, "base64");
      const path = this.saveImage({ itemId: item.id, n: files.length + 1, bytes, mimeType: img.mimeType });
      if (path) files.push({ path, size: imageSize(bytes) });
    }
    if (files.length) item.imageFiles = files;
  }

  private add<T extends Item>(item: T): T {
    this.items.push(item);
    this.byId.set(item.id, item);
    this.dirty.add(item.id);
    return item;
  }

  /** The question that the agent ended its work with and that nobody has answered. A run that was stopped or failed has none. */
  get closingQuestion(): ClosingQuestion | null {
    const { asked } = this;
    return asked && Timeline.ends(asked.stop) ? { question: asked.question, answers: asked.answers } : null;
  }

  /** An assistant message that ends like this is the last one of its run. */
  private static ends(stop?: StopReason): boolean {
    return stop === "stop" || stop === "length";
  }

  /** The person has written, or a run has started. */
  dropClosingQuestion(): void {
    this.asked = null;
  }

  touch(id: string): void {
    if (this.byId.has(id)) this.dirty.add(id);
  }

  get(id: string): Item | undefined {
    return this.byId.get(id);
  }

  addUser(raw: string, images: number, source: UserSource, sender?: string, ts = Date.now(), blocks: ImageBlock[] = [], skills?: SkillRef[]): UserItem {
    this.carry = {};
    const { text, from } = senderOf(raw, source, sender);
    const item = this.add<UserItem>({ id: newId("u"), kind: "user", ts, text: bounded(text), images: Math.max(images, blocks.length), source, ...(from ? { from } : {}), ...(skills?.length ? { skills } : {}) });
    this.attachImages(item, blocks);
    return item;
  }

  /** A sent message's echo: the agent's text (an expanded template), the skills it ran, its images and time. */
  confirmUser(item: UserItem, raw: string, blocks: ImageBlock[], ts?: number, skills?: SkillRef[]): void {
    const { text } = senderOf(raw, item.source, item.from);
    if (skills?.length) {
      item.skills = skills;
      item.text = bounded(text);
    } else if (text && text !== item.text) {
      item.text = bounded(text);
      delete item.skills;
    }
    if (blocks.length && !item.imageFiles) {
      item.images = Math.max(item.images, blocks.length);
      this.attachImages(item, blocks);
    }
    if (ts !== undefined) item.ts = ts;
    this.dirty.add(item.id);
  }

  remove(id: string): boolean {
    const i = this.items.findIndex((x) => x.id === id);
    if (i < 0) return false;
    this.items.splice(i, 1);
    this.byId.delete(id);
    this.dirty.delete(id);
    this.removed.add(id);
    return true;
  }

  addNotice(level: NoticeItem["level"], source: NoticeItem["source"], text: string, ts = Date.now(), summary?: string): NoticeItem {
    const spans = toSpans(text);
    const plain = spans.map((s) => s.text).join("");
    const styled = spans.some((s) => Object.keys(s).length > 1);
    return this.add({ id: newId("n"), kind: "notice", ts, level, source, text: bounded(plain), ...(styled ? { spans } : {}), ...(summary ? { summary: bounded(summary) } : {}) });
  }

  updateNotice(id: string, patch: Partial<Pick<NoticeItem, "level" | "text" | "summary">>): void {
    const n = this.byId.get(id);
    if (!n || n.kind !== "notice") return;
    if (patch.level) n.level = patch.level;
    if (patch.text !== undefined) {
      const spans = toSpans(patch.text);
      n.text = spans.map((s) => s.text).join("");
      if (spans.some((s) => Object.keys(s).length > 1)) n.spans = spans;
      else delete n.spans;
    }
    if (patch.summary) n.summary = bounded(patch.summary);
    this.dirty.add(id);
  }

  addCustom(customType: string, text: string, ts = Date.now()): CustomItem {
    return this.add({ id: newId("c"), kind: "custom", ts, customType, text: bounded(stripAnsi(text)) });
  }

  // ---------------- assistant messages ----------------

  private ctx(): MsgCtx {
    return (this.msg ??= { blocks: new Map(), thinkingStart: new Map(), toolArgsText: new Map(), autonomous: this.autonomous });
  }

  private blockItem(index: number, kind: "text" | "thinking", ts = Date.now()): AssistantItem | ThinkingItem {
    const c = this.ctx();
    const id = c.blocks.get(index);
    const existing = id ? this.byId.get(id) : undefined;
    if (existing && (existing.kind === "assistant" || existing.kind === "thinking")) return existing;
    let item: AssistantItem | ThinkingItem;
    if (kind === "thinking") {
      c.thinkingStart.set(index, ts);
      item = this.add({ id: newId("t"), kind: "thinking", ts, text: "", streaming: true });
    } else {
      item = this.add({ id: newId("a"), kind: "assistant", ts, text: "", streaming: true, ...(c.autonomous ? { autonomous: true as const } : {}) });
    }
    c.blocks.set(index, item.id);
    return item;
  }

  private toolItem(toolCallId: string, name: string, args: unknown, ts = Date.now()): ToolItem {
    const known = this.toolsByCall.get(toolCallId);
    const existing = known ? this.byId.get(known) : undefined;
    if (existing && existing.kind === "tool") return existing;
    const p = presentTool(name, args, this.cwd);
    const item = this.add<ToolItem>({
      id: newId("x"), kind: "tool", ts, toolCallId, name, title: p.title, status: "pending",
      args: prettyArgs(args), output: "", outputTruncated: false, detail: p.detail,
    });
    this.toolsByCall.set(toolCallId, item.id);
    return item;
  }

  private setToolArgs(item: ToolItem, args: unknown): void {
    if (args === undefined) return;
    const p = presentTool(item.name, args, this.cwd);
    item.title = p.title;
    item.args = prettyArgs(args);
    const prevExit = item.detail.type === "bash" ? item.detail.exitCode : undefined;
    item.detail = p.detail;
    if (item.detail.type === "bash" && prevExit !== undefined) item.detail.exitCode = prevExit;
    this.dirty.add(item.id);
  }

  private setToolOutput(item: ToolItem, text: string): void {
    const clean = stripAnsi(text);
    if (clean.length !== text.length) this.rawOutput.set(item.id, text.length > LIMITS.output * 4 ? text.slice(-LIMITS.output * 4) : text);
    else this.rawOutput.delete(item.id);
    const full = clean.length > LIMITS.fullOutput ? clean.slice(-LIMITS.fullOutput) : clean;
    this.fullOutput.set(item.id, full);
    if (clean.length > LIMITS.output) {
      item.output = clean.slice(-LIMITS.output);
      item.outputTruncated = true;
    } else {
      item.output = clean;
      item.outputTruncated = false;
    }
    this.dirty.add(item.id);
  }

  private static markRunning(t: ToolItem, now: number): void {
    t.status = "running";
    t.startedAt ??= now;
  }

  private static finished(t: ToolItem): boolean {
    return t.status === "done" || t.status === "error";
  }

  /**
   * Applies one item-building event (messages, tools, notices, custom items).
   * Returns true when it was one. Run, ask, decoration and session events are
   * the session's.
   */
  apply(ev: NormalizedEvent, now = ev.ts ?? Date.now()): boolean {
    switch (ev.type) {
      case "user_message":
        this.dropClosingQuestion();
        this.addUser(ev.text, ev.images, ev.source ?? "extension", ev.from, now, ev.imageBlocks ?? [], ev.skills);
        return true;
      case "custom":
        // Pi may go on after an error, but an extension's message then starts another run.
        if (this.asked?.stop === "error") this.asked = null;
        this.addCustom(ev.customType, ev.text, now);
        return true;
      case "notice":
        this.addNotice(ev.level, ev.source, ev.text, now, ev.summary);
        return true;
      case "assistant_start":
        this.msg = null;
        this.ctx().startedAt = now;
        return true;
      case "assistant_block_start":
        this.blockItem(ev.index, ev.kind, now);
        return true;
      case "assistant_delta": {
        const it = this.blockItem(ev.index, ev.kind, now);
        if (typeof ev.delta === "string" && it.text.length < LIMITS.text) {
          it.text = bounded(it.text + ev.delta);
          this.dirty.add(it.id);
        }
        return true;
      }
      case "assistant_block_end": {
        const it = this.blockItem(ev.index, ev.kind, now);
        if (typeof ev.text === "string") it.text = bounded(ev.text);
        if (it.kind === "thinking") {
          it.streaming = false;
          const t0 = this.msg?.thinkingStart.get(ev.index);
          if (t0 !== undefined) it.durationMs = Math.max(0, now - t0);
        }
        this.dirty.add(it.id);
        return true;
      }
      case "tool_call_start": {
        const t = this.toolItem(ev.callId, ev.name, undefined, now);
        this.ctx().blocks.set(ev.index, t.id);
        return true;
      }
      case "tool_call_delta": {
        const c = this.ctx();
        const prev = c.toolArgsText.get(ev.index) ?? "";
        if (prev.length < LIMITS.args) c.toolArgsText.set(ev.index, prev + ev.delta);
        const tid = c.blocks.get(ev.index);
        const t = tid ? this.byId.get(tid) : undefined;
        // Show the partial JSON until the call is complete. While the args hold
        // exactly the pieces before this one, they are still the partial JSON.
        if (t && t.kind === "tool" && t.args === prev) {
          t.args = (c.toolArgsText.get(ev.index) ?? "").slice(0, LIMITS.args);
          this.dirty.add(t.id);
        }
        return true;
      }
      case "tool_call": {
        const t = this.toolItem(ev.callId, ev.name, ev.args, now);
        if (ev.index !== undefined) this.ctx().blocks.set(ev.index, t.id);
        this.setToolArgs(t, ev.args);
        return true;
      }
      case "assistant_end":
        this.finishAssistant(ev, now);
        // After the run's last message, another one is from a later run: history has no other sign of a run that no message started.
        if (ev.stopReason === "aborted" || Timeline.ends(this.asked?.stop)) this.asked = null;
        else if (this.asked) this.asked.stop = ev.stopReason;
        return true;
      case "tool_started": {
        const known = this.toolsByCall.has(ev.callId);
        const t = this.toolItem(ev.callId, ev.name, ev.args, now);
        if (Timeline.finished(t)) return true; // late or duplicate
        if (known && t.status === "running" && ev.args === undefined) return true; // nothing new
        if (ev.args !== undefined) this.setToolArgs(t, ev.args);
        Timeline.markRunning(t, now);
        this.dirty.add(t.id);
        return true;
      }
      case "tool_progress": {
        const t = this.toolItem(ev.callId, ev.name, ev.args, now);
        if (Timeline.finished(t)) return true;
        Timeline.markRunning(t, now);
        if (ev.output !== undefined && (ev.output || t.output)) this.setToolOutput(t, ev.output);
        this.dirty.add(t.id);
        return true;
      }
      case "tool_ended": {
        const t = this.toolItem(ev.callId, ev.name, ev.args, now);
        this.endTool(t, ev);
        if (ev.closingQuestion) this.asked = { ...ev.closingQuestion };
        return true;
      }
    }
    return false;
  }

  private endTool(t: ToolItem, ev: EventOf<"tool_ended">): void {
    const text = ev.lostBytes ? `[output too large to show: ${(ev.lostBytes / 1048576).toFixed(1)} MiB]` : ev.output;
    this.setToolOutput(t, text);
    if (ev.lostBytes) t.outputTruncated = true;
    if (!t.imageFiles && ev.images?.length) this.attachImages(t, ev.images);
    const ran = t.status !== "pending";
    t.status = ev.isError ? "error" : "done";
    if (ev.durationMs !== undefined) t.durationMs = ev.durationMs;
    else if (ran) t.durationMs ??= Math.max(0, Date.now() - (t.startedAt ?? t.ts));
    t.detail = applyResult(t.detail, ev.result, ev.isError, text);
    this.dirty.add(t.id);
  }

  private finishAssistant(m: EventOf<"assistant_end">, now: number): void {
    const c = this.ctx();
    let lastText: AssistantItem | null = null;
    m.content.forEach((b: AssistantBlock | null, index) => {
      if (!b) return;
      if (b.type === "text") {
        const known = c.blocks.get(index);
        if (!known && !b.text) return;
        const it = this.blockItem(index, "text", now) as AssistantItem;
        it.text = bounded(b.text);
        it.streaming = false;
        this.dirty.add(it.id);
        lastText = it;
      } else if (b.type === "thinking") {
        const known = c.blocks.get(index);
        if (!known && !b.text) return;
        const it = this.blockItem(index, "thinking", now) as ThinkingItem;
        it.text = bounded(b.text);
        if (it.streaming) {
          it.streaming = false;
          const t0 = c.thinkingStart.get(index);
          if (t0 !== undefined && known) it.durationMs = Math.max(0, now - t0);
        }
        this.dirty.add(it.id);
      } else if (b.type === "toolCall") {
        const t = this.toolItem(b.callId, b.name, b.args, now);
        if (t.status === "pending" && b.args !== undefined) this.setToolArgs(t, b.args);
        c.blocks.set(index, t.id);
      }
    });
    // Blocks that streamed but are missing from the final message still stop streaming.
    for (const id of c.blocks.values()) {
      const it = this.byId.get(id);
      if (it && (it.kind === "assistant" || it.kind === "thinking") && it.streaming) {
        it.streaming = false;
        this.dirty.add(it.id);
        if (it.kind === "assistant") lastText = it;
      }
    }
    const stop = m.stopReason;
    const error = m.error;
    if (stop && STOP_REASONS.has(stop)) {
      let target: AssistantItem | null = lastText;
      if (!target && (stop === "error" || stop === "aborted")) {
        target = this.add<AssistantItem>({ id: newId("a"), kind: "assistant", ts: now, text: "", streaming: false, ...(c.autonomous ? { autonomous: true as const } : {}) });
      }
      if (target) {
        target.stopReason = stop;
        if (error && (stop === "error" || stop === "aborted")) target.error = error;
        this.dirty.add(target.id);
      }
      lastText = target;
    }
    // Model, time and usage: on the message's last text item. A message without one (tool calls only)
    // carries them to the next, so the assistant items of a run add up to the run.
    const usage = addUsage(this.carry.usage, m.usage);
    const own = m.durationMs ?? (c.startedAt !== undefined ? Math.max(0, now - c.startedAt) : undefined);
    const durationMs = own === undefined ? this.carry.durationMs : own + (this.carry.durationMs ?? 0);
    const target = lastText as AssistantItem | null;
    if (target) {
      if (m.model) target.model = m.model;
      if (durationMs !== undefined) target.durationMs = durationMs;
      if (usage) target.usage = usage;
      this.dirty.add(target.id);
      this.carry = {};
    } else {
      this.carry = { ...(usage ? { usage } : {}), ...(durationMs !== undefined ? { durationMs } : {}) };
    }
    this.msg = null;
  }

  /** Closes whatever is still open after a run ends (abort, crash, lost records). */
  closeOpen(reason: "aborted" | "exited" | "settled"): void {
    for (const it of this.items) {
      if ((it.kind === "assistant" || it.kind === "thinking") && it.streaming) {
        it.streaming = false;
        if (it.kind === "assistant" && reason !== "settled") {
          it.stopReason = reason === "aborted" ? "aborted" : "error";
          if (reason === "exited") it.error = "Pi exited";
        }
        this.dirty.add(it.id);
      } else if (it.kind === "tool" && (it.status === "pending" || it.status === "running")) {
        it.status = "error";
        const note = reason === "exited" ? "Pi exited before this tool finished." : reason === "aborted" ? "Aborted." : "This tool did not report a result.";
        this.setToolOutput(it, (this.fullOutput.get(it.id) ?? it.output) + (it.output ? "\n" : "") + note);
        it.durationMs ??= Math.max(0, Date.now() - (it.startedAt ?? it.ts));
        this.dirty.add(it.id);
      }
    }
    this.msg = null;
  }

  // ---------------- history ----------------

  /** The IDs of the items that `load` made. */
  readonly loaded = new Set<string>();

  /** Rebuilds items from the adapter's `history()`, matching what live events produce. */
  load(events: NormalizedEvent[]): void {
    for (const ev of events) this.apply(ev, ev.ts ?? Date.now());
    this.closeUnanswered();
    this.msg = null;
  }

  /** The session has ended or belongs to an agent that isn't running: a tool call without a result did not finish. */
  closeUnanswered(): void {
    for (const it of this.items) {
      if (it.kind === "tool" && it.status === "pending") {
        it.status = "error";
        it.output = it.output || "No result was recorded.";
        this.dirty.add(it.id);
      }
      this.loaded.add(it.id);
    }
  }

  /**
   * The turns, oldest first: each from one user message to the next.
   * What comes before the first user message belongs to no turn.
   */
  turns(): Turn[] {
    const out: Turn[] = [];
    for (const it of this.items) {
      if (it.kind === "user") out.push({ id: it.id, prompt: preview(typedText(it.text, it.skills)) || attached(it.images) });
      else if (it.kind === "assistant" && out.length && !it.streaming && it.stopReason !== "aborted" && it.stopReason !== "error") {
        const reply = preview(unmarked(it.text.trimStart().slice(0, LIMITS.preview * 8)));
        if (reply) out.at(-1)!.reply = reply;
      }
    }
    return out;
  }

  lastAssistantText(): string | null {
    for (let i = this.items.length - 1; i >= 0; i--) {
      const it = this.items[i]!;
      if (it.kind === "assistant" && it.text) return it.text;
    }
    return null;
  }
}
