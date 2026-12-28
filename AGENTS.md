# pi-chat

This repo puts chats with pi into the Herdr desktop app.
The [README](README.md) says what the code can do and how to install it.

## Where things are

- `host/`: the chat host, one Node process per chat (TypeScript).
  It runs pi and keeps the timeline.
  The adapter, which is the part that talks to pi, is in `host/providers/pi/`.
- `herdr-app/mods/`: the mods for the Herdr app (JavaScript, GPUI).
  The folder `chat` is the chat view, `launcher` loads the view of the release that a chat's host runs, and `new-chat` is the command that opens a chat.
  In the app, the launcher is the mod `pi-chat`, with the views in its folder `.views/<release>/`, and `new-chat` is the mod `new-pi-chat`.
- `herdr-app/types/`: Herdr's own types, for the type check of the mods.
- `bin/herdr-chat-host`: the script that starts the host.
- `bin/install` and `bin/install-host`: install pi-chat in the Herdr app, and its host on a server.
  The launcher runs `bin/install-host` when a chat opens on a server without a host.
- `install.sh`: downloads a release and runs its `bin/install`.
  The script `bin/pack` makes the files that it downloads.
- `extension/`: our extensions for pi.
  One makes pi's own terminal UI respect a chat's lock on a session.
  Another lists the running subagents, workflows and processes in a chat, and the subagents that wait or failed.
  The chat can open a subagent from that list.
  Two more suggest the next prompt and let the model ask you to choose from a list.
  The host loads `open-chat.ts` to let the agent open a chat in the same space, or propose one that you start with a click.
  It also loads `ask-closing-question.ts` to let the agent end its work with a question that you answer with a button, and the extensions for the list and for the suggestions.
- `tests/host/`: `npm test`, the real host with a fake pi (`tests/fake-pi/`) and recorded sessions (`tests/fixtures/`).
  If pi is installed, `real-pi.test.ts` also runs the host with the real pi and a scripted model (`tests/real-pi/`).
  If pi-subagents and pi-processes are installed too, `real-extensions.test.ts` checks a chat's lists of what runs with them.
- `tests/view/`: also `npm test`, the chat view in Node, with stand-ins for the Herdr app (`tests/fake-herdr/`) and for the host.
- `tests/e2e/` and `tests/box/`: tests of the chat view in the real Herdr app, on a Mac or in Docker.
- `docs/dev/`: start with [architecture.md](docs/dev/architecture.md).

## How to work here

- The host runs through Node's type stripping: no enums, no parameter properties, and `.ts` in imports.
- Code that depends on pi's protocol or on the format of its files goes into `host/providers/pi/`.
  For the reason, see [docs/dev/providers.md](docs/dev/providers.md).
- Most names in the code are herdr-chat's, and so are the names of the files, so that git can match herdr-chat's fixes to our files.
  Only what an installed herdr-chat would share with us has a name of our own.
  For the list, see [docs/dev/architecture.md](docs/dev/architecture.md#beside-herdr-chat).
- The launcher meets hosts and views of other releases.
  A host also meets hosts of other releases, and an open chat starts hosts of the release that an update installed.
  Before you change what they use of each other, see [What crosses releases](docs/dev/protocol.md#what-crosses-releases).
- When you change the wire protocol, change the host, the chat view and [docs/dev/protocol.md](docs/dev/protocol.md) together.
- The host supports macOS and Linux.
  When the host's code needs to know which one it runs on, it asks `host/platform.ts`, so that the tests can run Linux's code on any machine.
- Commits and pull request titles follow [Conventional Commits](https://www.conventionalcommits.org/): `feat:`, `fix:`, `docs:`, `test:`, `build:`, `ci:`, `refactor:`, `chore:`.

## How to verify a change

```sh
npm run typecheck
npm test
```

- None of these shows how the chat looks.
  A change to the chat view also needs the app tests ([docs/dev/README.md](docs/dev/README.md#tests-in-the-real-app)) or a look at the real app.
  The merge queue runs the app tests on Linux before every merge, in the jobs `e2e (composer)`, `e2e (timeline)` and so on.
  A push to a pull request doesn't run them, so you first see a failed app test when the merge queue removes your pull request.
  If you can't run them yourself, say so, and read CI's result.
- Run unreviewed code only in the test box ([tests/box/README.md](tests/box/README.md)).
  The box has no network and can't change the worktree.
- Tests listen on `127.0.0.1` only, and stop only the processes that they started.
