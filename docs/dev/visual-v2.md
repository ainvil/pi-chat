# Visual pass (v2)

The user's direction after trying v1: it works, now make the chat **look and
feel** like a first-class chat app. This spec is the target. The protocol
additions it needs are in `protocol.md` (marked v2).

References studied, for *patterns* rather than code; from clones of each
repo at the commits in [`research/sources/COMMITS.txt`](research/sources/COMMITS.txt):
- T3 Code `apps/web/src/components/chat/`: `ComposerFooterControls.tsx`, `ContextWindowMeter.tsx`, `ProviderModelPicker.tsx`, `MessagesTimeline.tsx`, `TimelineWorkGroupRows.tsx`, `MessageCopyButton.tsx`, `markdownStreamBlocks.ts`.
- Orca `src/renderer/src/components/native-chat/`: `NativeChatMessageList*`, `native-chat-transcript-work-runs.ts`, `NativeChatReasoningRow.tsx`, `NativeChatDiffCard.tsx`, `NativeChatMarkdown.tsx`, `NativeChatModelCombobox.tsx`.
- Paseo `packages/app/src/agent-stream/`: `view.tsx`, `turn-footer.tsx`, `turn-collapse/`, and `styles/theme.ts` (`DEFAULT_CONTENT_MAX_WIDTH = 820`).

## 1. Composer owns the controls

Every major app puts the session controls at the bottom with the input. The
composer becomes a single rounded card. Its border keeps its color while the person types, and its send button is round:

```
┌──────────────────────────────────────────────────────────────────┐
│ Message Pi…                                                        │  textarea (grows 1–10 rows)
│ [▣ ✕] [▣ ✕]                                                        │  image chips
│ ◆ Claude Opus 5.5 ▾   ✦ high ▾   ◔ 23%   $0.42      ⋯ status   ⏎ │  footer row
└──────────────────────────────────────────────────────────────────┘
```

- **Left:** the model chip (picker), the thinking chip (picker), and the context meter: a small ring or bar with the %. The tooltip gives tokens/window and the session cost (settings.json `"cost": false` hides it).
- **Right:** extension status (see 4), then the primary button: send, or ■ stop while working.
- **The header goes away.** The chat title lives in the Herdr tab. The TUI and Transcript actions move into a small `⋯` menu in the composer footer (or a subtle top-right overlay icon). Herdr already draws a pane header.
- **Image chips:** a pasted or dropped image shows as a 64×48 thumbnail with a ✕ in its corner. The box is fixed, so the composer keeps its height while the image loads, and shows the chat's spinner (`util.js` `spinner`, as a running tool card), with the tooltip "Attaching…", until the host has the file: a dropped image until the host has copied it, a pasted one from the paste key until the host has saved the clipboard's image, which takes seconds for a large screenshot. Enter while a pasted image is still being saved, or while any file is on its way to the chat's server, doesn't send: the hint line shows "Attaching the image…" (or "Copying notes.txt to box…") and the message stays as typed. Hovering shows the dropped file's name, or "Pasted image" for a paste (the host's saved file has a made-up name); a click enlarges it in the viewer. The thumbnail is the same as a sent message's (`util.js` `thumbnail`), from the chat's copy of the file (protocol.md "Attachments"). A file the app can't show (an older host) is a chip with an image icon and the file name (`util.js` `fileChip`, as on a sent message). A file the host refuses makes no chip: the hint line shows why.
- **Queue and steer chips** sit just above the composer card, inside the same column.
- **The hint line** ("Enter sends…") shows only while the composer is empty and focused. It is dim, 11 px.

## 2. A centered content column

- Timeline, dialogs, queue strip and composer share one column: `columnWidth` (720 px by default), centered, 24 px side padding. Below ~600 px it shrinks to the pane width with 12 px padding.
- Assistant prose and code fill the column. User messages are right-aligned bubbles, at most 85% of the column.
- The minimap (`minimap.js`) stays at the pane's right edge, not the column's, in the side padding, so it never covers text.
  It takes the place of a scrollbar.
  - It has one mark per turn (protocol.md `turns`), the oldest at the top.
    The mark of the turn at the top of the pane is bright, or the newest turn's while the chat follows the conversation.
  - Without room for a mark per turn, neighbouring turns share one.
    The pointer still reaches each turn.
  - While the pointer is on it, the marks are wider and brighter, and a card shows the prompt and the reply of one turn.
    The wheel steps that preview by one turn.
  - A click goes to the previewed turn.
    A drag goes through the turns as the pointer moves.
  - It is hidden while the whole conversation fits in the pane, or has no prompt.

