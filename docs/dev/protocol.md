# Wire protocol (`v: 2`)

The contract between **herdr-chat-host** (Node, owns `pi --mode rpc`) and its
clients (the Herdr mod `pi-chat` (folder `herdr-app/mods/chat`), the `herdr-chat-host inspect` CLI, tests).
A chat's view and its host are of the same release, because the launcher loads the view of the release that the host runs.
So the two can change together, and neither handles an older or a newer peer.
Only what [crosses releases](#what-crosses-releases) has to stay as it is.

The sections from v3 on keep herdr-chat's version numbers, because the host and the chat view cite them.
Numbers that are missing here belonged to parts of herdr-chat that we dropped.
They are not the `v` of the messages, and neither is the v2 in the comments below.

## Transport

The host listens on `127.0.0.1`, on two OS-assigned ports that carry the same
records:

- **`port`: JSONL over TCP**, for Node clients (`inspect`, the tests, another
  host taking a session over). One JSON object per record, UTF-8, terminated by
  `\n`. Split on `\n` only. Never treat U+2028/U+2029 as separators.
- **`wsPort`: WebSocket**, for the mod. A handshake with an `Origin` header (a
  web page) is refused before the token.
  - Host → mod: a text message carries one or more records, separated by
    `\n` (as in JSONL, with no trailing `\n`). A message is at most 8 MiB.
  - Mod → host: one record per text message, plus `{"t":"ack"}`, which the mod
    sends for each message as soon as it reads it, before applying it. An ACK
    is transport only: it isn't a request and gets no reply.
  - The host keeps at most 4 messages unacknowledged per client. Records it
    can't send yet wait in order; when an ACK frees a slot, everything waiting
    goes out in one message (split at 8 MiB). Herdr's runtime closes a
    WebSocket when 8 messages wait unread, which happens whenever any mod keeps
    the app's JS thread busy while the agent streams. A link that missed an ACK
    never gets that slot back, so the mod reconnects when an ACK fails to send.

The mod uses the WebSocket because of how Herdr frees a mod's sockets. A mod
reload (an install) leaves the old build's objects to QuickJS's cycle collector,
which can take hours. A socket of Herdr's `net` module (3 descriptors) is freed
only with its object; after about 80 the app can't open a file or connect.
A WebSocket is freed as soon as it's closed, so each new build of the mod closes
the links older builds left open (`transport.js`), and a closed chat closes its
own.

On either transport:

- The first client record must be `hello` within 5 s, else the host closes the
  connection. A wrong token closes it without a reply. Compare tokens in
  constant time.
- Several clients may be connected at once. They all get the same records, except for `state.editorText` (v3.13) and the conversation of a subagent (v3.19).
- A client whose unsent records pass 64 MiB (it stopped reading, or stopped
  ACKing) is cut off.

## Versions

The `v` of `hello` and `welcome` is the version of this protocol: `PROTOCOL_VERSION` in `host/server.ts`, and `PROTOCOL` in the mod's `connection.js`.
Raise both together when a change breaks a peer from before it.

A view meets a host with another `v` only if somebody put the two together by hand, such as in a checkout or a build of `main`.
As a safeguard, the host answers such a view with `refused`, its own `v` and a `reason` for the person, and closes the connection.
It checks the token first, so a client with a wrong token learns nothing.
The chat shows the reason and a button "Restart", and tries again with its usual backoff.

The host checks only the `v` of a view (`"client":"mod"`).
Another host may be of another release, so the host serves it whatever its `v` is.

## Chat registry (discovery)

The host writes `<stateDir>/chats/<chat>.json` with mode 0600:

```json
{ "v": 1, "chat": "c-1a2b3c4d", "pid": 4242, "port": 51234, "wsPort": 51235, "token": "<64 hex>",
  "cwd": "/abs/dir", "sessionFile": "/abs/x.jsonl" | null, "terminal": "t7" | null,
  "agentVersion": "1.5.0" | null, "release": "0.3.0", "lastMessageAt": 1766400000000 }
```

- `stateDir` is passed on the host command line (`--state-dir`). The mod uses
  `appHome() + "/data/pi-chat"`.
- **Atomic write:** write a temp file, then rename it over the old one.
- `terminal` is `$HC_TERMINAL_ID` of the host's terminal. It is how the mod
  knows which terminal is the chat's host (connection.js `registeredHost`,
  that terminal while it is live and labelled with the chat): the
  pi-chat.chat label alone doesn't say, since a starting, refusing or second
  host carries it too.
- The field `release` names the release that the host runs: a version, `main-<commit>` for a build of `main`, or `checkout` for a host that runs from a clone.
  The host takes it from the file `VERSION` of its install (`host/build.ts`).
  The Mac shows the chat view of this release.
  If the chat gets a host of another release, its view hands over to the view of that one.
- The field `lastMessageAt` is the time at which the host last got the person's own `send`, in ms, or 0 if none has come since the host started.
  The host sets it even if it holds the message as a follow-up, and doesn't set it for another sender's message.
  The extension `extension/pi-chat-subagents-processes.ts` reads it, to list only the subagents that failed since then.
- The field `working` says whether Pi works on a run or compacts the conversation.
  A host that finds it set by the chat's last host, on the same session, says in a notice that the run was interrupted.
- Only the chat's host writes it: the one holding the chat's claim (below).
  The host checks every 2 s that the file still names it (its `token`) and
  writes its entry back when it doesn't (a second host of the chat wrote it,
  or it was removed), so the chat's live host can always be reached.
- On clean exit the host rewrites the file with `pid: null, port: null, wsPort: null` and
  keeps `sessionFile`, so a client can restart the chat on the same session.
  It does so only while the file still names it (a second host of the chat may
  have written it since).
- A client treats the host as alive only after a successful `hello`/`welcome`.
  A `pid` alone doesn't prove it.

### What crosses releases

An update leaves the open chats on their release, so programs of different releases meet.
What they use of each other keeps its name and its meaning, as the next sections list it.

#### What the launcher uses

The mod `pi-chat` is a launcher, which loads the chat view of the release that a chat's host runs (`herdr-app/mods/launcher/main.js`).
One launcher meets the hosts and the views of all releases that have a launcher, older and newer ones than its own.
So these things keep their names and their meaning:

- In the registry entry: `pid`, `terminal`, `release` and `working`.
- In `config.json`: `host` and `release`.
  The paths of both files are fixed too: `chats/<chat>.json` in the state folder, `~/.local/state/pi-chat/config.json` on a server, and `mods/pi-chat/config.json` for this computer.
- The label `pi-chat.chat` on the host's terminal.
- Of a view: `main.js` with a view as its default export, which has `init({launcher}, cx)` and `close(cx)`.
  The header of the launcher says what `launcher` holds.
- What a view leaves for the next one when the host's release changes: `{draft, images: [{path, size}], pin, updatingTo}` (`main.js` `leaveTo`).
- The prop `release` of an overlay that a view opens.
- In the archive of a release: `bin/copy-view <tree> <app home>`, which `install.sh --view` runs.

A host from before the launcher has no `release` in its entry.
The chat then offers a restart on the installed release, which keeps the conversation.
If `config.json` has no `release` either, the launcher first installs this Mac's release on the server.

#### What an open chat uses of the installed release

After an update, an open chat starts hosts of the new release: its own on a restart, and that of a chat that it opens in the background.
Its view then lets go of the host, or hands over to the view of that release.
So these things stay too:

- In `config.json`: `host`, `node`, `pi`, `version`, `build`, `release`, `installedAt` and `installOptions` (`connection.js` `readConfig`).
- The command line of `herdr-chat-host serve`, and the variables `HERDR_CHAT_NODE`, `PI_CHAT_HOST_ENV` and `PI_CHAT_SUGGESTIONS` (`connection.js` `ensureHost`).
- The options `--version`, `--node` and `--pi` of `install.sh`, with the server after them (`releases.js`).

#### What a host uses of another chat's host

A host connects to the host of another chat to take its session over (`take_over`), and to send a new chat its first message (`open_chat`, `start_proposal`).
So these things stay too:

