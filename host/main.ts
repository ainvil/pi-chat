#!/usr/bin/env node
// herdr-chat-host: serve | inspect | send | op | build
import { randomBytes } from "node:crypto";
import { appendFileSync, mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { homedir } from "node:os";
import { Chat } from "./chat.ts";
import { Attachments } from "./attachments.ts";
import { ChatServer } from "./server.ts";
import { Terminal } from "./terminal.ts";
import { writeRegistry, readRegistry } from "./registry.ts";
import { claimChat } from "./claim.ts";
import type { RegistryEntry } from "./registry.ts";
import { ChatClient, parseWait } from "./client.ts";
import { PiAdapter } from "./providers/pi/adapter.ts";
import { parseArgs } from "./args.ts";
import type { Args } from "./args.ts";
import { PaneWatch } from "./panewatch.ts";
import { hostBuild } from "./build.ts";
import { PullRequestWatch } from "./pullrequest.ts";
import { resumeCommand, resumeReport, takeToken } from "./resume.ts";

const USAGE = `herdr-chat-host serve   --chat <id> --cwd <dir> --state-dir <dir> [--session <file>] [--app-home <dir>] [--pi <cmd>] [-- <pi args>]
  (--app-home: the Herdr app's home; once its chat's pane is gone, the host asks that app to close its hidden pane and exits.
   Without it, as on a server, the host only exits. Either way only in a terminal with its chat's label pi-chat.chat)
  (--pi <cmd> or HERDR_CHAT_PI picks the pi binary)
herdr-chat-host inspect --chat <id> --state-dir <dir> [--wait 'phase=idle,items>=3'] [--timeout <s>]
  (inspect/send/op wait up to --timeout seconds, default 10 s for connecting and 30 s for --wait, for a starting host)
herdr-chat-host send    --chat <id> --state-dir <dir> [--mode auto|steer|followUp] [--image <path>]... <text>
herdr-chat-host op      --chat <id> --state-dir <dir> <op> ['<json args>']
herdr-chat-host build
  (this host's {version, build} as JSON: the install records it, so a chat can tell a host older than the install)`;

/** serve's exit when another live host has the chat (claim.ts). */
const EXIT_CHAT_TAKEN = 3;

/** Adds a line to the chat's log, once serve has opened it. */
let log = (_msg: string): void => {};

function die(msg: string): never {
  process.stderr.write(`herdr-chat-host: ${msg}\n`);
  process.exit(2);
}

function defaultStateDir(): string {
  return join(homedir(), ".local", "state", "pi-chat");
}

async function serve(a: Args): Promise<void> {
  const resumeToken = takeToken(); // before the host starts anything
  const chatId = a.flags.get("chat")?.[0] ?? die("serve needs --chat");
  if (!/^[\w.-]+$/.test(chatId)) die("--chat must be [A-Za-z0-9_.-]");
  const cwd = resolve(a.flags.get("cwd")?.[0] ?? process.cwd());
  const stateDir = resolve(a.flags.get("state-dir")?.[0] ?? defaultStateDir());
  const sessionArg = a.flags.get("session")?.[0];
  const session = sessionArg ? resolve(sessionArg) : null;
  const terminalId = process.env.HC_TERMINAL_ID ?? null;
  const logDir = join(stateDir, "logs");
  mkdirSync(logDir, { recursive: true, mode: 0o700 });
  const logFile = join(logDir, `${chatId}.log`);
  log = (msg) => {
    try {
      appendFileSync(logFile, `${new Date().toISOString()} ${msg}\n`);
    } catch {}
  };
  const previous = readRegistry(stateDir, chatId);
  // One host per chat (claim.ts): before the registry, the chat's files or the agent.
  const claimed = claimChat(stateDir, chatId, terminalId);
  if (!claimed.ok) {
    const h = claimed.holder;
    const msg = `chat ${chatId} already has a host (pid ${h.pid}${h.terminal ? `, terminal ${h.terminal}` : ""}): not starting a second one`;
    log(`refused: ${msg} (pid=${process.pid}${terminalId ? ` terminal=${terminalId}` : ""})`);
    process.stderr.write(`herdr-chat-host: ${msg}\n`);
    process.exit(EXIT_CHAT_TAKEN);
  }
  if (claimed.tookOver) log(`took over the claim of a host that died (pid ${claimed.tookOver.pid})`);
  const command = a.flags.get("pi")?.[0] || process.env.HERDR_CHAT_PI || "pi";
  const token = randomBytes(32).toString("hex");
  const adapter = new PiAdapter({ cwd, command, args: a.after, registry: { chat: chatId, stateDir } });
  log(`serve chat=${chatId} cwd=${cwd} session=${session ?? "-"} cmd=${command} pid=${process.pid}`);

  // Images saved by an earlier run of this chat belong to items that no longer exist.
  rmSync(join(stateDir, "images", chatId), { recursive: true, force: true });
  const sessionFile = session ?? previous?.sessionFile ?? null;
  // A chat that starts on another session than its last host had shows another conversation.
  const pullRequest = sessionFile === previous?.sessionFile ? previous?.pullRequest ?? null : null;
  const interrupted = sessionFile === previous?.sessionFile && previous?.working === true;
  let entry: RegistryEntry = {
    v: 1, chat: chatId, pid: process.pid, port: null, wsPort: null, token, cwd,
    sessionFile, terminal: terminalId, agentVersion: null, release: hostBuild().release, lastMessageAt: 0, pullRequest, working: false,
  };
  // Only the chat's claim holder writes the registry: none after the claim is released.
  let holding = true;
  const save = (patch: Partial<RegistryEntry>) => {
    entry = { ...entry, ...patch };
    if (!holding) return;
    try {
      writeRegistry(stateDir, entry);
    } catch (e) {
      log(`registry write failed: ${e}`);
    }
  };
  // The claim goes last on the way out: the next host of this chat may start as soon as it does.
  const release = () => {
    holding = false;
    claimed.release();
  };

  let shuttingDown = false;
  let registryCheck: NodeJS.Timeout | undefined;
  const attachments = new Attachments(join(stateDir, "attachments", chatId));
  const term = new Terminal(process.stdout, process.stdin);
  term.pullRequest(pullRequest?.state ?? null);
  const pullRequests = new PullRequestWatch({
    home: cwd, last: pullRequest, command: process.env.HERDR_CHAT_GH || "gh", log,
    ...(Number(process.env.HERDR_CHAT_PR_POLL_MS) > 0 ? { pollMs: Number(process.env.HERDR_CHAT_PR_POLL_MS) } : {}),
    onChange: (p) => {
      save({ pullRequest: p });
      term.pullRequest(p?.state ?? null);
    },
  });
  const chat = new Chat({
    chat: chatId, cwd, session, adapter, log,
    imageDir: join(stateDir, "images", chatId),
    attachments,
    stateDir,
    hcCommand: process.env.HERDR_CHAT_HC || "hc",
    ...(Number(process.env.HERDR_CHAT_HANDOFF_POLL_MS) > 0 ? { handoffPollMs: Number(process.env.HERDR_CHAT_HANDOFF_POLL_MS) } : {}),
    ...(Number(process.env.HERDR_CHAT_HANDOFF_GRACE_MS) >= 0 && process.env.HERDR_CHAT_HANDOFF_GRACE_MS ? { handoffGraceMs: Number(process.env.HERDR_CHAT_HANDOFF_GRACE_MS) } : {}),
    onSessionFile: (f) => {
      if (!f || f === entry.sessionFile) return;
      const other = entry.sessionFile !== null; // else the first session of a new chat
      save({ sessionFile: f });
      if (other) pullRequests.forget();
    },
    onBranch: (dir, git) => pullRequests.look(dir, git),
    onVersion: (v) => save({ agentVersion: v }),
    onOwnMessage: () => save({ lastMessageAt: Date.now() }),
    onShutdown: () => void exit(0),
  });
  const server = new ChatServer(chat, token, log);
  chat.onTerminalState = (s, m) => term.status(s, m);
  chat.sinks.push({
    patch: (p) => {
      // Not on the way out: a run that the host's end cuts off stays in the registry, for the next host.
      const working = p.state.phase === undefined ? entry.working : p.state.phase === "working" || p.state.phase === "compacting";
      if (working !== entry.working && !shuttingDown) save({ working });
      term.observe(p.upsert);
      term.title(chat.chatTitle());
    },
    snapshot: () => {
      term.reset();
      term.observe(chat.timeline.items);
      term.title(chat.chatTitle());
    },
    toast: (level, text) => term.line(`${level === "info" ? "·" : "!"} ${text}`),
    bye: () => {},
  });
  term.onSubmit = (text, from) => {
    chat.send({ text, source: "external", ...(from ? { from } : {}) }).catch((e) => term.line(`! ${e instanceof Error ? e.message : e}`));
  };
  term.onAbort = () => void chat.abort();

  // Its chat's pane closed: its own hidden pane (and the tab) closes, then it exits (panewatch.ts).
  // Only then is the chat closed: any other end (a restart, its kill, a take-over) leaves a composer
  // that still holds the attachments.
  const appHome = a.flags.get("app-home")?.[0];
  // A host on a server has no --app-home, and watches too: the core it runs in holds the server's layout document.
  const watch = terminalId
    ? new PaneWatch({ chat: chatId, terminal: terminalId, appHome: appHome ? resolve(appHome) : null,
        hc: process.env.HERDR_CHAT_HC || "hc", log, onGone: () => {
          attachments.clear();
          void exit(0);
        } })
    : null;
  const exit = async (code: number) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log("shutting down");
    watch?.stop();
    pullRequests.stop();
    clearInterval(registryCheck);
    try {
      await chat.stopAgent();
    } catch {}
    chat.releaseLock();
    // Cleared only while the registry names this host: a second host of the chat may have
    // written it since, and the chat (connected to that one) must keep finding it.
    if (readRegistry(stateDir, chatId)?.pid === process.pid) save({ pid: null, port: null, wsPort: null });
    release();
    term.status("idle");
    term.close();
    await server.close().catch(() => {});
    process.exit(code);
  };
  for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(sig, () => void exit(0));
  process.on("exit", () => {
    chat.killAgent();
    release();
  });
  process.on("uncaughtException", (e) => {
    log(`uncaught: ${e?.stack ?? e}`);
  });
  process.on("unhandledRejection", (e) => {
    log(`unhandled rejection: ${(e as Error)?.stack ?? e}`);
  });

  save(await server.listen());
  // The claim says who the chat's host is; the registry is how clients find it, so it must agree.
  // Anything else that wrote it (a second host of the chat) or removed it would leave this host
  // serving a chat nobody can reach, and the mod starting hosts that refuse.
  registryCheck = setInterval(() => {
    if (shuttingDown || readRegistry(stateDir, chatId)?.token === entry.token) return;
    log("the registry didn't name this host: written back");
    save({});
  }, Number(process.env.HERDR_CHAT_REGISTRY_CHECK_MS) || 2000);
  registryCheck.unref();
  term.line(`herdr-chat-host · chat ${chatId} · ${cwd}`);
  term.status("idle");
  term.title(chat.chatTitle());
  term.start();
  watch?.start();
  chat.start(entry.sessionFile);
  if (interrupted) chat.notice("warning", "The chat's host ended while Pi was working, so the run was interrupted. Send a message to go on.");
  const resume = resumeToken ? resumeCommand(process.argv.slice(2)) : null;
  if (resumeToken && resume) {
    const report = resumeReport(resume, process.cwd(), { pid: process.pid, token: resumeToken, now: Date.now() });
    if (report) process.stdout.write(report);
    else log("herdr-core can't start this host again after a restart: its command is too long or has a control character");
  }
}

