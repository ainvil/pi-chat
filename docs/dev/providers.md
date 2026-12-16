# The interface between the host and its agent

The host's core doesn't know which agent it runs.
It talks to the agent through `ProviderAdapter` in [`host/providers/types.ts`](../../host/providers/types.ts).
Pi is the only agent here, and its adapter is in `host/providers/pi/`.

We keep this interface although it has only one adapter.
The original, herdr-chat, has the same split between its core and its adapters.
As long as we keep the split, git can match herdr-chat's fixes to our files.
So code that only Pi needs belongs in `host/providers/pi/`, and the core and the chat view read `state.capabilities` instead of assuming what the agent can do.

## What an adapter does

- It starts the agent's process and talks to it.
- It turns the agent's records into `NormalizedEvent`s.
- It carries out the core's commands.

The core does the rest: the timeline, code highlighting and diagrams, images on disk, the queue, the registry, the session lock, the status for Herdr (OSC 7501), `hc send` and the built-in slash commands.

The comments in `types.ts` describe the events and the commands.
This is an overview:

| Events (adapter → core) | Names |
|---|---|
| Run | `run_started`, `run_settled`, `run_cause`, `turn_end`, `queue_changed`, `heartbeat` |
| Messages | `user_message`, `custom`, `assistant_start`, `assistant_block_start`, `assistant_delta`, `assistant_block_end`, `assistant_end` |
| Tools | `tool_call_start`, `tool_call_delta`, `tool_call`, `tool_started`, `tool_progress`, `tool_ended` |
| Dialogs of extensions | `ask` |
| Text around the chat | `status`, `widget`, `title`, `editor_text`, `notice` |
| Session | `session`, `model`, `thinking`, `capabilities`, `version`, `compaction`, `retry` |
| Process | `exited` |

| Commands (core → adapter) | Names |
|---|---|
| Process | `start`, `watchRun`, `dispose`, `kill` |
| Messages | `prompt`, `clearQueue`, `canRemoveQueued`, `removeQueued`, `abort`, `answer` |
| Questions to the agent | `history`, `sessions`, `listModels`, `commands`, `usage`, `forkPoints` |
| Settings and sessions | `setModel`, `setThinking`, `compact`, `newSession`, `switchSession`, `setName`, `fork` |
| The agent's own terminal UI | `tuiCommand`, `utilityCommand`, `tuiCommands`, `tuiInput` |

The adapter also maps its tools' names to the kinds of tool cards that the chat view draws (`tools`, read by `host/tools.ts`).

## What is special about Pi

- **Approvals:** Pi has none. An extension can ask with a dialog, which the chat shows.
- **Follow-ups:** Pi has its own queue for them, but the host holds them itself and sends one per run (protocol.md v3.2).
- **Steers:** Pi has no ids for messages. The adapter relies on their order to match Pi's echoes with the messages that it sent.
- **Sessions:** Pi doesn't lock its session files. The host writes a lock next to the file, and the extension `extension/herdr-chat-lock.ts` makes Pi's TUI respect it.
- **`/tui`:** the same extension writes down which session the TUI is on, so the chat continues on that one when the TUI ends.
- **Cost and context:** Pi reports both.
