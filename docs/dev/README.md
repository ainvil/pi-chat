# Developer docs

These documents came with the code from [herdr-chat](https://github.com/ChmaraX/herdr-chat), and we keep them up to date.

- [architecture.md](architecture.md): the host, the mods, the hidden host pane, and what an install has to do.
- [protocol.md](protocol.md): what the host and its clients (the chat view, `herdr-chat-host inspect`, the tests) send each other.
  Both sides change together.
- [providers.md](providers.md): the adapter, which is the part of the host that talks to pi.
- [visual-v2.md](visual-v2.md): how the chat looks.
  The chat view's code cites its sections.
- [debugging.md](debugging.md): how to find out why something is drawn in the wrong place: the debug dump, driving the app, and measuring frames.

## Tests of the host

The command `npm test` runs `tests/host/*.test.ts`: the real host process with a fake pi ([tests/fake-pi/](../../tests/fake-pi/README.md)) and with recorded sessions of the real one ([tests/fixtures/](../../tests/fixtures/README.md)).

The fake pi and the recordings stay the same when pi changes.
So [real-pi.test.ts](../../tests/host/real-pi.test.ts) runs the host with the real pi, and fails if the host no longer understands it.
A scripted model ([tests/real-pi/](../../tests/real-pi/scripted-model.ts)) answers there, so these tests run without a login.
They use the pi that is installed, and are skipped if there is none.
CI installs a fixed version of pi for them, from [tests/real-pi/package.json](../../tests/real-pi/package.json), and they fail there if pi is missing.
Before we use a newer pi, we raise that version there, and CI shows whether the host works with it.
In the same way, [real-extensions.test.ts](../../tests/host/real-extensions.test.ts) runs the real pi with the extensions pi-subagents and pi-processes, and checks the lists of running subagents, workflows and processes that a chat shows, and that a running subagent opens.
CI installs a fixed version of each from the same file.
The lockfile next to it also fixes the versions of their dependencies.
To test a newer version of one of the three, run `npm install --prefix tests/real-pi --ignore-scripts --save-exact <package>@<version>`, which updates both files.

With `LIVE=1`, a few more tests run the real pi with your login, on a cheap model.

The tests of the SSH forward (`forward.test.ts`) run the real `ssh` against an `sshd` that they start themselves.
If the machine has no `/usr/sbin/sshd`, these tests are skipped, but in CI they fail.

A test that takes longer than two minutes fails, unless it sets a `timeout` of its own.
If something that a test left behind keeps its file's process alive, [end-leftovers.ts](../../tests/end-leftovers.ts) ends that process 10 seconds after the file's last test, and the file fails.

Write a test as something that a person does, and check what that person would see: the timeline, the state or the transcript.
For the ways in which the host can fail, and which of them a test catches, see [tests/host/FAILURE-MODES.md](../../tests/host/FAILURE-MODES.md).

## Tests of the chat view

The command `npm test` also runs `tests/view/*.test.ts`: the code of the mods in Node, without the Herdr app.
Stand-ins take the place of what the app gives a mod, such as the modules `herdr` and `gpui-kit` ([tests/fake-herdr/](../../tests/fake-herdr/README.md)).
The host is a stand-in too ([tests/view/harness.ts](../../tests/view/harness.ts)), and speaks the host's protocol.
A test types, presses keys and clicks, then checks what the chat says and what it asked the host for.

These tests don't show whether the real app takes what the mods give it.
Two others do:

- The command `npm run typecheck` checks the mods against Herdr's own types ([herdr-app/types/](../../herdr-app/types/)), so it fails at a call that Herdr doesn't have.
- The tests in the real app, below, also show how the chat looks.

The types belong to the Herdr version that the tests in Docker run.
When you raise that version (`HERDR_APP` in [tests/box/Dockerfile](../../tests/box/Dockerfile)), run `herdr-app/types/update.sh` as well.

## Tests in the real app

There are two ways to run these tests, on a Mac and in Docker.
Both run the same flows, with the fake pi.
CI runs them in Docker for every pull request.
GitHub runs them on a Mac before each [release](#releases), and when you start them yourself.
If a flow fails there, the run keeps its screenshots and logs as an artifact.

The flows form five suites by what they test: `composer`, `timeline`, `menus`, `host` and `panes`.
The file [tests/e2e/suites](../../tests/e2e/suites) lists the flows of each suite.
CI has one job per suite, such as `e2e (composer)`, and fails if a flow is in no suite.
These jobs run in the merge queue, but not on a push to a pull request.
A push to `main` doesn't run any tests, because the merge queue has just tested the same commit.
It only fills the caches that the other runs use ([caches.yml](../../.github/workflows/caches.yml)).

- **On a Mac:** `tests/e2e/run.sh [artifacts dir] [flows…]` starts a private Herdr app with its own app home and its own herdr-core session, and installs the mods there.
  The private app stays hidden, and your own app, its data and your keyboard focus stay as they are.
  Some flows copy text, and that replaces what is on your clipboard.
  Screenshots, dumps and logs go to `tests/artifacts/`, which git ignores.
- **In Docker:** `tests/box/box run <item> [flows…]` runs them on Linux, without a network and with the worktree read-only ([tests/box/README.md](../../tests/box/README.md)).

To look at the chat while you change it, run `tests/e2e/dev.sh`.
It keeps such a private app running, and `tests/e2e/dev-ctl.sh` drives it.

## Releases

A release is a tag on a commit of `main`, such as `v0.1.0`, with notes that GitHub makes from the merged pull requests.
The file `package.json` keeps the version `0.0.0`.
Each release after 0.1.0 has two files, which [`bin/pack`](../../bin/pack) makes and [`install.sh`](../../install.sh) downloads:

- The archive `pi-chat-<version>.tar.gz` holds the host, the pi extensions, the mods, `bin/install`, `install.sh` and the npm packages. Its file `VERSION` names the release.
- The file `SHA256SUMS` holds the archive's checksum.

To release `main`, start the workflow `release` with a version:

```sh
gh workflow run release.yml --repo ainvil/pi-chat -f version=0.1.0
```

The workflow runs the app tests on macOS, with one job per suite.
It also packs the archive, and checks that the host starts from it.
If all of this passes, it releases the commit that it tested.

To run only the tests and pack an archive, on any branch, start it without a version:

```sh
gh workflow run release.yml --repo ainvil/pi-chat --ref my-branch
```

The merge queue doesn't run these tests, because GitHub often has too few macOS runners.
If a job has no runner after 15 minutes, GitHub cancels the job.
Then choose "Re-run failed jobs" on the page of the run.
The jobs that have passed don't run again.

## Research

The author of herdr-chat wrote these notes while building it, and we leave them as they are.
In them, `pi-chat` is an earlier name of herdr-chat, not this repo.
So the folders, labels and commands with that name in these notes are herdr-chat's first ones, not ours.

- [research/pi-gui-chat.md](research/pi-gui-chat.md): whether Herdr can show pi as a native chat, and why the host runs in a herdr-core terminal.
- [research/pi-gui-chat-problems.md](research/pi-gui-chat-problems.md): the risks of that design, and how Orca, T3 Code and Paseo handle each one.
  Their sources, with `path:line` citations, are in [research/sources/](research/sources/).
- [research/split-glitch.md](research/split-glitch.md): how the chat stays in Herdr's agents list without a visible host pane.
- [research/session-search.md](research/session-search.md): how `/resume` lists and searches sessions.