## 3. Rich content: code, mermaid, diffs, output

- **No frames:** empty space separates the parts of the timeline, not borders.
  Code, output, diagrams, reports, dialogs and the lists above the composer sit on a soft background without a border: the text color at 3.5 % (`util.js` `soft`), and at 3 % for the composer, which keeps its border.
  The steer and follow-up lanes keep the tint of their color.
- **Tool calls** are plain lines, without a frame or a background.
  The output opens below the line, on the soft background, from where the line's title starts.
  - The names of files and commands are grey, so that the answer is the brightest text.
  - A finished call or group has no status icon: only a running one (a spinner) and a failed one (✗) do.
    A failed call's own icon and its name are red.
- **Code blocks** are boxes on the soft background:
  - a top strip with the language label and a copy button (✓ for 1.5 s after copying);
  - a monospace body in `settings().font_family`, **syntax highlighted**, horizontal overflow scrollable or wrapped;
  - a cap of 30 lines collapsed, with "Show all N lines".

  The host splits assistant text into blocks and highlights code into spans
  (`syn:<token>` colors). The mod maps those tokens to theme colors:

  | Token | Color |
  |---|---|
  | keyword | `ansi5` |
  | string | `ansi2` |
  | number, literal | `ansi3` |
  | function, title | `ansi4` |
  | type, class | `ansi6` |
  | comment | `dim`, italic |
  | variable, attr, property | `foreground` |
  | meta, tag | `ansi1` |
  | punctuation, operator | `muted` |

  Prose stays in `TextView.markdown`.