async function withClient<T>(a: Args, fn: (c: ChatClient) => Promise<T>): Promise<T> {
  const chatId = a.flags.get("chat")?.[0] ?? die("needs --chat");
  const stateDir = resolve(a.flags.get("state-dir")?.[0] ?? defaultStateDir());
  // The host may still be starting: wait for its registry entry and a welcome.
  const timeoutMs = Number(a.flags.get("timeout")?.[0] ?? "10") * 1000;
  const c = await ChatClient.waitForHost(stateDir, chatId, timeoutMs);
  try {
    return await fn(c);
  } finally {
    c.close();
  }
}

async function main(): Promise<void> {
  const a = parseArgs(process.argv.slice(2));
  switch (a.cmd) {
    case "serve":
      return serve(a);
    case "build":
      process.stdout.write(JSON.stringify(hostBuild()) + "\n");
      return;
    case "inspect": {
      const startedAt = Date.now();
      return withClient(a, async (c) => {
        const spec = a.flags.get("wait")?.[0];
        if (spec) {
          const timeout = Number(a.flags.get("timeout")?.[0] ?? "30") * 1000 - (Date.now() - startedAt);
          await c.waitFor(parseWait(spec), timeout, spec).catch((e) => {
            process.stdout.write(JSON.stringify({ state: c.state, items: c.items, hasOlder: c.hasOlder }, null, 2) + "\n");
            die(e.message);
          });
        }
        process.stdout.write(JSON.stringify({ state: c.state, items: c.items, hasOlder: c.hasOlder }, null, 2) + "\n");
      });
    }
    case "send":
      return withClient(a, async (c) => {
        const text = a.rest.join(" ");
        const data = await c.req("send", { text, mode: a.flags.get("mode")?.[0] ?? "auto", images: a.flags.get("image") ?? [] });
        process.stdout.write(JSON.stringify(data) + "\n");
      });
    case "op":
      return withClient(a, async (c) => {
        const [op, json] = a.rest;
        if (!op) die("op needs a name");
        const data = await c.req(op, json ? JSON.parse(json) : {}, 120_000);
        process.stdout.write(JSON.stringify(data, null, 2) + "\n");
      });
    default:
      process.stdout.write(USAGE + "\n");
      process.exit(a.cmd === "help" || a.cmd === "--help" ? 0 : 2);
  }
}

main().catch((e) => {
  log(`failed to start: ${e?.stack ?? e}`);
  die(e instanceof Error ? e.message : String(e));
});
