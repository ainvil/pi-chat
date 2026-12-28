# pi-chat

This repo puts chats with [pi](https://github.com/earendil-works/pi) into the [Herdr](https://herdr.dev) desktop app.
The goal is a chat in the app on a Mac while pi runs on a server.
The plan is in [discussion 1](https://github.com/ainvil/pi-chat/discussions/1).

The code is a copy of [herdr-chat](https://github.com/ChmaraX/herdr-chat) at commit `89aebc8`, reduced to what a chat with pi needs.

## How it works

Each chat has a host, a Node process that runs `pi --mode rpc`, keeps the timeline and reports the status to Herdr.
It runs in a Herdr terminal, so a chat goes on when the app closes.
If the server restarts, Herdr starts the host again, and the chat goes on with its conversation.
This needs version 0.1.23 or later of `hc` on the server.
With an earlier one, the chat offers "Restart".
The chat view is a mod in the Herdr app.
It draws the timeline and sends the host what you type.
While the app is connected, the agent can use `open_chat` to open another tab in the same space.
It gives the tool an absolute folder path on the same machine and a first message, such as `/skill:fix 142`.
If the agent finds work for a chat of its own, it can propose one with `propose_chat`: you see a card with "Start" and "Dismiss", and nothing opens until you click.
You need version 0.1.18 or later of the Herdr app, pi 1.5 or later, and Node 24 or later.
For more about the host and the chat view, see [docs/dev/architecture.md](docs/dev/architecture.md).

## Install

Run this once on each Mac:

```sh
curl -fsSL https://raw.githubusercontent.com/ainvil/pi-chat/main/install.sh | sh
```

It downloads the newest [release](docs/dev/README.md#releases), checks it against the checksum of the release, and runs the `bin/install` in it.
For another release, end the command with `sh -s -- --version <version>`.
The Mac needs neither `git` nor `npm` for this.

You don't install anything on a server.
If you open a chat on a server that has no pi-chat, the chat [installs it there](#the-install-on-a-server).

Release 0.1.0 has no download.
To install it, or the current `main`, run `bin/install` from a checkout, which needs `git` and `npm`:

```sh
git clone https://github.com/ainvil/pi-chat
pi-chat/bin/install --main
```

Without `--main`, it installs the newest release.
A release has passed the app tests on macOS and on Linux.
A commit of `main` has passed the app tests only on Linux.

The script `bin/install` does this:

1. From a checkout, it builds pi-chat with its npm packages on the Mac, and runs the `bin/install` of that build.
   A downloaded release has the packages already.
2. It checks the version of the Herdr app on the Mac.
   If the app is missing or too old, the script says so and changes nothing.
3. It copies the mods into the Herdr app's `mods/` folder, as `pi-chat` and `new-pi-chat`.
   The mod `pi-chat` holds the chat view of the release, next to the views of other releases that you have used.
   It also holds the host of the release, for the servers that don't have one yet.

The command palette then lists "New pi chat".
The script doesn't change the chat's `settings.json` or Herdr's `keys.json`.
The first chat adds five icons, which show the state of a chat's pull request, to Herdr's `programs.json`.

### The install on a server

If you open a chat on a server that has no pi-chat, the chat installs the release that you installed on the Mac there, without asking.
It says so while it does that, and then starts.
It does the same on a server whose pi-chat is 0.1.1 or older.
The install does this:

1. It checks the versions of Node and pi on the server.
   It takes the `node` and `pi` that a login shell on the server finds.
   If one is missing or too old, the chat says so, and nothing changes on the server.
2. It copies the host to a new folder in `~/.local/share/pi-chat/installs/` on the server, so the server doesn't need access to this repo.
   It writes `config.json` in `~/.local/state/pi-chat` there, and removes the earlier installs that no running host uses.
3. It registers the pi extensions `herdr-chat-lock.ts` and `pi-chat-ask-user.ts` with `pi install`, which adds them to pi's settings on the server.
   It removes the extensions that older versions of pi-chat copied to `~/.pi/agent/extensions/` there.

If a login shell on the server doesn't find Node or pi, name their paths once.
Run the install command on the Mac with the server, as `ssh` reaches it:

```sh
curl -fsSL https://raw.githubusercontent.com/ainvil/pi-chat/main/install.sh | sh -s -- --node /opt/node/bin/node --pi /opt/pi/bin/pi me@devbox
```

With a server, the command installs pi-chat on the Mac and on that server, also if the server has it already.
The server keeps the two paths for later updates.

### Updates

A chat on a server looks for a new release once a day.
If there is one, a bar in the chat says so, with the button "Update".
A click installs the release on the Mac and on the chat's server, with the `--node` and `--pi` of the server's last install.
Once pi is done, the chat restarts on the new version and keeps its conversation.
If the install fails, the bar shows the installer's message, and the chat goes on with the version that it has.

If you use several servers, each one gets its update from a chat on that server.
If a server has a build of `main`, a chat there offers a release only if its commit is later than that install.
To put a newer `main` on a server that has pi-chat already, run `bin/install --main` with the server, such as `me@devbox`.

The key `updates` in the [settings](#configuration) on the Mac changes this: with `"auto"`, a chat installs a new release without asking, and with `"off"`, it doesn't look for one.

Each chat shows the chat view of the release that its host runs, so servers can have different releases.
If the Mac lacks a view, it downloads the view from this repo's releases and checks it against the checksum of the release.
A build of `main` has no such download: run `bin/install --main` on each Mac that opens chats on it.
The Mac removes a view that no chat has shown for 30 days.

You can also run the install command again, which updates the Mac.
The chats on your servers then still offer the update for their server.
After an update, any other open chat keeps running the host that it started with, and offers a restart, which keeps the conversation.

## A chat on a server

"New pi chat" in a space on a server opens the chat there: its host and pi run on the server.
Herdr has to reach the server over SSH, and `ssh` has to log in without a password or a code.
The chat opens an SSH connection of its own to the server, and reaches its host through a forward of that connection.

The server needs its own install of the host, which the first chat [makes](#the-install-on-a-server).
The chat's files are in `~/.local/state/pi-chat` there:

- The file `config.json` names the absolute paths of the host, Node and pi. The install on the server writes it.
- The file `settings.json` holds the chat's settings for this server, as [Configuration](#configuration) describes them.

In a space on the Mac, "New pi chat" says that a chat needs a space on a server.
If a host is installed on the Mac too, as in the app tests, it opens a chat on the Mac instead.

## The icon of a chat

If the branch that a chat works on has a pull request on GitHub, the chat's icon in Herdr shows the state of the pull request:

| Icon | State |
|---|---|
| Grey | Draft |
| Green | Open |
| Yellow | In the merge queue |
| Purple | Merged |
| Red | Closed |

Otherwise, the chat has Pi's icon.
For this, the server needs [`gh`](https://cli.github.com) with a login.
If several Macs use one server, run the [install](#install) on each of them.
On a Mac without it, a chat with a pull request has Herdr's general icon for agents.

## Configuration

A chat runs the same pi as your terminal, with your login, settings, extensions, skills and sessions.
When the model asks you to choose, it can use `ask_user` to show a list in the chat or in pi's terminal.
Click an option in the chat, or use the arrow keys and Enter. Choose “Other…” to type your own answer, or press Esc to skip the question.
The question and your answer then stay in the conversation.
If you prefer to answer in the composer, run `pi config` on the server, turn off `pi-chat-ask-user.ts` and start a new chat.
If another extension already provides `ask_user`, pi-chat leaves that tool in place.

If pi has the extension [pi-subagents](https://github.com/tintinweb/pi-subagents), the chat lists the running subagents above the composer.
Open the list and click a subagent to read its conversation while it works.
“Back” or Esc returns to the chat.

The agent can also end its work with a question, such as “Should I file this issue?”, through the tool `ask_closing_question`.
Once the run has ended, the chat shows the question above the composer, with a button for each likely answer.
A click sends the answer as your message, and the agent recommends the first one.
An answer can also close the chat, such as “Close the chat” once the work is done.
You can then open the session again with `/resume`.
The question never blocks the agent or the composer, so you can also type something else.

The chat's own settings are in `~/.config/herdr-app/data/pi-chat/settings.json`, and for a chat on a server in `~/.local/state/pi-chat/settings.json` on the server.
Every key is optional:

```json
{
  "env": { "KEY": "value" },
  "pi": {
    "command": "/path/to/pi",
    "args": ["--model", "anthropic/claude-sonnet-5-5"],
    "env": { "KEY": "value" },
    "tui": ["my-wrapper", "pi"]
  },
  "cost": false,
  "textSize": 15,
  "lineHeight": 24,
  "columnWidth": 720,
  "suggestions": "openai/gpt-6.1-terra",
  "autocorrect": false,
  "updates": "notify"
}
```

| Key | What it does |
|---|---|
| `env`, `pi.env` | Environment variables for the host and pi. If both set the same variable, `pi.env` wins. |
| `pi.command` | The pi program. Without it, the chat takes the path in `config.json`, else `pi` from the `PATH`. |
| `pi.args` | More arguments for pi. |
| `pi.tui` | The program that opens pi's own terminal UI, for `/tui`, `/login` and `/settings`. |
| `cost` | With `false`, the chat doesn't show what a session costs. |
| `textSize` | The size of the text in px, from 10 to 24. The default is 15. Code, tool rows, labels and the composer grow and shrink with it. |
| `lineHeight` | The height of a line of text in px, from `textSize` to three times that. The default is 1.6 times `textSize`, so 24 for the default text. The gaps between messages and paragraphs grow and shrink with it. |
| `columnWidth` | The largest width of the conversation in px, with its padding, from 400 to 2000. The default is 720. |
| `suggestions` | A model, as `provider/id`. After a run that ends with a reply, the chat sends your last message and the reply to that model. The model suggests the prompt that you are likely to send next, and the empty composer shows it in grey. Tab puts it into the composer. Each suggestion costs a call to that model, so without this key the chat doesn't suggest prompts. |
| `autocorrect` | The composer corrects a misspelled word when you end it, and Backspace right after the correction puts back what you typed. With `false`, the composer doesn't correct words. |
| `updates` | What a chat on a server does about a [new release](#updates) of pi-chat. With `"notify"`, the default, it offers the release. With `"auto"`, it installs the release without asking, and open chats still ask before they restart. With `"off"`, it doesn't look for releases. |

A change applies to the chats that you open or restart after it.

The keys `textSize`, `lineHeight` and `columnWidth` are about your screen, not about a server.
So the chat always reads them from the settings on the Mac, also for a chat on a server, and all open chats take them once one chat has read them.
The chat reads `updates` from the settings on the Mac too.
If a value is not a number or is out of range, the chat uses the default.

The chat's keys, and how to change them, are in [herdr-app/mods/chat/KEYS.md](herdr-app/mods/chat/KEYS.md).

## Development

Node runs the host's TypeScript directly, so there is no build step.

```sh
npm ci --ignore-scripts
npm run typecheck
npm test
```

The tests run the real host with a fake pi, and the chat view with stand-ins for the Herdr app.
So they need neither pi nor the app.
If pi is installed, a few more tests run the host with the real one.
For the tests that need the app, and for the design documents, see [docs/dev/README.md](docs/dev/README.md).

### Fixes from herdr-chat

We kept the names and places of herdr-chat's files, so that git can match its fixes to our files.
To take over a fix:

```sh
git remote add upstream https://github.com/ChmaraX/herdr-chat
gh repo set-default ainvil/pi-chat
git fetch --no-tags upstream
git log 89aebc8..upstream/main
git cherry-pick -x <commit>
```

Don't skip the second command.
Without it, `gh` prefers the remote named `upstream`, so a script or an agent that opens a pull request aims at herdr-chat's public repo.

Some fixes apply as they are.
If a fix also changes a part that we removed, the cherry-pick stops with a conflict, which you have to resolve.

## License

[MIT](LICENSE), with herdr-chat's copyright notice next to ours.
Most of the icons come from [Lucide](https://lucide.dev), and [their licence](herdr-app/mods/chat/icons/LICENSE) is next to them.
The types in `herdr-app/types/` come from [Herdr](https://github.com/herdrdev/herdr-app), and so does [their licence](herdr-app/types/LICENSE).