- In the registry entry: `pid`, `port` and `token`.
- The records `hello`, `welcome`, `snapshot`, `patch`, `req` and `res` over TCP.
- In the state: `phase`, `error` and the `name` of each of the `commands`.
- The requests `send` with `text` and `from`, whose answer has a `disposition`, and `shutdown`.
- The files of a [chat's claim](#one-host-per-chat-the-claim) and of a session's lock (`host/registry.ts`).

### One host per chat (the claim)

A chat has one host process. Before anything else (the registry, the chat's
images, the agent), `serve` claims the chat (`host/claim.ts`):

- `<stateDir>/chats/<chat>.lock/` holds numbered generations `<n>.json`,
  each `{pid, started, terminal, at}` (`started`: the process's start time as
  `ps -o lstart` prints it in UTC, to the second; `registry.ts`
  `processStamp`). The highest is the chat's claim.
- A host claims by reading the highest, n. If that host still runs (its pid
  is alive with the same start time, and it hasn't written `<n>.released`),
  it refuses: `herdr-chat-host: chat <id> already has a host (pid P,
  terminal T): not starting a second one` on stderr, the same line (`refused:`)
  in the chat's log, exit code 3. Otherwise it creates n + 1 with an
  exclusive link of a file it wrote first. Of several racing hosts exactly
  one creates n + 1; the rest read it, live, and refuse.
- The mod reads exit code 3 (`connection.js` `EXIT_CHAT_TAKEN`): the chat whose host was refused waits for the other host to register.
  If that doesn't happen within 8 s of the start, the chat shows what its own host printed, and asks the user to end the other host.
- A host that dies without releasing (SIGKILL, a crash) leaves its
  generation; the next host takes it over (its log says `took over the claim
  of a host that died`). A pid reused by another process has another start
  time, so it doesn't hold the chat.
- On exit (any way but SIGKILL) the host writes `<n>.released`, last, after
  the registry. A restart (the old host shuts down, then the mod starts a new
  one) is unaffected.

### One chat per session (the session lock)

Two Pi processes that write one session file corrupt it, and Pi doesn't lock the file.
So the host writes a lock beside it, `<session>.herdr-chat.lock` (`host/registry.ts` `takeLock`): `{pid, chat, terminal, startedAt, stamp}`.
The `stamp` is the process's start time, like a claim's `started`.
The `terminal` is the process's `$HC_TERMINAL_ID`, or null outside Herdr.

- A host takes the lock before its Pi opens the session, both when it starts Pi and at `switch_session`.
  It removes the lock once its Pi has ended or has left the session.
  At a switch, it keeps the locks of both sessions until Pi has answered.
  That can take a while, since an extension may ask the person first.
- If another live process has the lock, the host doesn't open the session (phase `conflict`, see v3.1).
- If the host can't write the lock, it doesn't open the session either (phase `error`).
  The op `switch_session` then fails, and the chat stays on the session that it has.
- Of several hosts that take the lock at the same moment, exactly one gets it.
  It creates the lock with an exclusive link of a file that it wrote first, as it does for a claim.
  A dead process's lock is in the way of that link, and only the host that has `<session>.herdr-chat.lock.next` may replace it.
  A host takes that file in the same way, and then renames it over the lock.
  The other hosts wait until it has done so, and then the lock names the host that has the session.
  On a file system without hard links, two hosts can still both take the lock.
- Pi can also open a session by itself, through an extension's command or a `--continue` in the user's Pi arguments.
  If the host can't have the lock of that session, it stops Pi, and the chat is in phase `conflict` or `error`, as above.
  Pi doesn't say that it has opened another session, so the host asks Pi for its state after each extension's command.
  If Pi is on another session, the chat shows that session, as after `/new`.
- Pi outside a chat, as in a terminal, takes the same lock if it has the extension `extension/herdr-chat-lock.ts`.
  The lock's `chat` is then null.
  Pi takes the lock when it opens a session.
  If the session's folder doesn't exist yet, Pi takes the lock when the first run starts.
  Pi removes the lock when it ends or opens another session, but keeps it through `/reload`.
  If another live process has the lock, Pi refuses a `/resume` into that session.
  If Pi starts on such a session, it asks whether to quit.
  If the user stays, Pi warns again at each run.
  Without a UI (`pi -p`), Pi only prints an error, and then goes on.
  If Pi can't write the lock, it shows the error, and goes on too.

## Records: client → host

```jsonc
{"t":"hello","v":2,"token":"…","client":"mod"|"cli"|"test","deltas":true,"view":"…"}   // optional: deltas (see Deltas), view (see v3.13)
{"t":"req","id":"r1","op":"<op>", ...args}          // see Ops
{"t":"ack"}                                        // WebSocket only: one per message read (see Transport)
```

## Records: host → client

```jsonc
{"t":"welcome","v":2,"chat":"c-…","host":{"pid":1,"version":"0.3.0","build":"9b33f09757a7","startedAt":1793700000000}}   // build, startedAt: v3.5
{"t":"refused","v":2,"reason":"…"}                  // instead of welcome: the view's `v` isn't the host's (see Versions)
{"t":"snapshot","seq":12,"state":ChatState,"items":Item[],"hasOlder":false}
{"t":"patch","seq":13,"state":{…partial ChatState},"upsert":[Item…],"remove":["id"]}
{"t":"res","id":"r1","ok":true,"data":…}            // or {"ok":false,"error":"text"}
{"t":"toast","level":"info"|"warning"|"error","text":"…"}
{"t":"open_chat","chat":"c-…","cwd":"/work","background":true}   // background: only for a proposed chat (v3.17)
{"t":"bye","reason":"…"}
```

- `open_chat` asks one connected mod to open a new tab in this chat's space.
  Several Macs can show the same chat, but they share the tab, so only one should open it.
  The host chooses the new chat's ID. It then waits for that chat's host in the same registry and sends it the first message with `send` (`host/firstmessage.ts`).
  The tab's props never hold the message, so restoring the tab cannot send it again.
- `snapshot` is sent right after `welcome`, and again whenever the host
  replaces its whole timeline (new session, switch session). `items` holds the
  newest `MAX_SNAPSHOT_ITEMS` (200) items, oldest first. `hasOlder` says
  whether more exist; fetch them with `history`.
- `seq` grows by 1 for every snapshot and patch.
- A `patch` applies to the client's copy in this order:
  1. Shallow-merge `state` into the client's `ChatState`. A key set to `null`
     clears it.
  2. Upsert each item by `id`: replace it whole if known, else append. New
     items always come after existing ones in timeline order. An item with
     `"d": 1` is a delta (see Deltas): apply it to the known item instead.
  3. Drop the `remove` ids.
- **Ordering:** before every `res`, the host flushes pending state and items, so
  an op's effects (e.g. `phase: "handoff"`) arrive before its `res`.
- **Coalescing:** the host flushes changed items and state at most every
  50 ms. Changes to `phase`, `dialog`, `queue` and errors flush immediately.
  An item is sent whole (bounded, see Limits), except a streaming one to a
  client that asked for deltas.

### Deltas

A client that sends `deltas: true` in its `hello` gets a streaming assistant or thinking item it already has
(from a snapshot or an earlier patch) in `upsert` as a delta instead of the whole item:
`{ "id", "kind", "d": 1, … }`, with only the fields that changed; `text` that grew as `textAppend` (what was added);
`blocks` as `blocksFrom: n` (the first `n` blocks are unchanged) and `blocks` (the rest); when the markdown block at `n`
only grew, `blockAppend` is what it gained and `blocks` starts after it; `unset: [fields]` for removed ones.
Apply: `{ ...old, ...fields }`, then `text = old.text + textAppend`; `blocks = old.blocks.slice(0, n)`, plus
`{type: "markdown", text: old.blocks[n].text + blockAppend}` with `blockAppend`, then `.concat(blocks)`
(`blocks` without `blocksFrom`: the client had none, take them as they are); delete `unset`.
A delta for an item the client lacks means it is out of step: resync. A snapshot resets what the host assumes the client has,
so the next patch for a streaming item may carry it whole. A client without `deltas: true` always gets whole items.

## ChatState

```ts
type ChatState = {
  phase: "starting" | "idle" | "working" | "compacting" | "handoff" | "exited" | "error";
  error: string | null;          // last fatal or startup error, plain text
  cwd: string;
  sessionFile: string | null;
  sessionName: string | null;
  agentVersion: string | null;
  model: { provider: string; id: string; name: string; reasoning: boolean; contextWindow: number | null;
           input: string[] } | null;
  thinking: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | null;
  thinkingLevels: string[];      // the model's levels, lowest first; [] = it has none, or Pi hasn't answered yet: no thinking chip
  usage: { contextTokens: number | null; contextWindow: number | null; percent: number | null;
           cost: number | null } | null;
  queue: { steering: string[]; followUp: string[] };
  dialog: Dialog | null;         // the oldest open extension dialog; answer it to see the next
  dialogsPending: number;        // open dialogs, including `dialog`
  statuses: { key: string; spans: Span[] }[];             // extension setStatus, key order
  suggestion: string | null;     // v3.14: the next prompt that an extension suggests; a run that starts drops it
  closingQuestion: { question: string; answers: string[]; closesChat?: string /* v3.21 */ } | null; // v3.15: the question that the agent ended its work with
  widgets: { key: string; placement: "aboveEditor" | "belowEditor"; lines: Span[][]; opens?: (string | null)[] /* v3.19 */ }[];
  title: string | null;          // extension setTitle (ANSI stripped)
  editorText: string | null;     // text for this client's composer (v3.13: which client gets it; extension set_editor_text; unsent text the host returns); client adds it after any typed text (only the part after what it already added: the host piles text up until acknowledged), then calls ack_editor_text
  commands: Command[];           // the slash menu, built-ins first
};

type Span = { text: string; fg?: string; bg?: string; bold?: true; dim?: true; italic?: true; underline?: true };
// fg/bg: "ansi0".."ansi15" (the theme's ANSI colors), "#rrggbb", or (v2) "syn:<token>" for syntax highlighting.
// Tokens: keyword, string, number, literal, function, title, type, class, comment, variable, attr, property,
// meta, tag, punctuation, operator, regexp, symbol, built_in, params, section, bullet, link, emphasis, strong,
// addition, deletion. The client maps them to theme colors (visual-v2.md §3).

type Dialog = {
  id: string;                    // Pi's extension_ui_request id
  method: "select" | "confirm" | "input" | "editor";
  title: string; message?: string; placeholder?: string; prefill?: string;  // ANSI stripped
  options?: { id: string; text: string }[];  // a select's, in order; `text` ANSI stripped, so two can have the same
  timeoutAt?: number;            // epoch ms, when Pi auto-resolves it
};

type Command = {
  name: string;                  // without "/"
  description: string;
  source: "builtin" | "extension" | "prompt" | "skill";
  handler: "host" | "client";    // client: the mod handles it (pickers, terminal hand-offs)
  args?: string;                 // hint, e.g. "[instructions]"
  argv?: string[];               // a terminal utility's command (/login, /settings)
  input?: string;                // a command that opens the agent's terminal: typed there once it's idle ("/login")
};
```

## Item (timeline)

Each item has `id` (stable for its lifetime), `kind` and `ts` (epoch ms).

```ts
type Item =
  | { id; kind: "user"; ts; text: string; images: number; imagePaths?: string[];
      imageSizes?: ({ w: number; h: number } | null)[];   // v3.7: pixel size of each of imagePaths
      source: "composer" | "external" | "queued" | "extension";
      from?: string;             // v3.12: who sent it when not the person: an `hc send` sender ("t7 review"), "an extension"
      skills?: { name: string; command: string; path?: string; body?: string }[] }  // v3.8
  | { id; kind: "assistant"; ts; text: string; streaming: boolean;
      stopReason?: "stop" | "length" | "toolUse" | "error" | "aborted"; error?: string; autonomous?: true;
      blocks?: Block[];           // v2: `text` split for rendering; absent = one markdown block
      model?: string;             // v2: "provider/id" that produced it
      durationMs?: number;        // v2: message_start → message_end
      usage?: { input: number; output: number; cacheRead: number; cacheWrite: number; cost: number | null } }
  | { id; kind: "thinking"; ts; text: string; streaming: boolean; durationMs?: number }
  | { id; kind: "tool"; ts; toolCallId: string; name: string;
      title: string;              // one line: "$ ls -la", "Read src/x.ts:10-40", "Edit src/x.ts", "mcp figma · get_file"
      status: "pending" | "running" | "done" | "error";
      args: string;               // pretty JSON, bounded
      output: string;             // text output, bounded (tail kept); ANSI stripped
      outputTruncated: boolean;   // full text via op "tool_output"
      startedAt?: number;         // v3.18: when it began to run; ts is when the agent began to write the call
      durationMs?: number;
      images?: string[];          // absolute paths of images in the result, saved by the host
      imageSizes?: ({ w: number; h: number } | null)[];   // v3.7: pixel size of each of images
      outputLines?: Span[][];     // v2: `output` as styled lines: bash keeps ANSI colors, read is syntax highlighted
                                  //     by the file's extension (same bounds as `output`)
      detail: ToolDetail }
  | { id; kind: "notice"; ts; level: "info" | "warning" | "error";
      source: "notify" | "retry" | "compaction" | "extension_error" | "host";
      text: string; spans?: Span[];
      summary?: string }          // v3.20: Markdown that the notice opens to
  | { id; kind: "custom"; ts; customType: string; text: string };   // display:true custom messages

// v2: assistant text split into render blocks by the host (fences in the order they appear).
type Block =
  | { type: "markdown"; text: string }
  | { type: "code"; lang: string | null; code: string; open: boolean;   // open: fence not closed yet (streaming)
      lines?: Span[][] }                                                // syntax highlighted, one Span[] per line (≤ 2000 lines)
  | { type: "mermaid"; source: string; open: boolean;
      svg?: string;                 // abs path of the rendered SVG (closed blocks only), themed by `set_theme`
      ascii?: Span[][];             // box-drawing fallback (when SVG fails)
      error?: string };

type ToolDetail =
  | { type: "bash"; command: string; exitCode?: number | null }
  | { type: "read"; path: string; offset?: number; limit?: number }
  | { type: "edit"; path: string; diff: string | null;             // unified diff text when known
      added?: number; removed?: number;                             // v2: line counts
      diffLines?: { kind: "hunk" | "add" | "del" | "ctx" | "meta"; old?: number; new?: number; spans: Span[] }[] }  // v2: highlighted
  | { type: "write"; path: string; bytes?: number }
  | { type: "search"; tool: string; query?: string; path?: string } // grep, find, ls
  | { type: "generic"; server?: string; tool: string }              // MCP (mcp__server__tool) and anything else
  | { type: "question"; question: string; answer: string | null }   // an ended call of our ask_user; null: the person skipped it
  | { type: "proposal"; state: "open" | "starting" | "started" | "dismissed"; chat?: string; problem?: string;   // v3.17
      id: string; title: string; reason: string; folder: string; message: string };
```

- **Order:** items are in timeline order. For one assistant response, the
  thinking, text and tool items appear in Pi's `contentIndex` order. A tool
  item is created at `toolcall_start`, or at `tool_execution_start` if that
  comes first, and finished at `tool_execution_end`.
- **History:** the same items are rebuilt from history (`get_entries` on
  resume), so live and resumed timelines look the same.
  Only the current branch of the session shows.
  A compaction keeps the turns before it, and shows as a notice at its place.
- **Images:**
  - The host saves the images in tool results, and those attached to user messages, as files: `<stateDir>/images/<chat>/<item id>-<n>.<png|jpg|gif|webp>`.
  - It lists them in `images` / `imagePaths` (absolute paths). These are at most 8 per item.
  - `imageSizes` (v3.7) gives each one's pixel size, in the same order.
  - The mod shows them with `image()`, using a path relative to the app home when it can. In a chat on a server, it shows a copy of the file (architecture.md "A chat on a server").
  - Base64 never goes over the wire.
- **Attachments** (the composer's images, `host/attachments.ts`):
  - A pasted image (`clipboard_image`) and a copy of a dropped one (`attach_image`) are files of the chat's own: `<stateDir>/attachments/<chat>/`. The app's `image()` and viewer take only files under its home, so this is what lets the composer show an image before it's sent. The chip holds that path, and `send` sends it.
  - A host on a server can't read the Mac's clipboard or files. So for a chat there, the mod copies a pasted image to the server first, as it does a dropped one, and sends `attach_image` with the path of that copy (architecture.md "A chat on a server").
  - They live with the chat, not one host. The chip's ✕ removes one (`detach_image`). Sending keeps it: a queued message taken back (`queue_edit`) and a model without image input (`[Image available at: …]`) read it later.
  - `detach_image` keeps a file a held follow-up or a queued steer lists. The bundled composer never holds such a path (`send` clears it, `queue_edit` takes the message out of its lane first), so this guards other clients, and only as far as the host remembers queued messages (`unconfirmed` forgets its oldest past 100).
  - The folder goes only when the chat closes, which is when its pane is gone. The host's pane watch removes it before the host exits. Every other end of a host keeps it, because the chat's composer may still hold its files: `shutdown` (a restart, a take-over), a signal (a restart that falls back to a kill), a crash.
  - A chat whose pane closed while its host was down (crashed, killed, between a restart's two hosts) has no host left to see it go. Every open chat's view asks its host to sweep (`sweep_attachments`, with the mod's orphan sweep, every 30 s): a folder whose chat has no pane in the layout and no live host (its registry pid) goes once two sweeps in a row agree. So the attachments on disk are bounded by the open chats' composers and sent messages, plus at most a minute for a closed one.
  - Not bounded within an open chat: every image sent stays, as the original bytes (up to 64 MiB each), until the chat closes. Downscaling the copies is a later change.
- **Skills** (`skills`, v3.8; see "v3.8" below):
  - A message that runs skills carries `skills`, in the order typed, and
    `text` is only what the person wrote after them. The mod draws each skill
    as a pill (a click shows `body`, what the agent got).
  - The `command` is what the person types to run it again, without the slash: `skill:<name>`.
  - As sent and as typed again (Edit and resend, `fork_points`, the session
    list, the transcript), a message names its skills first: `/a /b text`.
    The mod's composer puts every skill pill there, wherever it stands; a pill
    inside the text also leaves its name in the text.
  - The core splits the skills off once (`host/skill.ts`, by the chat's
    `skill` commands) and gives the adapter that split (`Prompt.lead`).
    Pi expands only the first `/skill:` itself; the adapter adds the
    others' `<skill …>` blocks after it, read from the files Pi lists
    (`get_commands` → `sourceInfo.path`, asked again for a skill it doesn't
    know yet), in Pi's format. A skill without a file, or one it can't
    read, refuses the message (nothing is sent without a skill).
  - The host reads them back from Pi's run of `<skill …>` blocks,
    or the leading `/<command>`s that name the chat's `skill` commands
    (`host/skill.ts`). The transcript prints `/a /b text`.
- **Autonomous runs:** an assistant response whose run the user didn't start
  gets `autonomous: true`, preceded by a notice (`source: "host"`) naming the
  cause when known. Examples: an extension wake, a queued follow-up, a
  subagent report.

## Ops (`{"t":"req","id","op",...}`)

| op | args | data | notes |
|---|---|---|---|
| `open_chat` | `cwd` (absolute folder path), `text` | `{chat, disposition}` | Asks a mod to open the tab, waits for the new chat and sends it `text`. Fails if no mod is connected, or if the new chat doesn't take the message. If the client disconnects first, the host doesn't send the message. The `disposition` is the one of the new chat's `send` |
| `start_proposal` | `item` | `{chat}` | v3.17: starts a proposed chat. Answers once a mod is asked for the tab; the item then says how the first message goes. Fails if the proposal has been started or dismissed, or if the tab can't open |
| `dismiss_proposal` | `item` | `{}` | v3.17: fails if the proposal has been started or dismissed |
| `send` | `text`, `images?: string[]` (abs paths), `mode?: "auto"\|"steer"\|"followUp"` | `{disposition: "started"\|"queued"\|"handled"\|"pending"}` | `auto`: steer while working, else prompt. `followUp` while working: held by the host until the run settles (v3.2). A leading `/name` that is a host built-in runs that built-in. Pi's prompt reply can come late or never (an extension command waiting on a dialog or `custom()`), so the host answers with Pi's `disposition` if it arrives within 1.5 s, else `pending`. Later failures arrive as a toast + notice |
| `abort` | | `{restored: string[]}` | `clear_queue` then `abort`. `restored` is the queued text, for the composer: the steers, then the follow-ups. Messages from another chat view go back to that view instead (v3.13) |
| `dialog_answer` | `dialog`, one of `option` / `confirmed` / `value` / `cancelled: true` | `{}` | A select takes `option`, the `id` of the picked one; the extension gets that option as it gave it, with its ANSI. A confirm takes `confirmed`, an input or an editor `value` |
| `ack_editor_text` | | `{}` | clears this client's `state.editorText` |
| `models` | | `{models: {provider,id,name,reasoning,enabled}[]}` | `enabled` marks a favorite, not whether the model is available. With no `enabledModels` list, no model has a star. |
| `set_favorite` | `provider`, `modelId`, `favorite` (boolean) | Same as `models`, after the edit | Edits the project's `enabledModels` if present, otherwise the agent's. Removing a match replaces its pattern with the other available matches, keeping the thinking level. |
| `set_model` | `provider`, `modelId` (or `model: "provider/id"`) | `{}` | not `id`: that is the request's own id |
| `set_thinking` | `level` | `{}` | an error if the model lacks the level, which names those it has |
| `compact` | `instructions?` | `{}` | |
| `new_session` | | `{}` | then a new snapshot |
| `set_name` | `name` | `{}` | |
| `sessions` | `scope?` (`cwd` \| `all`), `query?`, `refresh?` | `{sessions: {path,name,firstMessage,modified,messageCount,cwd,here,match?}[], loading}` | every session of this cwd (or of every folder), newest first; `query`: words that must all be in the name or first message, in one message, or (`all`) in the folder. A message may lack the words that the name, first message or folder has. Name/first message matches first, then those in a message, then those in the folder alone. `match`: `{text, hit?: true}[]`, only on a session found by a message: the piece of that message that matches, on one line, with `hit` on the words of the query. Messages are the person's, as typed, and the agent's answers, without thinking, tool calls and tool output. `here`: ran in this chat's folder (else the client opens a chat in `cwd`). The host reads session files in the background and remembers them until they change, or until nobody has asked for 5 minutes: `refresh` reads again (the picker opening); `loading: {done, total}` while reading, null once done, so the client asks again. The next `sessions` request of a view ends its search that still runs, and the ended request gets an error |
| `switch_session` | `path` | `{}` | `path`: the session's absolute path, as `sessions` lists it. Then a new snapshot |
| `fork_points` | | `{points: {id, text}[]}` | the person's messages in this session, newest first, as typed (a skill as its `/command`) |
| `fork` | `point` | `{text}` | a new session holding what came before that message (Pi's own `fork`); the original is unchanged. Then a new snapshot, and `text` (the message, as typed) is the client's to put in its composer |
| `files` | `query`, `limit?` | `{files: string[]}` | cwd-relative paths, fuzzy-ranked. `git ls-files` (else a bounded walk), cached and refreshed every 30 s |
| `find_file` | `path` | `{files: string[], partial}` | the files that a path in an answer can mean, absolute, at most 500: the file at that path (`~` is the host's home), else those whose path ends in it, from the list of `files`, read anew, and the files that the agent read or changed in this conversation. If exactly one of the latter matches, only that one. `partial`: the folder holds more files than the list (50,000), so there may be others. The list lacks the files of nested git repos, unless the agent read or changed them |
| `clipboard_image` | | `{path: string \| null, size?}` | saves the clipboard image as an attachment, `<stateDir>/attachments/<chat>/<ms>-<hex>-paste.png` (macOS: osascript «class PNGf»; Linux: `wl-paste` on Wayland, else `xclip` on X11, a PNG only); null when the clipboard holds none. An error when the host can't read the clipboard at all (Linux: no `wl-paste`/`xclip`, or neither `WAYLAND_DISPLAY` nor `DISPLAY`), its message for the person. `size` (v3.7): its pixel size `{w, h}`, or null |
| `attach_image` | `path` | `{path, size}` | a copy of an image file (a drop) as an attachment, `<ms>-<hex>-<name>` (a name over 200 bytes is shortened, its extension kept). It checks the file as `send` does and fails with the same messages (type, unreadable or over 64 MiB, not a valid PNG/JPEG/GIF/WebP). `size` (v3.7): its pixel size `{w, h}`, or null |
| `detach_image` | `path` | `{}` | the chip's ✕: removes an attachment, unless a held or queued message lists it. Any path outside the chat's attachments is left alone |
| `sweep_attachments` | `open: string[]` | `{removed: string[]}` | `open`: the chats with a pane in the app's layout. Removes the attachments of other chats that have no pane and no live host, once two calls in a row agree (see "Attachments") |
| `history` | one of `before`, `after`, `around` (an item id), `limit?` (100, at most 500), `subagent?` (v3.19) | `{items, hasOlder}` | The items just before or after that one, or a page with it (v3.16). Oldest first, and fewer than `limit` if they would not fit in a record |
| `turns` | `subagent?` (v3.19) | `{turns: {id, prompt, reply?}[]}` | every turn of the conversation, oldest first (v3.16) |
| `tool_output` | `item`, `subagent?` (v3.19) | `{text}` | full output, up to 1 MiB |
| `open_subagent` | `subagent` | `{}` | shows this client the conversation of a subagent (v3.19) |
| `close_subagent` | | `{}` | ends that (v3.19) |
| `handoff` | | `{sessionFile}` | stops Pi (aborts first if working), releases the lock, phase → `handoff` |
| `resume` | | `{}` | after a handoff, or to restart Pi: `--session <sessionFile>` (re-reads auth and settings) |
| `shutdown` | | `{}` | stop Pi and the host. The mod's restart and another chat's take-over send it while the chat's pane stays open, so its attachments stay |
| `set_theme` | `colors: {background, foreground, muted, border, accent, ansi0..ansi15}`, `dark: boolean` | `{}` | v2: colors for host-rendered SVGs (mermaid). Re-renders the closed mermaid blocks and sends them as upserts |

## Built-in slash commands (in `state.commands`, `source: "builtin"`)

| name | handler | does |
|---|---|---|
| `model` | client | opens the model picker (`models` / `set_favorite` / `set_model`) |
| `thinking` | client | opens the thinking picker (`set_thinking`) |
| `compact` | host | `compact` with the rest of the line as instructions |
| `new` (alias `clear`) | host | `new_session` |
| `name` | host | `set_name` |
| `resume` | client | sessions picker (`sessions` / `switch_session`) |
| `reload` | host | `resume` (restart Pi on the same session) |
| `copy` | client | last assistant text to the clipboard |
| `tui` | client | hand off to Pi's TUI in a terminal pane (`handoff`, then `resume` when it exits) |
| `login`, `settings`, `scoped-models` | client | run `pi --no-session` in a terminal pane, then `resume` once it exits |
| `fork` | client | a picker of `fork_points`, then `fork` |
| `tree`, `export`, `hotkeys` | client | like `tui` (they need the session in Pi's TUI) |

Anything else starting with `/` goes to Pi as prompt text: extension
commands, prompt templates and `skill:` commands.

## Host ↔ Herdr (the host's own terminal)

- **Status (stdout):** OSC 7501, same states as Pi's TUI:
  `working` (run or compaction), `blocked` (open dialog; `msg` = its title),
  `done`, `error`, `idle`. Format:
  `ESC ] 7501 ; state=…:app=<name>[:msg=<base64>] ESC \`.
- **Icon (stdout):** Herdr picks the icon by the name in `app`.
  The name is `pi`, or `pi-pr-draft`, `pi-pr-open`, `pi-pr-queued`, `pi-pr-merged` or `pi-pr-closed` if the chat has a pull request (`host/pullrequest.ts`).
  When only the name changes, the host reports its last state again.
  Herdr then keeps the chat's dot as it is, because for Herdr a turn ends only when `working` does.
- **Input (stdin, raw mode, bracketed paste on with `ESC[?2004h`):** text
  pasted by `hc send` is submitted on `\r` as `send` with
  `source: "external"`. A leading `<hc from="t7 name">…</hc>` sets `from` (v3.12: the sender).
  `ESC` alone or `Ctrl-C` → `abort`.
- **Title (stdout):** OSC 0 with the chat's title. That is the session name, else the extension `setTitle`, else the first user message trimmed to 60 chars, else "Pi". Herdr names notifications after it.
- **Screen:** an append-only plain transcript for `hc read`:
  `> user text` (`> [t7 review] user text` for a message from another agent, v3.12), the final assistant text, one line per tool
  (`· $ ls -la ✓`), notices. No full-screen redraw.

## Limits

| What | Limit |
|---|---|
| tool `output` in an item | tail 16 KiB (`outputTruncated: true`) |
| `args` | 4 KiB |
| tool output kept by the host | 1 MiB |
| assistant/thinking text per item | 256 KiB (head kept, then a truncation marker) |
| snapshot items | 200 |
| the items of a snapshot or of a `history` page | 6 MiB, but at least one item |
| a turn's `prompt` and `reply` | 160 characters |
| record size, both directions | 8 MiB; larger records are dropped and logged |
| Pi's reply to a request (host ← Pi: `get_entries`) | 64 MiB; a larger one fails only that request. The history then comes from `get_messages`, without the turns from before a compaction, and a notice says so |
| code block highlighting | 2000 lines per block, 60k spans per item |
| `diffLines` | 256 KiB of diff |
| mermaid source | 32 KiB |

v2 wire details:
- `diffLines[].spans` exclude the `+`/`-`/space marker; `kind` says which.
- `old`/`new` are omitted when the hunk header has no line positions.
- A code or mermaid block is `open` only while its item is streaming.
- A tool-only assistant message's `usage`/`durationMs` carry over to the next item with text, so a run's assistant items add up to the run.
- Mermaid SVGs are flattened for native renderers (resvg): no `var()`, `color-mix`, `@import` or `foreignObject`; generic font families; a background rect.


## v3: the slash menu and the chat's props

The slash menu, `state.commands`, holds the host's built-ins, then Pi's own commands (`get_commands`).
Chat props are `{chat, cwd}`, plus `session` for a chat that opens on a saved session.

### What decides the built-in commands

- **`/thinking`** is in the menu for every model, as in Pi's own TUI.
  If the model has no levels, the chat says so.
  The host can't send the command to Pi as text: Pi's RPC mode would give it to the model as a prompt.
- **`/tui`** runs the argv that the adapter gives: `pi --session <file>`.
- **Terminal utilities** (`login`, `settings`, `scoped-models`) run `pi --no-session`.
  The menu entry carries this argv as `Command.argv`.
  The client runs it in a terminal in the chat's cwd (no pane: a dialog over the chat shows it), then sends `resume`.
- **TUI commands** are Pi's built-ins that RPC doesn't run, such as `tree`, `export`, `share` and `session`.
  They come from the adapter's `tuiCommands()`, which leaves out those the chat has its own way for.
  Each is a hand-off like `/tui`.
- **What to type** (`Command.input`): for a utility or a TUI command, the client types `/<name>` into the terminal once Pi is idle (`hc wait`, then `hc send --if idle`), so the person lands on that screen.
- **Op `utility {name}`** returns `{argv}`, or errors with "Pi has no /<name>".
- A command of Pi's that is named like a built-in stays hidden.


## v3.1: hand-off watch, session conflicts, report senders (feedback round 1)

## ChatState

```ts
phase: … | "conflict";               // new value: another live writer has the session; the agent is not started
  // The terminals in `handoff` and `conflict` are addresses on the host's machine: for a host on a server, the mod adds the server's name.
handoff: { argv: string[]; terminal: string | null; since: number } | null;
  // set by `handoff` (argv = the TUI command, terminal = null until `handoff_started`), cleared on resume
conflict: { chat: string | null; terminal: string | null; pid: number } | null;
  // chat/terminal/pid of the other chat's host (from its session lock: a live holder is its pid with the
  // start time the lock records, `stamp`). chat may be this same chat: a second host of it, whose claim
  // this one didn't see ("One host per chat": it's in another state dir, or was deleted), which the mod's
  // sweep ends. If that lock has no `stamp`, its pid must still run `serve --chat` for the chat;
  // chat: null = Pi has the session open outside a chat, as in a terminal (extension/herdr-chat-lock.ts)
queue: { steering: string[]; followUp: string[];
         steeringFrom?: (string | null)[]; followUpFrom?: (string | null)[] };
  // aligned with the texts: the `from` of an `hc send` report (e.g. "t7 review"), null = the user. Present only when some entry has a sender.
```
`handoff` and `conflict` flush immediately (like `phase`).

## Ops

| op | args | data | notes |
|---|---|---|---|
| `handoff` | | `{sessionFile, argv}` | as before, plus: `state.handoff` is set and the host watches the hand-off. Pi's argv is now `["env", "HERDR_CHAT_HANDOFF=<stateDir>/handoff/<chat>.json", "pi", "--session", <file>]`. Asking again during a hand-off returns the same argv. Refused in `conflict` |
| `handoff_started` | `terminal` (the TUI terminal's hc address on the host's machine: `t9`, not `box/t9`) | `{}` | from then on the host polls `hc get <terminal> --json` every 2 s. Idempotent: a reloaded mod can send it again. Error if not in a hand-off |
| `resume` | | `{}` | works at any time. From a hand-off: reads `<stateDir>/handoff/<chat>.json`; if its `sessionFile` differs and exists, resumes that one (registry updated, an info notice). Waits up to 3 s for the TUI to end. If it still runs then: an error if it holds the session's lock, and the hand-off goes on; else resumes anyway with a warning notice. In `conflict`: re-checks, stays in conflict (no error) if still held |
| `take_over` | | `{}` | in `conflict` with another chat: connects to it through its registry, sends `shutdown` (unless that host is already ending), waits for its pid to exit (15 s), then opens the session. Errors: "…outside a chat (terminal t7, pid N). Quit it there, then use resume." when `conflict.chat` is null; "Can't reach the other chat…" / "…did not close…" |
| `new_session` | | `{}` | in `conflict`: leaves it and starts a new session. Fails if the user's Pi arguments (`--continue`) make Pi open a session that another Pi has open |
| `switch_session` | `path` | `{}` | a path another chat holds → stops the agent, phase `conflict` on that path (timeline emptied). In `conflict`: tries `path` |

## Requests that overlap a restart

Pi takes up to 2.5 s to exit after the host stops it.
The host starts the next Pi only once the old one has exited, so that two never write one session.
The phase is `starting` from the moment the host stops the old Pi until the new one is ready or has failed to start.
If other requests come in that time, what runs in the end depends on the last one that starts or stops Pi.
The host answers the requests like this:

- The requests `resume`, `/reload` and `take_over` are answered once the last Pi is ready, even if another request started it.
  After 30 s, the host answers them anyway.
  The same holds for `new_session` and `switch_session` if the chat was in `conflict`.
- If a later `handoff` wins, the host answers all of these without an error, and the phase is `handoff`.
- A `send` waits for the last Pi too, and so do built-in commands such as `/name` and `/model`, the requests `set_model`, `set_thinking`, `set_name`, `compact`, `models`, `set_favorite` and `fork_points`, and the session changes `new_session`, `switch_session` and `fork`.
- All the requests above fail if the last Pi fails to start.
- A `take_over` also fails if a `switch_session` moves the chat to another session while the other chat closes.
- A `handoff` stops Pi, and so does a `switch_session` if another chat holds the session.
  If another request starts or stops Pi in the meantime, they fail with "Another request replaced this one while Pi was stopping."

A session change through Pi (`new_session` or `/new`, `switch_session`, `fork`) keeps the same Pi.
Pi takes a prompt during the change on the session that it leaves.
The new session doesn't receive the prompt.
So the host holds each request that talks to Pi and comes in during the change.
It passes them on once the change has ended:

- A `send`, a built-in command, and the requests listed above wait, and then go to the new session.
  If the change fails or an extension cancels it, they go to the session that the chat still shows.
  If the change takes longer than 30 s, as when an extension waits for an answer to a dialog, they fail with "Pi is still changing the session."
- A second session change waits for the first.
- A `handoff` waits too, so the terminal UI opens the new session.
- The requests `abort` and `dialog_answer` don't wait.
- A request that restarts Pi, such as `/reload`, doesn't wait either: the later request wins, as above.

## Hand-off watch (host)

- `terminal` reported: `hc` says `finished` or `not_found` → wait until the TUI pid (from the hand-off file) and any process on the session are gone → resume by itself. `hc` errors 5x in a row → falls back to the process watch below.
- No terminal within 60 s: resume when no live process is on the session: the hand-off file's pid, else a `ps` scan for a pi process whose argv has the session (the argv's last arg).
- Independent of clients: works with no mod connected.
- Refused ops in `handoff`: "Pi is open in the terminal UI (terminal t7). Quit it there, or use resume (Return to chat) to come back."
- Refused ops in `conflict`: "This session is open in another chat (terminal t7). Go to that chat, or use take_over to move it here." / "This session is open in Pi outside a chat (pid N). Quit it there, then use resume."

## Built-ins

`transcript` (handler `client`, "Show the plain transcript"), after `copy`.

## Host env (tests, tuning)

`HERDR_CHAT_HC` (hc binary, default `hc`), `HERDR_CHAT_GH` (gh binary, default `gh`), `HERDR_CHAT_PR_POLL_MS` (how often the host asks for the pull request, by default as `host/pullrequest.ts` says), `HERDR_CHAT_HANDOFF_POLL_MS` (2000), `HERDR_CHAT_HANDOFF_GRACE_MS` (60000), `HERDR_CHAT_PLATFORM` (the OS whose clipboard and image tools the host uses, default Node's `process.platform`: the tests run Linux's on any machine).

The chat sets `PI_CHAT_HOST_ENV` to the names of the variables that it starts the host with, separated by commas.
The host needs them for the command that starts it again (`host/resume.ts`), and reports no such command without this variable.

## Notes for the mod

1. Send `handoff_started {terminal}` right after `hc run` returns the TUI's address, and again after a reload if `state.handoff` is set. You can drop the mod's own TUI watch and its `resume` on exit: the host resumes by itself.
2. The settings' `pi.tui` replaces the program after the `env K=V…` prefix (Pi's argv starts `env HERDR_CHAT_HANDOFF=…`).
3. Show the "Return to chat" banner from `phase === "handoff"` / `state.handoff`. Show the conflict banner from `state.conflict`. When `conflict.chat` is set, it offers "Go to that chat" (registry `<chat>.json` → its terminal) and "Take over" → `take_over`. Otherwise it offers "Check again", and "Go to that terminal" too when `conflict.terminal` is set.
4. After `take_over`, the other chat's host sends `bye {reason: "shutdown"}` and exits. Its mod should treat that as the chat being closed.
5. Report cards: the queued user item keeps `from` (source `queued`), and the queue chip can read `queue.steeringFrom[i]`.

## v3.2: the steering and follow-up lanes

Steering goes to the agent as before. **Follow-ups are held by the host**: a
`send {mode: "followUp"}` while the agent works never reaches the agent. When
the run settles, the host sends the oldest one as the next prompt (its user
item has `source: "queued"`), one per run: the next waits for that run to
settle. Between them the terminal status stays `working` (no `done`).

- **Stopped or failed run:** the follow-ups are not sent. `abort` returns them
  in `restored`, after the steers. A run stopped from elsewhere, a failed run,
  an agent exit, `resume`, a conflict: they go to `state.editorText` (the
  composer).
- **Rejected message:** a `send` the agent rejects fails with the agent's
  error, and the client puts its draft back. Rejected after `send` answered
  `pending` (no error left to fail with), a composer message's text goes to
  `state.editorText` instead (its text only: image chips are not returned),
  as it does if the agent exits before replying; one from another sender
  (`source: "external"`, `from`) does not. A queue row moved (`queue_move`)
  and then rejected goes back the same way. A `send` that times out or loses
  the link may still have gone through: the client gives the draft back and
  says so.
- **Idle:** `mode: "followUp"` just sends. A held command (`/compact`, `/name …`)
  runs when its turn comes; one that answers without a run lets the next go.
- **Reconnect:** the held follow-ups are in `state.queue`, so a snapshot has them.
- **Host restart:** they live in the host's memory only and are lost, like the
  steers in the agent's queue (the agent restarts too).

### ChatState

```ts
queue: {
  steering: string[]; followUp: string[];          // the texts, oldest first; followUp = the agent's own, then the host's
  // Present when a lane has something, aligned with the texts:
  steeringIds?: (string | null)[]; followUpIds?: (string | null)[];  // the host's message id; null = not the host's (no ×, ⇄ or edit)
  steeringRemovable?: boolean[]; followUpRemovable?: boolean[];      // the host can take it back now (show ×, allow edit and ⇄)
  steeringFrom?: (string | null)[]; followUpFrom?: (string | null)[]; // as in v3.1
};
```

The host can take a steer back (the adapter's `canRemoveQueued` / `removeQueued`) while every entry of Pi's queue is the host's, because it then has their texts and images.
It sends `clear_queue`, then sends the other steers again, in order.
Held follow-ups can always be taken back.

### Ops

`message`, not `id`: `id` is the request's own.

| op | args | data | notes |
|---|---|---|---|
| `queue_remove` | `message` (an id from `state.queue`) | `{}` | the row's ×. Errors: "That message is no longer queued", "Pi can't take back a message it already has…", "Too late: Pi already took that message." |
| `queue_edit` | `message` | `{text, images: string[]}` | the row leaves the queue; the client puts `text` and the image paths in the composer. Sending again queues it anew |
| `queue_move` | `message`, `to: "steer" \| "followUp"` | `{}` | the row's ⇄. A follow-up is sent as a steer now; a steer the agent gives back joins the follow-ups' tail. Already in that lane: nothing happens |

## v3.4: the branch (additive)

### ChatState

```ts
git: { name: string;             // the branch, or the short commit when detached
       detached: boolean }
   | null;                       // null: the folder isn't in a repo (or there's no git)
```

The host (`host/git.ts`) reads it when the agent starts, when a run settles
(a repo the agent made), and when the repo's `HEAD` changes, so a switch
from the agent's bash or another terminal shows without a turn. Read-only:
no op switches branches. The mod shows it at the right end of the hint line
under the composer; a click copies it.

The folder is the one that the host's process is in (`host/workdir.ts`).
It starts as the chat's folder.
When the agent's `edit` or `write` succeeds on a file in a repo, the host moves its process to the top of that repo.
Herdr reports that folder as the chat terminal's `foreground.cwd`, so herdr-gitview shows the repo that the session works in.
A file outside any repo leaves the host where it is.
When the folder is gone, as a removed worktree is, the host goes back to the chat's folder: it looks when a run ends and when the branch watch finds no repo.
A session that the chat opens, at start or by a switch, puts the host in the repo of its last such write that still exists.
A session without one, such as a new session, leaves the host where it is.
Pi keeps the chat's folder, and the host reads a relative path in a tool call against it.

## v3.5: updates (additive)

- **The host's build.** `welcome.host` is `{pid, version, release, build, startedAt}`: `version` from package.json, `release` as in the registry, `build` a hash of the host's own code (`host/build.ts`), `startedAt` the process start (ms). The host computes `build` as it starts. So after an install has replaced the files, `build` still names the code that the host runs. The command `herdr-chat-host build` prints `{version, release, build}`; an install writes them into `config.json` with `installedAt` (ms): `bin/install` into the server's `~/.local/state/pi-chat/config.json`, and the app tests into `mods/pi-chat/config.json`.
- **An outdated chat.** A host that started before `installedAt` and whose `build` or `release` differs is older than the install. A host started after the install never counts, so in a clone, edited code isn't an update until the next install. The chat (`mods/chat/update.js`, one `Updater`) restarts it on the same session (`shutdown`, then a new host, as `healHost` does) once the person asks (Restart in the chat's bar, or `/reload`) and the chat is quiet: idle (or the agent exited), no dialog, nothing queued, no live terminal that this host's agent started with `hc run` (what runs there reports to the host's terminal). One try per install build.
- **Shutdown** cuts a client that doesn't close its side within 500 ms, so a restart never waits on a client.

## v3.7: image sizes (additive)

- Items with saved images carry `imageSizes`: user items next to `imagePaths`, tool items next to `images`. Entry `i` is the pixel size `{w, h}` of path `i` as `image()` draws it, read by the host from the image's header when it saves it (`host/imagesize.ts`: PNG, JPEG, GIF, WebP; a JPEG whose EXIF orientation turns it a quarter, 5–8, has w and h swapped). It is `null` when the header can't be read. Inside the host an item keeps one `{path, size}` list (`imageFiles`); `toWire()` splits it into these arrays.
- The mod draws each thumbnail at that aspect ratio from the first frame (`cards.js` `images()`), within 320 × 320 points and 60 % of the column, never enlarged. A row with images then has its final height when it first appears, so the rows above it never jump. The size also goes to the viewer when a thumbnail is enlarged.
- The composer's images carry theirs too: `clipboard_image` and `attach_image` answer `{path, size}`, the size read from the attachment's bytes. A chip keeps its fixed 64 × 48 box (the composer's height doesn't wait on the host's answer), so its size only goes to the viewer when the chip is enlarged. A message sent with chips gets sizes as any user item does, from the images the host saved for it.
- The mod can't read raster files itself (the manifest grants no `fs.read`). An image without a size (a `null`) gets a 16:10 box as wide as a thumbnail may be, and the viewer opens it at a 1600 × 1000 guess. SVGs (mermaid blocks) are still sized by the mod, from the file's `viewBox`.

## v3.8: several skills per message

- A user item names its skills as `skills`, in the order typed. The item's `text` is what the person wrote after all of them.
- `send` takes any number of leading skill commands (`/a /b text`). The core splits them once, by the chat's `skill` commands, and the adapter gets that split with the message (`Prompt.lead`, providers/types.ts): what the timeline shows and what the agent runs are the same skills. A skill named twice runs once.
- How Pi gets them is under **Skills** in "Item (timeline)". A Pi skill whose file Pi doesn't give or can't be read refuses the message (`send` fails, the item goes): it is never sent without it.

## v3.9: a restart keeps the conversation (additive)

### ChatState

```ts
historyPending: boolean;   // the agent is starting on a session whose history isn't in the timeline yet
```

- **The host.** `true` from the moment the host starts (a client can connect before it has the session) until the history is in: the snapshot that carries the history also carries `false`, so a client never sees it end ahead of the history. It ends without a history too: a new chat with no session, a history that failed to load (the warning says why), a conflict, an agent that exits or fails to start.
- **The mod.** A snapshot with `historyPending` while the chat already shows a conversation (a restarted host: an update's restart, `healHost`, `/reload` on an outdated host) keeps the items on screen and takes only the state (`Store.held`). Patches meanwhile change only the state: the new host's item ids are its own. The next snapshot without it replaces the items. A chat that shows nothing yet takes the empty timeline as before.
- **Large sessions.** Pi's `get_entries` answers the whole session on one line, which for a long one is over the 8 MiB record cap. The host frames Pi's output up to 64 MiB (`MAX_REPLY_BYTES`, framing.ts). An event over 8 MiB is still dropped as before.
- **Pins.** A chat is in Herdr's agents list as its host's terminal, and a pin ends with its terminal. The mod remembers whether its host was pinned and pins the next host it gets (`keepPin`, main.js), however the old one ended.

## v3.11: hiding the cost (no wire change)

With `"cost": false` in the person's settings.json, the chat hides the cost: the footer's chip and tooltip, and each run's footer row (`main.js` `costShown()`).
The chat reads the setting when it opens and on each host welcome (`update.js` `Updater.cfg`, `connection.js` `readConfig`).

## v3.12: the sender of a user message

- **The host decides it, once** (`host/sender.ts` `senderOf`, applied by the timeline as it adds a user item, live and from `history()`). A user item's `from` is set when the message is not the person's:
  - an `hc send` sender: the `<hc from="…">` envelope's, whichever way the message came (the host's terminal, an extension, the agent's history);
  - the sender the adapter names for a message the agent's own route brought in (`user_message.from`; `source: "extension"`): `"an extension"` for a Pi extension's `sendUserMessage` (the only user message nobody sent that Pi's RPC mode has).
  Without `from`, the message counts as the person's: its `source` is `composer`, `queued` or `external`.
  The source `external` means an `hc send` without an envelope, a send the chat stopped tracking, or a message too large to show.
- **History.** Pi's session stores no sender on a user message, so after a reload an extension's message shows as the person's (a bubble); an `hc` report keeps its sender (its envelope is in the text).
- **The envelope never reaches a client.** The host strips `<hc …>…</hc>` from a user item's `text`, and from queued texts (`queue.steering`, `queue.followUp`, the sender in `…From`).
- **The mod follows one rule** (`cards.js` `user()`): a user item with `from` is a report card ("from t7 review", "from an extension"), folded to its first lines when long, its text one view per paragraph, with copy but not Edit and resend; else a bubble. The mod parses no message text.
- **`hc read`.** The transcript prints a user line with a sender as `> [t7 review] text`.

## v3.13: text goes back to the chat view that it came from (additive)

Several Macs can show one chat, and each has a composer of its own.
So `state.editorText` differs per client: the host (`host/editortext.ts`) gives each text to one chat view only, in its patches and snapshots.

- **The chat view's id.** The mod sends `view` in its `hello`: an id that it makes when the chat opens, and keeps when it reconnects.
  For a client that sends none, such as `inspect`, each connection counts as a view of its own.
- **Who gets a text.** Unsent text goes to the view that sent the message.
  If that view isn't connected, the text goes to the connected view that sent the last request.
  Text from an extension goes to that view too.
  While no view is connected, the text waits for the next one that connects.
- **The last request** is one that the person made.
  The mod sends `ack_editor_text`, `set_theme` and `sweep_attachments` by itself, so they don't count, and neither does a `send` for another sender (`source: "external"`, `from`).
- **Until the view confirms it.** The host keeps the text until that view calls `ack_editor_text`.
  If the view disconnects first, the text goes to another one by the same rule.
  After a reconnect, the mod confirms again a text that it already has.
- **`abort`.** Its `restored` holds the queued texts that go to the view which asked, by the same rule.
  The others go to the `editorText` of their own views.

## v3.14: a suggestion for the next prompt (additive)

- **The state.** The field `suggestion` holds the prompt that the person is likely to send next, or null.
  Once a run has ended with a reply, our extension `extension/pi-chat-suggestions.ts` asks a model for the next prompt (providers.md).
  Pi's adapter sets the field from the extension's answer.
  The host drops it when a run starts, when the agent exits and when the session changes, as it drops the statuses.
  A suggestion can come before Pi says that its run has ended, so the host keeps one that comes while the chat works.
  The extension adds each call to the session's usage, and the host reads the session's cost again when a suggestion comes.
- **The mod.** While nothing is typed and no run works, the composer shows the suggestion in grey, in place of its placeholder.
  Tab puts it into the composer.
  Once the person has typed into the composer, the suggestion doesn't show again in that chat view.

## v3.15: a closing question (additive)

- **The state.** The field `closingQuestion` holds the question that the agent ended its work with and its likely answers, or null.
  The first answer is the one that the agent recommends.
  The agent asks with the tool `ask_closing_question` (providers.md), which returns at once.
  The host reads the question from the tool's result, and sets the field once the last message of the run has followed it.
  A run that was stopped or failed leaves no question.
- **When it goes.** The host drops the question when a run starts, and when the agent takes in a message while it works, since that message may be the answer.
  The question belongs to the conversation.
  So the host reads it again from the session's history when it loads one: after a restart, `/reload`, `/resume` or a fork.
- **The mod.** While the phase is `idle` and no dialog is open, the chat shows the question above the composer, with a button for each answer.
  A click sends the answer with `send`, as a typed message, and leaves the composer's text as it is.
  While the buttons show, the composer doesn't show the `suggestion`.
  The extension `pi-chat-suggestions.ts` asks for none after such a run.

## v3.16: jumping to any turn (additive)

- **A turn** runs from one user item to the next.
  A message from another agent or an extension starts one too, as it does for a run's footer.
  Items before the first user item belong to no turn.
- **`turns`** lists them all, from the host's timeline, so it has the turns that the client hasn't loaded.
  The `id` is the user item's.
  The `prompt` is the message as typed, or `"2 images"` for one without text.
  The `reply` is the last answer in the turn that is finished and was neither aborted nor ended by an error.
  It is absent if there is none.
  Both are previews of plain text on one line.
  The reply loses its Markdown markup.
- **When to ask again.** The list isn't in the snapshot, and the host doesn't push it.
  It changes with a snapshot, a `remove`, a new user item, and an assistant item that is no longer `streaming`.
  The mod notes that its list is out of date and asks again the next time it needs it (`main.js` `listTurns`).
  The minimap needs it at once for a new prompt, and at the end of a run for the replies.
  It doesn't ask while the whole conversation fits in the pane, and asks again 30 s after a failure.
- **`history` with `around`** gives a page with that item in it, mostly what follows it.
  It fails if the host doesn't have the item.
- **The mod** keeps the newest items and applies patches to them as before.
  A page that doesn't reach them is held apart (`Store.page`), and the timeline shows only that page.
  At its ends the mod asks for more, with `before` and `after`.
  Once the page reaches the newest items, the two become one list.
- **After a lost connection**, the snapshot of the same host process has ids that the mod knows.
  The mod then keeps the earlier items it has, so the person keeps their place.

## v3.17: a chat that the agent proposes (additive)

- **The tool.** The agent calls `propose_chat` (`extension/open-chat.ts`), which checks the folder and the message, and returns at once.
  Its result carries the proposal with an `id` of its own, so the session keeps the whole first message.
  Once the call has ended, its item's `detail` has the type `proposal`.
  The mod draws it as a card of its own, outside the groups of tool calls.
- **The outcome.** The host writes what the person did to `<stateDir>/proposals/<id>.json`, and puts it on the item.
  The file belongs to the proposal, not to the chat or the session: another chat can open the session, and a fork has a copy of the call.
  Only the first outcome counts, and the host writes it before a tab opens.
  So a second click, or a click in another chat with the same proposal, never opens a second tab.
- **Start.** `start_proposal` checks the folder again, and asks a mod for the tab with `background: true`: the mod of the view that asked, if it can.
  The state is `starting` until the new chat has taken the first message, then `started`.
  If the message may be missing there, `problem` says why, and the card still holds the message.
  If the host can't read the outcome's file, the state is `open` with a `problem`, and the card has no buttons.
  If the tab can't open, such as when the folder is gone, the request fails and the state stays `open`.
- **The new chat's host.** Herdr doesn't run a mod in a tab that it hasn't shown yet.
  So the mod that opens the tab in the background also starts the new chat's host, and disconnects once the host answers.
  It then adds the host's hidden pane to the new tab and labels the host, so that Herdr shows the new chat's status before anybody opens the tab.
- **A started card** leads to the new chat's tab.
  If the tab was closed, it opens the chat again.

## v3.18: when a tool call began to run (additive)

- **`startedAt`** on a tool item is set once the call runs, and stays after it ended.
  The item's `ts` is earlier: it is when the agent began to write the call.
  A call may also wait for the calls before it.
  Calls from the session's history have no `startedAt`.
- **The mod** counts the seconds of a running call from `startedAt`, and names the call that started last if several run.

## v3.19: a subagent's conversation (additive)

A chat view can show the conversation of a subagent in place of the chat's own.

- **Which ones open.** The widget with the key `subagents` has a line for each subagent, and `opens` says for each line which subagent it opens.
  It is `null` for a subagent that can't be opened, because it hasn't started yet or doesn't save its session.
  The host opens only subagents that the extension has named.
  Their session files stay in the host: no record names them.
- **`open_subagent`** makes the host send this client the conversation, and close the one that it had open.
  The record comes before the request's result, and has the newest items, as a snapshot does:

  ```ts
  { t: "subagent"; subagent: string; name: string; state: { phase: "working" | "idle"; cwd: string | null }; items: Item[]; hasOlder: boolean }
  ```

  The `cwd` is the folder that the subagent works in, once its file says so.
  The host sends the record again if the subagent goes on in another file, as when another session resumes it.
- **What is new** comes to each client that has the subagent open:

  ```ts
  { t: "subagent_patch"; subagent: string; state: { phase?; cwd? }; upsert: Item[]; remove: string[] }
  ```

  Both records have no `seq`, and their items are never deltas.
  Pi writes a message to the file once it is finished, so no item is ever `streaming`.
- **The items** are built from the subagent's session file (`host/providers/pi/tail.ts`), which the host reads again every 300 ms (`host/subagents.ts`).
  The file also has what came before a compaction, so the timeline shows that too.
  A user item has `from: "the main agent"`.
  A tool without a result stays `pending` while the subagent works, and becomes an `error` once it has ended.
- **`history`, `turns` and `tool_output`** are about the open conversation if they name its `subagent`.
  They fail if no client has it open.
- **A chat that the subagent proposed** has the same card there as in the chat (v3.17), and `start_proposal` and `dismiss_proposal` take its item too.
- **`close_subagent`**, another `open_subagent` or the end of the connection ends it for this client.
  The host stops reading the file once no client has it open.
  It keeps what it has read for ten more minutes.
  After a lost connection, the mod asks for the subagent again, and within that time the items have the same ids, so the person keeps their place.
- **If the file can't be read,** `open_subagent` fails with the reason.
  If that happens later, the conversation ends with a notice that says so.
- **A subagent that has ended** stays open, and leaves the list.
  The host remembers it until it stops, so that a client can open it again after a lost connection.

## v3.20: the summary behind a notice (additive)

- **`summary`** on a notice item is what the agent wrote in place of messages that it no longer sees, as Markdown.
  The notice of a finished compaction has one, and so has "Continued from another branch.", if pi wrote a summary of the branch.
- **The mod** shows it once the person clicks the notice, and hides it on another click.

## v3.21: an answer that closes the chat (additive)

- **The field `closesChat`** of `closingQuestion` is the text of the one answer that closes the chat instead of being sent.
  It is missing if no answer does.
  A question with it can have a single answer.
- **The mod** closes the chat's tab with `tab.close` on a click on that answer, and does not send anything to the host.
  If the tab also holds panes besides the chat's and its host's, the mod closes only the chat's pane with `pane.close`.
  The host then ends, as it does when the person closes the chat by hand.
  The mod doesn't pass `confirmed`, so Herdr asks first if the tab is the last one in its space.
