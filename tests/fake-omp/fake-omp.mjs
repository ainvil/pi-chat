#!/usr/bin/env node
// A fake `omp acp` (oh-my-pi's ACP mode) for the host tests and the box: JSON-RPC 2.0 on stdio, with the frames
// that set omp apart from agy (omp's packages/coding-agent/src/modes/acp/acp-agent.ts):
// - config options with omp's ids: `mode`, `model`, and `thinking` (category thought_level); any other configId
//   is refused as omp refuses it ("Unknown ACP config option: thought_level");
// - `available_commands_update` 50 ms after session/new answers (omp's ACP_BOOTSTRAP_RACE_GUARD_MS), not with it;
// - `usage_update` at a turn's end with the session's spend, `cost: {amount, currency}`;
// - its session a JSONL file, <agent dir>/sessions/<folder>/<time>_<id>.jsonl, written at session/new (omp's
//   ensureOnDisk there keeps it resumable).
// Prompts: "ECHO: x" answers "ok: x"; anything else streams a thought, a bash tool card and "Hello from omp".
// It speaks ACP whatever its arguments (as fake-agy): a stand-in `omp` may pass `acp` on or not.
import readline from "node:readline";
import { mkdirSync, appendFileSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\n");
const update = (sessionId, u) => send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: u } });
const reply = (id, result) => send({ jsonrpc: "2.0", id, result });
const fail = (id, message) => send({ jsonrpc: "2.0", id, error: { code: -32603, message } });

const agentDir = process.env.PI_CODING_AGENT_DIR || join(process.env.HOME || homedir(), ".omp", "agent");
const sessionsDir = join(agentDir, "sessions");
const MODELS = [
  { value: "anthropic/claude-opus-5-5", name: "Claude Opus 5.5" },
  { value: "openai/gpt-5.6-sol", name: "GPT 5.6 Sol" },
];
const THINKING = ["off", "auto", "low", "medium", "high"];
const MODES = [
  { id: "default", name: "Default", description: "Standard ACP headless mode" },
  { id: "plan", name: "Plan", description: "Plan mode" },
];

let model = MODELS[0].value;
let thinking = "medium";
let mode = "default";
let session = null; // {id, cwd, file|null, cost}
let seq = 0;

function configOptions() {
  return [
    { id: "mode", name: "Mode", category: "mode", type: "select", currentValue: mode, options: MODES.map((m) => ({ value: m.id, name: m.name })) },
    { id: "model", name: "Model", category: "model", type: "select", currentValue: model, options: MODELS },
    { id: "thinking", name: "Thinking", category: "thought_level", type: "select", currentValue: thinking, options: THINKING.map((v) => ({ value: v, name: v })) },
  ];
}
const modes = () => ({ currentModeId: mode, availableModes: MODES });

const folderOf = (cwd) => `-${cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}`;
function writeHeader() {
  const dir = join(sessionsDir, folderOf(session.cwd));
  mkdirSync(dir, { recursive: true });
  session.file = join(dir, `${new Date().toISOString().replace(/[:.]/g, "-")}_${session.id}.jsonl`);
  appendFileSync(session.file, JSON.stringify({ type: "session", version: 3, id: session.id, timestamp: new Date().toISOString(), cwd: session.cwd }) + "\n");
}
const writeEntry = (entry) => appendFileSync(session.file, JSON.stringify(entry) + "\n");

