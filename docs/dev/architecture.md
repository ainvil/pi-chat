# Architecture

A chat has two halves.
A **host** process runs pi.
**Mods** in the Herdr app draw the chat and tell the host what you do in it.

```
Herdr tab
 ├─ mod pane "pi-chat"   mods/pi-chat   (the launcher, with the chat view of the host's release in it)
 │      │  chat view: GPUI, JS: timeline, composer, dialogs, pickers
 │      │  WebSocket on 127.0.0.1, a token, JSON records (protocol.md "Transport")
 └─ hidden pane: a herdr-core terminal (outlives the window)
        └─ herdr-chat-host  (TypeScript, Node 24+)
               └─ pi --mode rpc
```

The host runs on the machine of the chat's space: on a server, or on the Mac.
The mods always run in the app on the Mac.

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
- Tells herdr-core with OSC 7577 which command starts it again (`resume.ts`).
  After a restart of the server or of herdr-core, herdr-core 0.1.23 or later runs that command in the host's terminal, so the chat goes on without a click.
  It doesn't run it after `hc kill`, after the host's own exit or after a crash.
- Reports Herdr status with OSC 7501, turns `hc send` input on its stdin
  into messages, and prints a plain transcript for `hc read` (`terminal.ts`).
- Asks GitHub through `gh` for the pull request of the branch that the chat works on, and reports its state to Herdr as the chat's icon (`pullrequest.ts`).
  It asks when the agent starts, when a run ends and when the branch changes.
  In between, it asks every minute while the pull request is open, and every five minutes while the branch has none or a closed one.
  On the repo's default branch, with a detached HEAD or outside a repo, the chat keeps its last pull request, and the host asks for that one by its id.
  So the icon turns purple after a merge, even once the branch or its worktree is gone.
  The registry holds the pull request for the chat's next host.
  Another branch without a pull request, or another session, brings Pi's icon back.
  The branch of the chat's own folder doesn't, if the pull request came from another folder: the host starts in the chat's folder, and comes back to it when a worktree is gone.
- Claims its chat first: one host process per chat, a second one refuses
  (`claim.ts`; protocol.md "One host per chat"). So two starts at once (a restart's
  two paths, two windows, a stale terminal list) give one host and one Pi on the session.
- Writes the chat registry and a lock on the session file (`registry.ts`).
  The Pi extension `extension/herdr-chat-lock.ts` takes and checks the same lock for Pi in a terminal.
  So a chat doesn't open a session that Pi has open in a terminal, and Pi warns about a session that a chat has open.

## The mods (`herdr-app/mods/`)

| Mod | What it does |
|---|---|
| `pi-chat`, from the folder `launcher` | It finds the release that the chat's host runs, and shows the chat view of that release ([below](#the-chat-view-of-each-release)) |
| The chat view, from the folder `chat`, in `pi-chat/.views/<release>/` | The chat itself. It only draws and sends ops; slow work goes through the host. Its keys: [`herdr-app/mods/chat/KEYS.md`](../../herdr-app/mods/chat/KEYS.md) |
| `new-pi-chat`, from the folder `new-chat` | The command `mod.open:new-pi-chat`, which opens a chat in a new tab of the focused space, in the focused terminal's folder. In a space on the Mac, it opens a chat only if a host is installed on the Mac. Herdr's command palette lists it as "New pi chat" |

The chat takes its host's terminal from the registry's `terminal` (`connection.js` `registeredHost`), never from the first terminal that carries the chat's label.
The chat acts on that terminal when it hides the pane, sets the labels, marks the chat as seen or restarts the host.
If a host that the chat started ends before the chat has connected to it, the chat shows the last lines that the host printed (`connection.js` `checkStart`).
After a crash, the chat can read these lines for about 2 s, until herdr-core starts a shell in the host's terminal.
It also shows an error if the host isn't in the registry after 60 s.
Either way, the chat doesn't start another host until the user clicks Retry.
When herdr-core starts a host again after a restart, the terminal's `argv` is a shell's, so the chat knows this host by the `pid` in the registry (`connection.js` `runsHost`).
If that host can't start, the chat shows its last lines too.
Every 30 s, each open chat looks for leftover host terminals and ends them (`main.js` `sweepOrphans`): a host whose chat has no pane any more, a second host of a chat, and a shell that herdr-core started in place of a host.
It compares each host with the layout document of the host's own machine, and skips a machine whose document it can't read.

### The chat view of each release

