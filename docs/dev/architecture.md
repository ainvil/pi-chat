# Architecture

A chat has two halves.
A **host** process runs pi.
**Mods** in the Herdr app draw the chat and tell the host what you do in it.

```
Herdr tab
 ├─ mod pane "pi-chat"   mods/pi-chat   (GPUI, JS: timeline, composer, dialogs, pickers)
 │      │  WebSocket on 127.0.0.1, a token, JSON records (protocol.md "Transport")
 └─ hidden pane: a herdr-core terminal (outlives the window)
        └─ herdr-chat-host  (TypeScript, Node 24+)
               └─ pi --mode rpc
```

Both halves run on the same machine today.
The goal is a host on a server, with the mods in the app on a Mac.

## The host (`host/`, `bin/herdr-chat-host`)

- Runs in a herdr-core terminal, so it keeps running when the window closes,
  and Herdr lists it as an agent: status, notifications, `hc send`, `hc read`.
- Its core (`chat.ts`, `timeline.ts`, `commands.ts`) doesn't talk to Pi itself.
  The adapter in `host/providers/pi/` turns Pi's protocol into normalized events, and the core turns those into the timeline.
  For the events and the commands between the two, see [providers.md](providers.md).
- Supervises Pi in its own process group, and keeps the timeline,
  the queue and the dialogs. A mod that reconnects gets a snapshot, then
  patches (`server.ts`).
- Renders for the wire (`render.ts`): code highlighted with highlight.js,
  Mermaid turned into a self-contained SVG, diffs and tool output as lines.
- Reports Herdr status with OSC 7501, turns `hc send` input on its stdin
  into messages, and prints a plain transcript for `hc read` (`terminal.ts`).
- Claims its chat first: one host process per chat, a second one refuses
  (`claim.ts`; protocol.md "One host per chat"). So two starts at once (a restart's
  two paths, two windows, a stale terminal list) give one host and one Pi on the session.
- Writes the chat registry and a lock on the session file (`registry.ts`).
  The Pi extension `extension/herdr-chat-lock.ts` takes and checks the same lock for Pi in a terminal.
  So a chat doesn't open a session that Pi has open in a terminal, and Pi warns about a session that a chat has open.

## The mods (`herdr-app/mods/`)

| Mod | What it does |
|---|---|
| `pi-chat`, from the folder `chat` | The chat itself. It only draws and sends ops; slow work goes through the host. Its keys: [`herdr-app/mods/chat/KEYS.md`](../../herdr-app/mods/chat/KEYS.md) |
| `new-pi-chat`, from the folder `new-chat` | The command `mod.open:new-pi-chat`, which opens a chat in a new tab, in the focused terminal's folder. Herdr's command palette lists it as "New pi chat" |

The chat takes its host's terminal from the registry's `terminal` (`connection.js` `registeredHost`), never from the first terminal that carries the chat's label.
The chat acts on that terminal when it hides the pane, sets the labels, marks the chat as seen or restarts the host.
If a host that the chat started ends before the chat has connected to it, the chat shows the last lines that the host printed (`connection.js` `checkStart`).
After a crash, the chat can read these lines for about 2 s, until herdr-core starts a shell in the host's terminal.
It also shows an error if the host isn't in the registry after 60 s.
Either way, the chat doesn't start another host until the user clicks Retry.
Every 30 s, each open chat looks for leftover host terminals and ends them (`main.js` `sweepOrphans`): a host whose chat has no pane any more, a second host of a chat, and a shell that herdr-core started in place of a host.

## The SSH forward to a server

A host listens on `127.0.0.1` only.
So the app can reach a host on a server only through an SSH forward, which is a port of the Mac that leads to the host's port on the server.
The function `withForward` in `herdr-app/mods/chat/forward.js` opens the forward and passes the port to a function that connects to the host.
Once that function is done, `withForward` ends the forward, and the connection to the host stays open.
The chat view doesn't call `withForward` yet, because it can't open a chat on a server yet.

- All chats on a server share one `ssh` process.
  It runs in the background, and ends by itself ten minutes after the last chat on that server has closed.
  If that chat's host hangs, the `ssh` keeps the chat's connection and runs until the host has ended.
- If that `ssh` has ended, the next chat that connects starts a new one.
- Before a chat connects, `withForward` checks that the host answers.
  Without this check, each try to connect to a host that hangs would leave a connection behind in that `ssh`.
  In the end, the `ssh` would run out of open files, and no chat on the server could connect.
- If `ssh` can't log in, `withForward` throws an error with the message from `ssh`.
  If Herdr doesn't reach the server over SSH, the error says that a chat needs an SSH connection.

## Beside herdr-chat

Herdr-chat can be installed in the same app and can run on the same server.
So everything that the two programs would share has a name of our own:

| What | Our name | What would happen with herdr-chat's name |
|---|---|---|
| The installed mods | `pi-chat`, `new-pi-chat` | Only one of the two programs could be in the app. |
| The key contexts and key actions | `PiChat…`, `pichat_…` | A key that the user sets for one program would also work in the other's chats. |
| What the chat view registers for all mods (`transport.js`, `main.js`) | `pi-chat.links`, `pi-chat.builds`, `pi-chat.hiddenPaneFallback` | Each program would close the other's connections whenever the app reloads its mod. |
| The data folder in the app home, and the host's default state folder | `data/pi-chat`, `~/.local/state/pi-chat` | Both programs would write to one set of chats, settings and images. |
| The labels on the terminals | `pi-chat.chat`, `pi-chat.tui`, `pi-chat.sync`, `pi-chat.editor` | Herdr-chat would end our hosts, because it doesn't know their chats. |

All other names are still herdr-chat's, so that git can match its fixes to our files.
Two of them must stay, because herdr-chat's host and its lock extension use them too:

- **The name of the session lock,** `<session>.herdr-chat.lock` (`host/registry.ts` `lockPath`).
  With it, neither program opens a session that the other one has open.
  One gap is left: herdr-chat's host takes the lock only after its Pi has opened the session, so until then our host finds the session free.
  Our chat then says which terminal has the session.
  It can't take the session over, because it looks for the other host in our data folder.
  The user has to close the session in herdr-chat first.
- **The variable `HERDR_CHAT_HOST`,** which a host sets for its own Pi.
  It tells herdr-chat's extension that this Pi runs in a chat, so the extension does nothing there.
  Our extension `pi-chat-subagents-processes.ts` checks the same variable, so it also shows its lists in herdr-chat's chats.

If both programs have installed their lock extension, Pi loads both, and each one asks for itself.
So a person who starts Pi on a session that a chat has open, and who wants to keep Pi open, answers the same question twice.

## The hidden host pane

The host's terminal is a pane of the chat's own tab, marked `hidden: true` in
Herdr's layout document. Herdr counts it as the tab's agent but never draws
it, so a split of the chat tab looks like any other. No Herdr command hides a
pane, so the chat writes the flag itself (`doc.set`), once per host, timed
around Herdr's own half-second reads of the document. If a Herdr version
drops the flag, the chat falls back to a 0 px pane and says so once. The
whole story: [research/split-glitch.md](research/split-glitch.md).

Closing the chat's pane closes the tab: the host watches the layout document
on herdr-core's event stream and, once its chat's pane is gone, closes its
own pane and exits ([`host/panewatch.ts`](../../host/panewatch.ts)).
Quitting the app doesn't change the document, so the host keeps running.

## What an install has to do

There is no install script yet.
A script has to do this, with the app home in `$HERDR_APP_HOME`, else `~/.config/herdr-app`:

1. Copy `herdr-app/mods/chat/` to `mods/pi-chat/` in the app home, and `herdr-app/mods/new-chat/` to `mods/new-pi-chat/`.
   Herdr names a mod after its folder.
2. Write `mods/pi-chat/config.json` with the absolute paths of `host` (`bin/herdr-chat-host`), `node` and `pi`.
   To let open chats offer a restart after an update, it also needs `build` (from `herdr-chat-host build`) and `installedAt` (ms; protocol.md v3.5).
   The chat names the update by `version`.
   Take it from the tag of the [release](README.md#releases), because `package.json` doesn't have it.
3. Bind a key to `mod.open:new-pi-chat` in Herdr's `keys.json`.
4. Run `pi install <folder>/extension/herdr-chat-lock.ts`, with the folder that holds `host/`.
   Pi then loads the extension from there, because the extension uses the host's code.
   A copy in `~/.pi/agent/extensions/` doesn't find that code, and Pi then refuses to start.
   With the extension, a chat doesn't open a session that Pi has open in a terminal.
   Pi's TUI refuses to `/resume` a session that a chat or another Pi has open.
   If Pi starts on such a session (`pi --session <file>`, `-c`), it asks whether to quit.
5. Copy `extension/pi-chat-subagents-processes.ts` to `~/.pi/agent/extensions/`.
   With it, a chat lists the running subagents and workflows of [pi-subagents](https://github.com/tintinweb/pi-subagents) and the running processes of [pi-processes](https://github.com/aliou/pi-processes) above the composer.
   For the subagents and workflows, the extension needs pi-subagents 0.26.2 or later.
   It asks pi-subagents for the two lists, and older versions don't answer.
   If neither pi-subagents nor pi-processes is installed, the extension shows nothing, so a script can always copy it.

The app tests do steps 1 to 3 in a private app home.
The function `install_mods` in [`tests/e2e/lib.sh`](../../tests/e2e/lib.sh) does steps 1 and 2, and [`tests/e2e/run.sh`](../../tests/e2e/run.sh) binds the key.