function stored() {
  const out = [];
  let folders = [];
  try { folders = readdirSync(sessionsDir); } catch {}
  for (const f of folders) {
    for (const n of readdirSync(join(sessionsDir, f))) {
      const m = /^[^_]+_([^_]+)\.jsonl$/.exec(n);
      if (!m) continue;
      const lines = readFileSync(join(sessionsDir, f, n), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
      out.push({ id: m[1], file: join(sessionsDir, f, n), cwd: lines[0]?.cwd, entries: lines.slice(1) });
    }
  }
  return out;
}

function bootstrap(id) {
  // omp's race guard: the client knows the session id before the first notification.
  setTimeout(() => {
    update(id, {
      sessionUpdate: "available_commands_update",
      availableCommands: [
        { name: "usage", description: "Show usage and spend" },
        { name: "plan", description: "Toggle plan mode" },
        { name: "handoff", description: "Hand the session to a new one" },
      ],
    });
  }, 50);
}

function endOfTurn(id) {
  session.cost += 0.0125;
  update(id, { sessionUpdate: "usage_update", size: 200000, used: 1800, cost: { amount: session.cost, currency: "USD" } });
}

const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (!msg.method) return;
  const p = msg.params ?? {};
  switch (msg.method) {
    case "initialize":
      return reply(msg.id, {
        protocolVersion: 1,
        agentInfo: { name: "omp", title: "omp", version: "19.3.0-fake" },
        agentCapabilities: { loadSession: true, promptCapabilities: { image: true, embeddedContext: true }, sessionCapabilities: { list: {}, fork: {}, resume: {}, close: {} } },
        _meta: { steering: { supported: true } },
      });
    case "session/new": {
      const id = `019a${String(++seq).padStart(4, "0")}-fake-omp`;
      session = { id, cwd: p.cwd, file: null, cost: 0 };
      writeHeader();
      reply(msg.id, { sessionId: id, configOptions: configOptions(), modes: modes() });
      return bootstrap(id);
    }
    case "session/list":
      return reply(msg.id, {
        sessions: stored().filter((s) => !p.cwd || s.cwd === p.cwd).map((s) => ({
          sessionId: s.id, cwd: s.cwd, title: s.entries.find((e) => e.role === "user")?.text ?? null, updatedAt: new Date().toISOString(),
        })),
      });
    case "session/load": {
      const s = stored().find((x) => x.id === p.sessionId);
      if (!s) return fail(msg.id, `ACP session not found: ${p.sessionId}`);
      session = { id: s.id, cwd: s.cwd, file: s.file, cost: 0 };
      for (const e of s.entries) {
        update(s.id, { sessionUpdate: e.role === "user" ? "user_message_chunk" : "agent_message_chunk", content: { type: "text", text: e.text } });
      }
      reply(msg.id, { configOptions: configOptions(), modes: modes() });
      return bootstrap(s.id);
    }
    case "session/set_config_option": {
      if (p.configId === "mode") mode = p.value;
      else if (p.configId === "model") model = p.value;
      else if (p.configId === "thinking") thinking = p.value;
      else return fail(msg.id, `Unknown ACP config option: ${p.configId}`);
      update(p.sessionId, { sessionUpdate: "config_option_update", configOptions: configOptions() });
      return reply(msg.id, { configOptions: configOptions() });
    }
    case "session/set_mode":
      mode = p.modeId;
      update(p.sessionId, { sessionUpdate: "current_mode_update", currentModeId: mode });
      return reply(msg.id, {});
    case "session/cancel":
      return;
    case "session/prompt": {
      const id = p.sessionId;
      const text = (p.prompt ?? []).find((b) => b.type === "text")?.text ?? "";
      writeEntry({ role: "user", text });
      let answer;
      if (text.startsWith("ECHO:")) {
        answer = `ok: ${text.slice(5).trim()}`;
      } else {
        update(id, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Checking the repo." } });
        update(id, { sessionUpdate: "tool_call", toolCallId: "call_1", name: "bash", title: "ls", kind: "execute", status: "in_progress", rawInput: { command: "ls" } });
        update(id, { sessionUpdate: "tool_call_update", toolCallId: "call_1", status: "completed", content: [{ type: "content", content: { type: "text", text: "README.md\nsrc\n" } }] });
        answer = "Hello from omp";
      }
      update(id, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: answer } });
      writeEntry({ role: "assistant", text: answer });
      endOfTurn(id);
      return reply(msg.id, { stopReason: "end_turn", usage: { inputTokens: 1200, outputTokens: 60, totalTokens: 1260 } });
    }
    default:
      if (msg.id !== undefined) send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } });
  }
});