A Mac can use several servers with different releases of pi-chat, and an open chat keeps its host until the person restarts it.
So the Mac holds the chat view of each release that a host runs, and each chat shows the view that belongs to its host.
The launcher ([`herdr-app/mods/launcher/main.js`](../../herdr-app/mods/launcher/main.js)) does this:

1. It finds the machine of the chat's space, and reads the chat's registry entry and `config.json` there.
   The release is the one in the entry, or the installed one if the chat has no host.
   If the server has no pi-chat, the launcher first installs it there ([below](#the-install-from-a-chat)).
2. If the Mac lacks that release's view, it runs its copy of `install.sh` with `--view`, which downloads the release's archive from GitHub and checks it against `SHA256SUMS`.
   The view never comes from the server, because a mod can run programs on the Mac.
   There is no download for a build of `main`, so the chat names the command that installs it.
3. It loads the view with `import()` and shows it as a view inside its own.
   Herdr lets a mod import only files of its own folder, and loads a mod again when one of its files changes, except in a hidden folder.
   So the views are in `.views/`, and a download leaves the open chats alone.
4. If the chat gets a host of another release, such as after an update, the view tells the launcher.
   The launcher then shows the view of that release, which takes over the draft and its images.
5. It marks the view with `touch`, once a day while the chat is open, and an hour after it loaded, it removes the views without a mark for 30 days.
   It doesn't ask which chats need a view, because it can't read the chats of a server that it doesn't reach.

Each release's view has its own copy of all modules.
What the open chats share is on `globalThis` instead: the links to hosts, and the SSH forwards that are opening.
The launcher numbers its loads (`pi-chat.loads`), so that a view closes the links of an earlier load, and not those of another release.
What the launcher needs from every release is in [protocol.md](protocol.md#what-the-launcher-uses).

## A chat on a server

A chat's tab is in the layout document of its space's machine.
The tab's props can't name the server, because all Macs share the props, and each Mac chooses its own name for the server.
So the chat looks for its pane in the document of every machine that the app lists (`place.js`), and takes the server from the document where it finds the pane.

On the Mac, the server's terminal `t7` is called `box/t7`, and the ids of the server's spaces, tabs and panes have the same prefix.
The server's document, its labels and its hosts leave the prefix out.
Inside the mod, every address and id has the prefix: `machine.js` adds it to what the server says, and takes it off for what the mod writes there.

For a chat on a server, the mod does these things on the server:

- It reads the host's registry, `config.json` and `settings.json` in `~/.local/state/pi-chat` there (`connection.js`). Only the text size, line height and column width come from the Mac's `settings.json` (`loadSizes()`).
  The path is relative, because `readTextFile()` doesn't expand `~`, and a relative path starts in the server's home folder.
- It starts the host with `hc run --on <server>`, without the Mac's folders (`--state-dir`, `--app-home`).
  The host then uses its default state folder.
- It connects to the host through the SSH forward (below).
- It hides the host's pane in the server's document (`hostpane.js`).
- It opens pi's own terminal UI there with `hc run --on <server>`, for `/tui`, `/login`, `/settings` and `/scoped-models`.
  While Herdr can't reach the server, it doesn't list the server's terminals, so the chat doesn't take a missing terminal for one that has ended.
- It sends the host the list of open chats from the server's document, so that the host keeps the pasted images of those chats.
- It opens a file from a tool card or a link in an editor on the server, with `hc run --on <server>` (`files.js`).
  The editor is `$VISUAL` or `$EDITOR` from the login shell there, or else `vi`.
  It is never herdr-nvim, which runs on the Mac.
- It copies the diagrams and images that the chat shows to the Mac with `hc exec --on <server>` (`copies.js`), because the app draws only files in its own folder.
  The copies are in `data/pi-chat/copies/<server>/<chat>/<host>/`, where `<host>` is the host's pid and start time: a new host saves other images under the same names.
  Herdr passes on at most 8 MB, so a larger file shows only its name.
  Every 30 seconds, each open chat looks for copies of chats that have no pane any more, and removes a chat's copies once two looks in a row agree.
  So the copies of the last chat that closes stay until another chat opens.
- It copies a pasted image and dropped files to the server with `hc put <the host's terminal> <file>` (`uploads.js`).
  On the Mac, it saves the clipboard's image to a temporary file first, because a mod can only read text from the clipboard.
  Of an image, the host then makes its own copy (`attach_image`). Any other file is named in the message by its path on the server.
  Herdr takes at most 8 MB, and the chat names this limit for a larger file.
  Herdr deletes the copied files once it no longer lists the host's terminal, so a file that isn't an image can be missing after the host has restarted.

The host on the server watches for its chat's pane too (`host/panewatch.ts`).
It reads the server's layout document from the core it runs in, which the app writes for that server's spaces.
Once the chat's pane is gone, the host exits.
It can't reach the app to close its hidden pane, so that pane goes with the host's terminal.

## The SSH forward to a server

A host listens on `127.0.0.1` only.
So the app can reach a host on a server only through an SSH forward, which is a port of the Mac that leads to the host's port on the server.
The function `withForward` in `herdr-app/mods/chat/forward.js` opens the forward and passes the port to a function that connects to the host.
Once that function is done, `withForward` ends the forward, and the connection to the host stays open.
The chat view calls it for each connection to a host on a server (`connection.js`).
The variable `PI_CHAT_SSH` names a program to run in place of `ssh`: the app tests run a stand-in (`tests/e2e/fake-ssh.mjs`).

- All chats on a server share one `ssh` process.
  It runs in the background, and ends by itself ten minutes after the last chat on that server has closed.
  If that chat's host hangs, the `ssh` keeps the chat's connection and runs until the host has ended.
- If that `ssh` has ended, the next chat that connects starts a new one.
- Before a chat connects, `withForward` checks that the host answers.
  Without this check, each try to connect to a host that hangs would leave a connection behind in that `ssh`.
  In the end, the `ssh` would run out of open files, and no chat on the server could connect.
- If the host doesn't answer, the error says why the server refused the connection, such as that the server forbids SSH forwards.
  Only the shared `ssh` learns that reason, so it writes its messages into a file in the data folder, `ssh-<server id>.log`.
  A new `ssh` starts on an empty file, and `withForward` empties the file again when no chat on the server is reading it.
- If `ssh` can't log in, `withForward` throws an error with the message from `ssh`.
  If Herdr doesn't reach the server over SSH, the error says that a chat needs an SSH connection.

## Beside herdr-chat

Herdr-chat can be installed in the same app and can run on the same server.
So everything that the two programs would share has a name of our own:

| What | Our name | What would happen with herdr-chat's name |
|---|---|---|
| The installed mods | `pi-chat`, `new-pi-chat` | Only one of the two programs could be in the app. |
| The key contexts and key actions | `PiChat…`, `pichat_…` | A key that the user sets for one program would also work in the other's chats. |
| What the chat view registers for all mods (`transport.js`, `forward.js`, `main.js`, the launcher) | `pi-chat.links`, `pi-chat.loads`, `pi-chat.sshReaders`, `pi-chat.sshOpenings`, `pi-chat.hostInstalls`, `pi-chat.hiddenPaneFallback` | Each program would close the other's connections whenever the app reloads its mod. |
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

A chat that opens another chat in a background tab adds that chat's hidden pane too (`main.js` `startHostOf`).
Herdr runs the new chat's view only once its tab is shown, and without the pane it wouldn't count the new chat among its agents until then.

Closing the chat's pane closes the tab: the host watches the layout document
on herdr-core's event stream and, once its chat's pane is gone, closes its
own pane and exits ([`host/panewatch.ts`](../../host/panewatch.ts)). A host
on a server only exits (above).
Quitting the app doesn't change the document, so the host keeps running.

The app can lose a close: if somebody else has written the document since the app last read it, the app drops its own change, and the tab is open again.
The other writer can be a chat that hides its host's pane, or another app on the same server.
So a chat whose pane closes opens a window that draws nothing ([`reclose.js`](../../herdr-app/mods/chat/reclose.js)).
For ten seconds, that window closes the pane or the tab again if it comes back, and then closes itself.

## What an install has to do

Two scripts install pi-chat, and both run on the Mac:

- [`bin/install`](../../bin/install) installs it in the Herdr app, from a checkout or from the archive of a release.
  The [README](../../README.md#install) says how to run it.
- [`bin/install-host`](../../bin/install-host) installs the host and the pi extensions on one server over SSH.
  The launcher runs it once a chat opens on a server that has no pi-chat, or one whose `config.json` has no `release` ([below](#the-install-from-a-chat)).
  If `bin/install` gets a server, it runs `bin/install-host` too, before it changes anything on the Mac.
  The button "Update" gives it one.
  So does a person who has to name `--node` or `--pi`, or who wants a newer `main` on a server.

The script `bin/install` does this:

1. From a checkout, it takes the tree of the newest release's tag, or of `origin/main`, with `git archive`, and runs `npm ci --omit=dev` there.
   It writes the file `VERSION` in that tree, as [`bin/pack`](../../bin/pack) does for an archive, and runs the `bin/install` in the tree.
   So the script always fits the files that it copies, also if the checkout is at another commit.
   For `main`, `VERSION` holds `main` and the commit instead of a version.
   The archive of a release has this file and the npm packages already, so the script starts with the next step.
   The script [`install.sh`](../../install.sh) downloads that archive, checks it and runs the `bin/install` in it.
   The host's npm packages are plain JavaScript, so the Mac can build them for a Linux server.
2. It checks the version of the Herdr app before it changes anything.
3. It keeps the host of the release in the hidden folder `mods/pi-chat/.host/` of the app home, with its npm packages, `bin/`, `extension/` and the file `VERSION`.
   The launcher runs the `bin/install-host` in that folder.
   The folder has to stay on the Mac, because GitHub has no download for a build of `main`.
4. It copies the launcher and `install.sh` to `mods/pi-chat/` in the app home, the chat view to `mods/pi-chat/.views/<release>/`, and `herdr-app/mods/new-chat/` to `mods/new-pi-chat/`, with [`bin/copy-mods`](../../bin/copy-mods).
   It removes the view that an install from before the launcher left in `mods/pi-chat/` itself.
   It also copies the file `VERSION` to `mods/pi-chat/`, because the launcher on the Mac can be older than the host on the server.
   The app then loads the mod again, and the open chats read `config.json` again.
   The app home is `$HERDR_APP_HOME`, else `~/.config/herdr-app`.
   Herdr names a mod after its folder.
   The command palette lists "New pi chat", so the script does not bind a key.

The script `bin/install-host` does this:

1. It checks the versions of Node and pi on the server, before it changes anything.
   With an older Node, a chat would show "Starting Pi…" for ever.
   It looks up `node` and `pi` in a login shell on the server, because a command over `ssh` often lacks the `PATH` of an interactive shell.
2. It copies the host, its npm packages, `extension/` and the file `VERSION` to a new folder `~/.local/share/pi-chat/installs/<version>-<time>/` on the server.
   An update never changes the files of an earlier install, because a running host loads `highlight.js` and `beautiful-mermaid` only when it first needs them.
   The link `~/.local/share/pi-chat/current` names the newest install.
3. It leaves the extensions that only a chat needs in that folder, because the host passes them to its Pi with `-e`.
   So they always come from the same install as the host.
   With `extension/pi-chat-subagents-processes.ts`, a chat lists the running subagents and workflows of [pi-subagents](https://github.com/tintinweb/pi-subagents) and the running processes of [pi-processes](https://github.com/aliou/pi-processes) above the composer.
   It also lists the subagents that wait for a free slot, and those that failed since the person's last message.
   A click on a subagent opens its conversation (protocol.md v3.19).
   For the subagents and workflows, the extension needs pi-subagents 0.26.2 or later.
   It asks pi-subagents for the two lists, and older versions don't answer.
   If neither pi-subagents nor pi-processes is installed, the extension shows nothing.
   The extension `extension/pi-chat-suggestions.ts` suggests the next prompt in a chat, but only once the chat's settings name a model for it (README "Configuration").
4. It runs `pi install ~/.local/share/pi-chat/current/extension/herdr-chat-lock.ts`.
   Pi then loads the extension from there, because the extension uses the host's code.
   A copy in `~/.pi/agent/extensions/` doesn't find that code, and Pi then refuses to start.
   Pi records the path with the link `current` in it, so the next install needs no change to pi's settings.
   With the extension, a chat doesn't open a session that Pi has open in a terminal.
   Pi's TUI refuses to `/resume` a session that a chat or another Pi has open.
   If Pi starts on such a session (`pi --session <file>`, `-c`), it asks whether to quit.

   In the same way, it installs the folder `extension/ask-user`.
   In a chat or in Pi's terminal, the extension in it registers `ask_user` unless another extension already provides it.
   The tool calls `ctx.ui.select()` for the choices and `ctx.ui.input()` if the person picks “Other…”.
   The extension has a folder with a `package.json` of its own because `pi config` can't turn off an extension that was installed as a single file.
   The script doesn't install the whole of `current` instead: an older release has no such `package.json`, and after its install Pi would refuse to start.
5. It writes `~/.local/state/pi-chat/config.json` on the server, with the absolute paths of `host`, `node` and `pi`.
   It also writes `release`, which tells the launcher which chat view a new chat gets.
   To let open chats offer a restart after an update, it also writes `build` (both from `herdr-chat-host build`) and `installedAt` (ms; protocol.md v3.5).
   The server measures both, so that the clocks of the Mac and the server can't disagree.
   The chat names the update by `version`.
   The script takes it from the file `VERSION`, because `package.json` doesn't have it.
   For `main`, it leaves `version` out, and the chat calls the update "the new pi-chat".
   If the script was given `--node` or `--pi`, it writes these options as `installOptions`, so that a chat updates pi-chat with the same ones.
   The script writes `config.json` after the earlier steps, so an install that fails leaves the chats on the previous install.
   After that, it removes the copies of our extensions that older versions of pi-chat made in `~/.pi/agent/extensions/`.
   A host from such a version finds no copies when it starts Pi again, so its chat has no lists and no suggestions until it restarts on the new host.
6. It removes the earlier installs that no running process names in its command line.

The launcher adds the icons for the states of a pull request to `programs.json` in the app home (`addIcons()`), once for each load of the mod.
The install doesn't do it, because the Mac may have no program that reads JSON.
An entry that is there already stays as it is.
If the file isn't valid JSON, the launcher leaves it alone and says so in Herdr's log.

### The install from a chat

The launcher ([`installHost()`](../../herdr-app/mods/launcher/main.js)) runs `bin/install-host` with the address that `hc machine ls` gives for the server, as the chat's SSH forward does.
Meanwhile, the chat says that it installs pi-chat.
If the install fails, the chat shows the script's message, and tries again only after a click.

If several chats open on the server at the same moment, one of them runs the install and the others wait for it.
The running installs are on `globalThis` (`pi-chat.hostInstalls`).
If the person closes the chat that runs the install, Herdr ends its timers, so its entry gets no new time.
After ten seconds, another chat then installs the host itself.
Two Macs don't know of each other's installs, so each one can install its host on the same server.
Each install has a folder of its own, and the last one to end is the one that new chats use.

### An update from the chat

A chat on a server looks for a new release, offers it and installs it ([`releases.js`](../../herdr-app/mods/chat/releases.js)):

1. Once a day for all chats together, a chat asks GitHub's API for the newest release.
   After a look that failed, it asks again an hour later.
2. The chat offers the release if it is newer than the `version` in the server's `config.json`, or than the launcher on the Mac.
   A build of `main` has no `version`.
   For such a build, the chat compares the date of the release's commit with `installedAt`.
   The date of the release itself doesn't work, because the tests on macOS run between the commit and the release.
3. A click, or the setting `"updates": "auto"`, downloads the `install.sh` of that release and runs it on the Mac.
   Before that, it reads the server's `config.json` again, because another Mac may have installed a newer pi-chat meanwhile.
   The app reloads the mods while the installer runs, so the installer runs in the background and writes to `data/pi-chat/install.log`.
   Its last line says how the install ended.
4. Two shared values of the app outlive the reload: `pi-chat.release` has what the last look found, and `pi-chat.install` has the install under way and how the last one ended for each server.
   They also make sure that only one install runs at a time, and that `auto` tries each release once.
5. After the install, the chat whose button was clicked restarts on the new host, as [`update.js`](../../herdr-app/mods/chat/update.js) does for the button "Restart".
   The other chats offer the restart.

The variables `PI_CHAT_API`, `PI_CHAT_RAW` and `PI_CHAT_RELEASES` name other addresses in place of GitHub's.
The app tests set them to a folder ([`tests/e2e/lib.sh`](../../tests/e2e/lib.sh)).

The app tests install the mods with `bin/copy-mods` too, from the function `install_mods` in [`tests/e2e/lib.sh`](../../tests/e2e/lib.sh).
They write `mods/pi-chat/config.json` themselves, with this checkout's `bin/herdr-chat-host`, because they test the code as it is.
The mod reads that file for a chat on the Mac.
The flows `two-macs` and `release` write the server's `config.json`, and in the flow `remote`, a chat installs the host.
All three use a second private herdr-core session that takes the place of a server ([`tests/e2e/server.sh`](../../tests/e2e/server.sh)).
The flow `two-macs` also starts a second private app, which takes the place of a second Mac ([`tests/e2e/flows-two-macs.sh`](../../tests/e2e/flows-two-macs.sh)).
[`tests/e2e/run.sh`](../../tests/e2e/run.sh) binds a key to `mod.open:new-pi-chat`.
