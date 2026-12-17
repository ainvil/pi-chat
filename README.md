# pi-chat

This repo puts chats with [pi](https://github.com/earendil-works/pi) into the [Herdr](https://herdr.dev) desktop app.
The goal is a chat in the app on a Mac while pi runs on a server.
The plan is in [discussion 1](https://github.com/ainvil/pi-chat/discussions/1).

The code is a copy of [herdr-chat](https://github.com/ChmaraX/herdr-chat) at commit `89aebc8`, reduced to what a chat with pi needs.

## What is missing today

- **Chats with pi on a server.**
  The chat view and the program that runs pi still have to be on the same machine.
- **An install script.**
  For what it has to do, see [docs/dev/architecture.md](docs/dev/architecture.md#what-an-install-has-to-do).

## How it works

Each chat has a host, a Node process that runs `pi --mode rpc`, keeps the timeline and reports the status to Herdr.
It runs in a Herdr terminal, so a chat goes on when the app closes.
The chat view is a mod in the Herdr app.
It draws the timeline and sends the host what you type.
You need version 0.1.18 or later of the Herdr app, pi 1.5 or later, and Node 24 or later.
For more about the host and the chat view, see [docs/dev/architecture.md](docs/dev/architecture.md).

## Configuration

A chat runs the same pi as your terminal, with your login, settings, extensions, skills and sessions.
The chat's own settings are in `~/.config/herdr-app/data/pi-chat/settings.json`.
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
  "cost": false
}
```

| Key | What it does |
|---|---|
| `env`, `pi.env` | Environment variables for the host and pi. If both set the same variable, `pi.env` wins. |
| `pi.command` | The pi program. Without it, the chat takes the path in `mods/pi-chat/config.json`, else `pi` from the `PATH`. |
| `pi.args` | More arguments for pi. |
| `pi.tui` | The program that opens pi's own terminal UI, for `/tui`, `/login` and `/settings`. |
| `cost` | With `false`, the chat doesn't show what a session costs. |

A change applies to the chats that you open or restart after it.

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
