# The adapter for Pi

The host has a core and an adapter.
Only the adapter, `PiAdapter` in `host/providers/pi/adapter.ts`, talks to Pi.
The core and the adapter share the types in [`host/providers/types.ts`](../../host/providers/types.ts).

Herdr-chat has the same split, with one adapter for each agent that it can run, such as Claude Code or Codex.
We run only Pi, but we keep the split and the folder's name, so that git can match herdr-chat's fixes to our files.
So code that depends on Pi's protocol or on the format of its files belongs in `host/providers/pi/`.

## What the adapter does

- It starts Pi's process and talks to it.
- It turns Pi's records into `NormalizedEvent`s.
- It carries out the core's commands.

The core does the rest: the timeline, code highlighting and diagrams, images on disk, the queue, the registry, the session lock, the status for Herdr (OSC 7501), `hc send` and the built-in slash commands.

The comments in `types.ts` describe the events, and most commands have a comment in `adapter.ts`.
This is an overview:

| Events (adapter → core) | Names |
|---|---|
| Run | `run_started`, `run_settled`, `run_cause`, `turn_end`, `queue_changed`, `heartbeat` |
| Messages | `user_message`, `custom`, `assistant_start`, `assistant_block_start`, `assistant_delta`, `assistant_block_end`, `assistant_end` |
| Tools | `tool_call_start`, `tool_call_delta`, `tool_call`, `tool_started`, `tool_progress`, `tool_ended` |
| Dialogs of extensions | `ask` |
| Text around the chat | `status`, `widget`, `title`, `extension_ui_cleared`, `editor_text`, `notice` |
| Session | `session`, `model`, `thinking_levels`, `thinking`, `version`, `compaction`, `retry` |
| Process | `exited` |

| Commands (core → adapter) | Names |
|---|---|
| Process | `start`, `watchRun`, `dispose`, `kill` |
| Messages | `prompt`, `clearQueue`, `canRemoveQueued`, `removeQueued`, `abort`, `answer` |
| Questions to Pi | `history`, `follow`, `sessions`, `listModels`, `commands`, `usage`, `forkPoints` |
| Settings and sessions | `setModel`, `setThinking`, `compact`, `newSession`, `switchSession`, `setName`, `fork` |
| Pi's own terminal UI | `tuiCommand`, `utilityCommand`, `tuiCommands` |

The table `PI_TOOLS` in `host/providers/pi/tools.ts` maps the names of Pi's tools to the kinds of tool cards that the chat view draws.

## What to know about Pi

- **Approvals:** Pi has none. An extension can ask with a dialog, which the chat shows.
- **Follow-ups:** Pi has its own queue for them, but the host holds them itself and sends one per run (protocol.md v3.2).
- **Steers:** Pi has no ids for messages. The adapter relies on their order to match Pi's echoes with the messages that it sent.
- **Thinking levels:** each model has its own. Pi doesn't list them in its state, so the adapter asks for both together. Asked for a level that the model lacks, Pi uses another one and reports no error, so the adapter refuses such a level itself.
- **Sessions:** Pi doesn't lock its session files. The host writes a lock next to the file, and the extension `extension/herdr-chat-lock.ts` makes Pi's TUI write and respect the same lock.
- **`/tui`:** the same extension writes down which session the TUI is on, so the chat continues on that one when the TUI ends.
- **Extensions:** when Pi changes its session, it ends the old session's extensions and starts the new session's before it answers.
  In RPC mode, it doesn't say that the old ones' statuses, widgets, title and open dialogs have to go, so the adapter clears them.
- **Cost and context:** Pi reports both.
- **Subagents, workflows and background processes:** Pi has none of them.
  The extension `@tintinweb/pi-subagents` adds subagents and workflows, and `@aliou/pi-processes` adds background processes.
  Both have panels for them in Pi's TUI.
  In RPC mode, Pi drops such panels.
  So the extension `extension/pi-chat-subagents-processes.ts` asks these two extensions for their lists, and sends the chat what is running, and which subagents wait or failed, as plain text.
- **A subagent's conversation:** the subagent is a session of its own inside Pi's process, and RPC mode doesn't pass its messages on.
  So the extension also sends the id and the session file of each subagent, and the host reads that file (`follow` in the adapter, `host/subagents.ts`).
  The extension sends them as JSON with `setStatus`, under the key `pi-chat-subagents`, in place of the subagents' widget.
  It does so only if the host has set `PI_CHAT_SUBAGENTS=1` for its Pi, because herdr-chat's host would show the JSON as a status.
  The adapter passes that status on as a `widget` event with `subagents`.
- **The next prompt:** Pi doesn't suggest one.
  The extension `extension/pi-chat-suggestions.ts` asks a model for it after a run, and sends it with `setStatus`, under the key `pi-chat-suggestion`.
  The adapter passes a status with that key on as a `suggestion` event, and not as a status.
- **The closing question:** the host starts Pi with the extension `extension/ask-closing-question.ts`, whose tool `ask_closing_question` returns the question, its answers and the one that closes the chat in the `details` of its result.
  The adapter puts them on the `tool_ended` event as `closingQuestion`, both for a live call and for one in the session's history.
