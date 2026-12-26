import { createServer } from "node:net";
import type { Server, Socket } from "node:net";
import { stat } from "node:fs/promises";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { WebSocketServer, WebSocket } from "ws";
import { LineFramer, MAX_RECORD_BYTES } from "./framing.ts";
import type { Chat, ClientState, Patch, Sink } from "./chat.ts";
import { readRegistry } from "./registry.ts";
import { sendFirstMessage } from "./firstmessage.ts";
import { hostBuild } from "./build.ts";
import { deltaKind, makeDelta } from "./delta.ts";
import type { SubagentState } from "./subagents.ts";
import type { WireItem } from "./timeline.ts";

export const PROTOCOL_VERSION = 2;
const HELLO_TIMEOUT_MS = 5000;
const MAX_CLIENT_BUFFER = 64 * 1024 * 1024;

function tokenMatches(given: unknown, expected: string): boolean {
  if (typeof given !== "string") return false;
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

/**
 * Why the host refuses a client that speaks protocol `v`, or null if it serves it: the newer of the two serves
 * the older one, so a client within one version of the host works (protocol.md "Versions").
 */
export function refusal(v: unknown): string | null {
  const n = PROTOCOL_VERSION;
  if (!Number.isInteger(v)) return `The client didn't say which protocol version it speaks. This host speaks version ${n}.`;
  const cv = v as number;
  if (cv < n - 1) return `The client speaks protocol version ${cv}, and this host speaks version ${n}. Update pi-chat where the client runs.`;
  if (cv > n + 1) return `The client speaks protocol version ${cv}, and this host speaks version ${n}. Update pi-chat where the host runs.`;
  return null;
}

interface Peer {
  send(json: string): void;
  buffered(): number;
  end(): void;
  destroy(): void;
  readonly open: boolean;
}

function tcpPeer(socket: Socket): Peer {
  return {
    send: (json) => void socket.write(json + "\n"),
    buffered: () => socket.writableLength,
    end: () => void socket.end(),
    destroy: () => void socket.destroy(),
    get open() { return !socket.destroyed; },
  };
}

/**
 * Herdr's runtime closes a WebSocket when 8 messages wait unread, as they do while any mod keeps
 * the app's JS thread busy. So the mod ACKs each message as it reads it, and at most WS_WINDOW
 * go unacknowledged; records wait here meanwhile and go out together when a slot frees, in
 * messages of at most MAX_RECORD_BYTES (the runtime's message limit too).
 */
const WS_WINDOW = 4;
const WS_ACK = '{"t":"ack"}';

function wsPeer(ws: WebSocket): Peer & { acked(): void } {
  const waiting: { json: string; bytes: number }[] = [];
  let waitingBytes = 0;
  let unacked = 0;
  let ending = false;
  const pump = (): void => {
    if (ws.readyState !== WebSocket.OPEN) return;
    while (unacked < WS_WINDOW && waiting.length) {
      let n = 0;
      let size = 0;
      for (const r of waiting) {
        const joined = n === 0 ? r.bytes : size + 1 + r.bytes;
        if (n > 0 && joined > MAX_RECORD_BYTES) break;
        size = joined;
        n++;
      }
      const batch = waiting.splice(0, n);
      for (const r of batch) waitingBytes -= r.bytes;
      ws.send(batch.map((r) => r.json).join("\n"));
      unacked++;
    }
    if (ending && !waiting.length) ws.close(1000);
  };
  return {
    send: (json) => {
      const bytes = Buffer.byteLength(json);
      waiting.push({ json, bytes });
      waitingBytes += bytes;
      pump();
    },
    acked: () => {
      if (unacked > 0) unacked--;
      pump();
    },
    buffered: () => waitingBytes + ws.bufferedAmount,
    end: () => {
      ending = true;
      pump();
    },
    destroy: () => ws.terminate(),
    get open() { return ws.readyState === WebSocket.OPEN; },
  };
}

class Client {
  peer: Peer;
  seq = 0;
  ready = false;
  kind = "unknown";
  openChat = false;
  /** The subagent whose conversation this client shows. */
  subagent: string | null = null;
  /** Aborted once the connection has closed. */
  gone = new AbortController();
  /** The chat view's own id (hello `view`), the same when it reconnects. A client that sends none gets one for this connection. */
  view: string = randomUUID();
  /** The `editorText` that this client has. */
  private editorText: string | null = null;
  /** The client asked for deltas (hello `deltas: true`). */
  deltas = false;
  /** Streaming items as this client last got them, to diff against. Cleared on every snapshot. */
  private sent = new Map<string, WireItem>();
  constructor(peer: Peer) {
    this.peer = peer;
  }
  snapshot(snap: ReturnType<Chat["snapshotData"]>, editorText: string | null): void {
    this.sent.clear();
    this.editorText = editorText;
    const state: ClientState = { ...snap.state, editorText };
    this.send({ t: "snapshot", seq: ++this.seq, ...snap, state });
  }
  patch(p: Patch, editorText: string | null): void {
    const state: Partial<ClientState> = editorText === this.editorText ? p.state : { ...p.state, editorText };
    this.editorText = editorText;
    // Another client's `editorText` changed, and nothing else.
    if (!Object.keys(state).length && !p.upsert.length && !p.remove.length) return;
    this.send({ t: "patch", seq: ++this.seq, state, upsert: this.deltas ? this.asDeltas(p.upsert) : p.upsert, remove: p.remove });
    for (const id of p.remove) this.sent.delete(id);
  }
  /** `upsert` for a client that takes deltas: a streaming item it already has goes as what changed. */
  private asDeltas(upsert: WireItem[]): unknown[] {
    return upsert.map((it) => {
      const prev = this.sent.get(it.id);
      if (deltaKind(it)) this.sent.set(it.id, it);
      else this.sent.delete(it.id);
      return prev && prev.kind === it.kind ? makeDelta(prev, it) : it;
    });
  }
  send(rec: Record<string, unknown>): void {
    if (!this.peer.open) return;
    const json = JSON.stringify(rec);
    if (Buffer.byteLength(json) > MAX_RECORD_BYTES) {
      this.peer.send(JSON.stringify({ t: "toast", level: "error", text: "A host record exceeded 8 MiB and was dropped" }));
      return;
    }
    // A client that stops reading is cut off rather than buffered without bound.
    if (this.peer.buffered() > MAX_CLIENT_BUFFER) {
      this.peer.destroy();
      return;
    }
    this.peer.send(json);
  }
}

export class ChatServer implements Sink {
  chat: Chat;
  token: string;
  server: Server;
  wss: WebSocketServer | null = null;
  clients = new Set<Client>();
  log: (msg: string) => void;
  port = 0;
  wsPort = 0;
  /** Who this host is, for the welcome. Read as the host starts: an install may change the files under it later. */
  private host = { pid: process.pid, ...hostBuild(), startedAt: Math.round(performance.timeOrigin) };

  constructor(chat: Chat, token: string, log: (msg: string) => void) {
    this.chat = chat;
    this.token = token;
    this.log = log;
    this.server = createServer((s) => this.acceptTcp(s));
    chat.sinks.push(this);
  }

  async listen(): Promise<{ port: number; wsPort: number }> {
    await new Promise<void>((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = this.server.address();
    this.port = typeof addr === "object" && addr ? addr.port : 0;
    const wss = new WebSocketServer({
      host: "127.0.0.1", port: 0, maxPayload: MAX_RECORD_BYTES, perMessageDeflate: false,
      // A browser sends an Origin; Herdr's runtime and other local clients don't. A web
      // page may open a WebSocket to 127.0.0.1, so it never gets as far as the token.
      verifyClient: (info: { origin?: string }) => !info.origin,
    });
    this.wss = wss;
    await new Promise<void>((resolve, reject) => {
      wss.once("error", reject);
      wss.once("listening", () => resolve());
    });
    wss.on("connection", (ws) => this.acceptWs(ws));
    const waddr = wss.address();
    this.wsPort = typeof waddr === "object" && waddr ? waddr.port : 0;
    return { port: this.port, wsPort: this.wsPort };
  }

  /** Stops listening and ends every client; one that doesn't close its side in 500 ms is cut, so a shutdown never waits on a client. */
  close(): Promise<void> {
    for (const c of this.clients) c.peer.end();
    const cut = setTimeout(() => { for (const c of this.clients) c.peer.destroy(); }, 500);
    const closing = [
      new Promise<void>((r) => this.server.close(() => r())),
      new Promise<void>((r) => (this.wss ? this.wss.close(() => r()) : r())),
    ];
    return Promise.all(closing).then(() => clearTimeout(cut));
  }

  private acceptTcp(socket: Socket): void {
    socket.setNoDelay(true);
    const conn = this.attach(tcpPeer(socket));
    const framer = new LineFramer();
    framer.onOversized = (o) => this.log(`dropped an oversized client record (${o.size} bytes)`);
    framer.onLine = conn.receive;
    socket.on("data", (d) => framer.push(d));
    socket.on("error", () => {});
    socket.on("close", conn.closed);
  }

  private acceptWs(ws: WebSocket): void {
    const peer = wsPeer(ws);
    const conn = this.attach(peer);
    ws.on("message", (data, isBinary) => {
      if (isBinary) return;
      const text = String(data);
      if (text === WS_ACK) peer.acked();
      else conn.receive(text);
    });
    ws.on("error", () => {});
    ws.on("close", conn.closed);
  }

  private attach(peer: Peer): { receive: (json: string) => void; closed: () => void } {
    const client = new Client(peer);
    const timer = setTimeout(() => {
      if (!client.ready) peer.destroy();
    }, HELLO_TIMEOUT_MS);
    let refused = false;
    const receive = (json: string): void => {
      if (refused) return;
      let rec: Record<string, unknown>;
      try {
        rec = JSON.parse(json);
      } catch {
        if (!client.ready) peer.destroy();
        return;
      }
      if (!client.ready) {
        if (rec.t !== "hello" || !tokenMatches(rec.token, this.token)) {
          peer.destroy();
          return;
        }
        clearTimeout(timer);
        const reason = refusal(rec.v);
        if (reason) {
          refused = true;
          peer.send(JSON.stringify({ t: "refused", v: PROTOCOL_VERSION, reason }));
          peer.end();
          return;
        }
        client.ready = true;
        client.kind = String(rec.client ?? "unknown");
        client.deltas = rec.deltas === true;
        client.openChat = client.kind === "mod" && rec.openChat === true;
        if (typeof rec.view === "string" && rec.view) client.view = rec.view;
        // Flush pending changes to the others first: this client starts from the snapshot.
        this.chat.flush();
        this.clients.add(client);
        this.chat.viewConnected(client.view);
        client.send({ t: "welcome", v: PROTOCOL_VERSION, chat: this.chat.opts.chat, host: this.host });
        this.sendSnapshot(client);
        return;
      }
      if (rec.t === "req") void this.request(client, rec);
    };
    const closed = (): void => {
      clearTimeout(timer);
      this.closeSubagent(client);
      client.gone.abort(new Error("The connection closed."));
      if (this.clients.delete(client)) this.chat.viewDisconnected(client.view);
    };
    return { receive, closed };
  }

  /**
   * A new chat in the folder `cwd`, and what asks a chat view to open its tab. Several Macs can show this chat, and only
   * one of them should open the shared tab: the one of `asker`, if it can. With `background`, the person stays in this chat.
   */
  private async newTab(cwd: unknown, asker: Client, background: boolean): Promise<{ chat: string; open: () => void }> {
    if (typeof cwd !== "string" || !cwd.startsWith("/")) throw new Error("The new chat needs an absolute folder path.");
    if (!(await stat(cwd).catch(() => null))?.isDirectory()) throw new Error(`The folder ${cwd} doesn't exist.`);
    const able = (c: Client) => c.openChat && c.peer.open;
    const view = able(asker) ? asker : [...this.clients].find(able);
    if (!view) throw new Error("No chat view is connected that can open a tab. Open this chat in the latest pi-chat.");
    const { stateDir } = this.chat.opts;
    let chat: string;
    do { chat = `c-${randomBytes(4).toString("hex")}`; } while (stateDir && readRegistry(stateDir, chat));
    return { chat, open: () => view.send({ t: "open_chat", chat, cwd, ...(background ? { background } : {}) }) };
  }

  private async openChat(client: Client, rec: Record<string, unknown>) {
    const { stateDir, chat: parent } = this.chat.opts;
    const { cwd, text } = rec;
    if (typeof text !== "string" || !text.trim()) throw new Error("The new chat needs a first message.");
    if (!stateDir) throw new Error("This chat has no state folder.");
    const { chat, open } = await this.newTab(cwd, client, false);
    client.gone.signal.throwIfAborted();
    open();
    return { chat, disposition: await sendFirstMessage(stateDir, chat, text, parent, client.gone.signal) };
  }

  /** Runs a request. Those about what this one client shows or can do are the server's, the others the chat's. */
  private async run(client: Client, op: string, rec: Record<string, unknown>): Promise<unknown> {
    if (op === "open_chat") return this.openChat(client, rec);
    if (op === "open_subagent") return this.openSubagent(client, String(rec.subagent));
    if (op === "close_subagent") return this.closeSubagent(client);
    if (op === "start_proposal") return this.chat.startProposal(String(rec.item ?? ""), client.view, (cwd) => this.newTab(cwd, client, true));
    return this.chat.op(op, rec, client.view);
  }

  private openSubagent(client: Client, id: string): void {
    this.chat.subagents.open(id);
    this.closeSubagent(client);
    client.subagent = id;
    this.sendSubagent(client);
  }

  private closeSubagent(client: Client): void {
    if (client.subagent !== null) this.chat.subagents.close(client.subagent);
    client.subagent = null;
  }

  private sendSubagent(client: Client): void {
    client.send({ t: "subagent", subagent: client.subagent, ...this.chat.subagentData(client.subagent!) });
  }

  private async request(client: Client, rec: Record<string, unknown>): Promise<void> {
    const id = rec.id;
    const op = String(rec.op ?? "");
    try {
      const data = await this.run(client, op, rec);
      // An op's effects reach every client before its result.
      this.chat.flush();
      client.send({ t: "res", id, ok: true, data: data ?? {} });
    } catch (e) {
      this.chat.flush();
      client.send({ t: "res", id, ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  }

  private sendSnapshot(client: Client): void {
    client.snapshot(this.chat.snapshotData(), this.chat.editorTextFor(client.view));
  }

  // Sink
  patch(p: Patch): void {
    for (const c of this.clients) c.patch(p, this.chat.editorTextFor(c.view));
  }
  snapshot(): void {
    const snap = this.chat.snapshotData();
    for (const c of this.clients) c.snapshot(snap, this.chat.editorTextFor(c.view));
  }
  subagentPatch(id: string, p: { state: Partial<SubagentState>; upsert: WireItem[] }): void {
    for (const c of this.clients) if (c.subagent === id) c.send({ t: "subagent_patch", subagent: id, ...p, remove: [] });
  }
  subagentSnapshot(id: string): void {
    for (const c of this.clients) if (c.subagent === id) this.sendSubagent(c);
  }
  toast(level: "info" | "warning" | "error", text: string): void {
    for (const c of this.clients) c.send({ t: "toast", level, text });
  }
  bye(reason: string): void {
    for (const c of this.clients) {
      c.send({ t: "bye", reason });
      c.peer.end();
    }
  }
}