- **Mermaid:** a closed ```` ```mermaid ```` block renders as a diagram image (host SVG) with a "Show source" toggle and a click to enlarge (overlay window). If the SVG fails, the host's ASCII box art in monospace takes its place. While the fence is still streaming, show the source as a code block.
- **Diffs (edit tool):** line-number gutter, +/− tints, syntax highlighting inside lines, hunk headers dim. Collapsed cards show `Edit src/x.ts  +3 −1`.
- **read tool:** the expanded card shows the file excerpt highlighted by extension, with line numbers.
- **bash:** the command in mono with a `$` prompt. Output keeps its **ANSI colors** (host spans), with the exit code as a chip, red when non-zero.
- **Images:** inline thumbnails with rounded corners at the image's aspect ratio, within 320 × 320 px and 60 % of the column, never enlarged (the host sends each size: protocol.md v3.7), click to enlarge.

## 4. Extension status: generic and quiet

We can show only what any extension sends through Pi's standard UI API:
`setStatus` (short keyed text), `setWidget` (keyed text lines), `notify`,
`setTitle`, and the four dialogs. TUI-only APIs (`ctx.ui.custom()`,
`setFooter`, `setHeader`, custom editors) don't exist over RPC, for any app.
So the design is **extension-agnostic**: no per-extension code. It is
keyed, ANSI-to-theme, compact, and never in the way.

- **Statuses** are small dim chips at the right of the composer footer, in key order. Each is truncated to ~28 chars with its full text in a tooltip, and emoji are kept.
  - When they don't fit, `+N` opens a popover listing every status: key, full text.
  - Empty statuses are hidden.
  - A status can be hidden from its popover row (persisted per key in `localStorage`), with "show hidden" at the bottom.
- **Widgets** (multi-line) live in a collapsible tray above the composer. Each shows a one-line summary (key + first line) and expands to its lines. The open/closed state is remembered per key. `belowEditor` widgets go in the tray too, under it.
- **notify** becomes a Herdr toast, plus a dim notice row in the timeline: warnings and errors only, since info would be noise.

## 5. Message actions: time and copy

- On hover over a user or assistant message, an action row fades in under it (Orca/T3 pattern):
  - a timestamp: relative ("2m") under 1 h, else "14:32", the absolute date and time in a tooltip;
  - **copy**: the message's markdown;
  - for user messages, also **edit and resend**, which puts the text in the composer.
- Text selected in an answer gets a small **Quote** button under the end of the selection (`quote.js`).
  - A press puts the text in the composer as a Markdown quote, after what is typed there, with an empty line to type the reply after.
  - One drag can run over several paragraphs: the quote holds all of them, without the code cards between them.
  - The button goes when the selection does, on a press elsewhere, on a scroll, and once new text has pushed the end of the selection out of view.
- Assistant messages also show a subtle **turn footer** after the last block of a run: `Claude Opus 5.5 · 12.4s · 1.2k tok · $0.03`, dim, 11 px (Paseo's `turn-footer`).
  It shows only while the pointer is over the answer.
  If a run ends without an answer, its footer is a row of its own, and shows while the pointer is over any row of that run.

## 6. More that makes it feel right

- **Work groups** (Orca `work-runs`, T3 `TimelineWorkGroupRows`, and the user's own pi-declutter):
  - consecutive tool cards and thinking inside one assistant response fold into one row, e.g. `Ran 3 commands · read 2 files · edited 1 file · 14s`, with a status icon while a call runs or if one failed;
  - click to expand the cards;
  - a question that the model asked with `ask_user` is a card of its own, never in a group: the question, and below it the answer or "Skipped". While the question is open, only its dialog shows it;
  - while Pi works in the group, its row says what Pi does now, in one line: `Running npm test · 8s`, `Reading rows.js`, `Thinking… 8s`, and `Working` between two steps.
    - If several tools run at once, it names the one that started last.
    - The row turns into the summary, with the same id and height, once Pi writes its answer or the run ends.
    - A single step has the same row while Pi works, and is a card of its own after that.
    - Below a closed group, a command that has run for 3 seconds shows its last four lines of output until it ends.
  - a group is closed until a click, also while Pi works. One in which a step failed opens once the work is done.
- **Thinking:**
  - while it streams, the group's row says "Thinking…" with elapsed seconds, and so does its own row in an open group, shimmering (native `.loop("opacity")`);
  - once done, "Thought for 6s", collapsed and expandable, with the text in dim italic.
- **A live activity line** at the bottom of the timeline where no work group says what Pi does: `● Working` before the first step, `● Writing`, `● Compacting…`, `● Waiting for you`. Use the spinner and native animation, no timers.
- **Empty state** for a new chat: "Pi" and the cwd, with the composer centered vertically.
- **Clickable file paths** in tool cards (read/edit/write) open the file in an editor:
  - herdr-nvim when installed (look for `mods/herdr-nvim` and its CLI, the way gitview's `nvim.js` does);
  - else `$EDITOR` in a terminal pane right of the chat.
  - in a chat on a server, always the server's `$EDITOR`, in a terminal on the server.
- **Paths in an answer:** inline code that names a file, such as `rows.js` or `host/sessions.ts:107-129`, is a link that keeps its code look (`paths.js`). A click opens the file as a tool card's path does, at the line.
  - The chat looks for the file only on the click: at the path as written, else among the files whose path ends in it (protocol.md `find_file`).
  - If several match and the agent read or changed exactly one of them, that one opens. Otherwise a picker lists them.
  - A quote holds the path as the agent wrote it, without the link.
- **Spacing and type:** prose 15 px on a 24 px line by default. The person sets the text size, the line height and the column width (README "Configuration", `herdr-app/mods/chat/sizes.js`).
  - The code and the numbers below give every size as it is with 14 px prose on a 22 px line: UI chrome 12–13 px, code 12.5 px in the terminal font. The functions `textPx()` and `boxPx()` scale the type, the icons and the rows that hold them with the text size, and `gapPx()` scales the spacing with the line height.
  - One radius scale: 6 and 8 px for controls and lines, 12 px for boxes, 20 px for the composer (the user's bubble: 16).
  - Spacing is in one place (`herdr-app/mods/chat/space.js`): 44 px above a user message, 24 px after it; 16 px between an answer's paragraphs, lists, code, tables and diagrams; headings 28 px above, 8 px below; 18 px between tool rows or groups and the prose around them; 2 px between the lines of a group.
  - The hover actions and the run's footer sit in a 20 px row inside the 44 px turn gap, so a turn has the same spacing with or without them.
    On an answer in the middle of a run they show over its last line instead.
- **Motion:** new items appear at once, in the frame that makes room for them. A fade-in would leave a blank space first, because the rows above move at once (#16). Group expand and collapse animate height (`.transition`). The stick-to-bottom scroll stays instant.

## Out of scope for v2

Remote machines, text selection across messages, find-in-chat.
