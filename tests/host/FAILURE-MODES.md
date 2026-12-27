# How the host can fail, and which test exercises it

Written before the tests, then pointed at the tests that landed. Each row names
the test that has to catch it; "not covered" rows are known gaps.

## Framing (Pi → host, client → host)

| Failure | Test |
|---|---|
| Splitting on U+2028/U+2029 (readline) corrupts a record | `stream.test.ts` "coalescing and U+2028" (long-markdown has both separators inside a quote) |
| A record split across chunks | every streaming test (Pi output arrives in arbitrary pipe chunks); `lifecycle.test.ts` "oversized record" |
| A CRLF line ending | not covered |
| A record over 8 MiB buffers without bound or kills the stream | `lifecycle.test.ts` "oversized record": a 9 MiB tool update mid-tool; the tool and the answer still finish |
| An oversized record loses the head that says which tool it was | `lifecycle.test.ts` "oversized record": the tool item keeps its title and ends `done` |
| Non-JSON on Pi's stdout | `lifecycle.test.ts` "oversized record" sends a garbage line too |
| A client sends junk or the wrong token, or never says hello | `terminal.test.ts` "auth" |

## Ordering

| Failure | Test |
|---|---|
| Items out of `contentIndex` order (thinking, text, tool calls of one message) | `stream.test.ts` "multi-tool turn" asserts the exact kind sequence |
| A tool item created twice (at `toolcall_start` and at `tool_execution_start`) | "multi-tool turn": one item per `toolCallId` |
| The `prompt` reply after `agent_start` or after a dialog | `dialogs.test.ts` "an extension command's dialog outside a run" (`/rpc-input` replies only after its dialog) |
| `seq` gaps | every test that writes an artifact: `Host.artifact()` asserts each client's `seqErrors` is empty |
| A patch before the snapshot | `terminal.test.ts` "reconnect mid-stream": the second client's first records are `welcome`, `snapshot` |

## The user's prompt

| Failure | Test |
|---|---|
| The prompt shows only when Pi echoes it, and an extension's handler can hold the echo back | `prompt-echo.test.ts` "pi: a prompt that an extension holds back…": the user item within 150 ms, before any answer |
| The echo adds a second item instead of confirming the shown one | `prompt-echo.test.ts`: one user item, the same id, after the echo |
| An expanded skill's echo is dropped or added beside the prompt | `skills.test.ts` "pi: /skill:name shows a pill at once, Pi's expanded echo keeps it": one item with its pill |
| Several skills: Pi expands only the first, the rest reach it as the first one's arguments | `skills.test.ts` "pi: three skills…": the model gets one run of Pi's blocks |
| A later skill without a file (Pi gives none, or it's gone) is dropped and the message goes without it | `skills.test.ts` "pi: a later skill Pi gives no file for…": the send fails, Pi gets nothing, the item goes |
| The pills shown and the skills sent differ (a skill named twice, a list the adapter splits by on its own) | `skills.test.ts`: `/skill:tdd /skill:tdd once` reaches Pi once, shown once |
| Several pills come back out of order, or a resumed session shows fewer | `skills.test.ts`: the three pills in order, live and resumed; `fork_points` and the session list give them as typed |
| A command that isn't a skill, or a message that only mentions one, becomes a pill | `skills.test.ts` "pi: a command that isn't a skill…": they stay text, and Pi gets them as typed |
| A rejected prompt stays on the timeline | `prompt-echo.test.ts` "pi: … a prompt Pi rejects" |
| A prompt rejected after `send` returned `pending` is lost (or an external send / drained follow-up corrupts `editorText`) | `prompt-echo.test.ts` "pi: a rejection after send returned pending…": composer draft returns via `editorText`, external sends don't, drained follow-ups return once; E2E `reject`: the composer gets it back (text and image chip at once, after typed text when late) |
| Undelivered text goes to every client, to the wrong one, or is lost when its client disconnects | `editortext.test.ts`: two clients and a failed run, an abort, a reconnect, a sender that is gone, an extension's text, and random orders of all of them |
| The fake echoes in an order the real Pi doesn't (hiding the above) | `fake-fidelity.test.ts`: the fake against a real recording |

## Coalescing

| Failure | Test |
|---|---|
| One patch per delta (redraw storms) | `stream.test.ts` "coalescing": hundreds of deltas → under half as many patches, and no more than one per ~40 ms on average. The gap between two patches is not asserted |
| An urgent change (dialog, phase) waits for the timer | not covered (`dialogs.test.ts` waits for the dialog but doesn't time it) |
| A final state lost in the last batch | every test asserts the final items |

## Settling

| Failure | Test |
|---|---|
| Treating `agent_end` as done (retries, compaction follow it) | `lifecycle.test.ts` "an autonomous run": retry and compaction inside a run; phase stays working until settled |
| A `handled` command leaves phase `working` forever | `dialogs.test.ts` "an extension command's dialog outside a run" |
| An errored message before a successful auto-retry ends the run in `error` and bounces the follow-ups | `lifecycle.test.ts` "Pi auto-retries after an errored request": a recovered retry ends `done` and sends the held follow-up; a failed retry still ends `error` and returns it to the composer |
| A missing `agent_settled` (lost or old Pi) hangs the chat | `lifecycle.test.ts` "a lost agent_settled": the get_state probe settles it |
| A dialog racing the settle: dialog lost or status not `blocked` | `dialogs.test.ts` "an extension command's dialog outside a run": a dialog with no run; status `blocked`, answer still delivered |
| A dialog's timeout: Pi resolves it but the card stays | `dialogs.test.ts` "a select and a confirm with a timeout": the confirm times out and disappears |
| A confirm's No reaches Pi as a Yes, or as a cancelled dialog | `dialogs.test.ts` "a confirm: Yes and No reach Pi": Pi goes on with the step for each answer |
| An extension gave its options colours, and can't find the answer among them | `dialogs.test.ts` "a select with coloured options": the chat shows plain text, Pi gets each option as the extension gave it |
| An extension gets another option than the picked one, because the chat shows the same text for both | `dialogs.test.ts` "a select with coloured options": two options that differ only in their colour, each picked by its id |
| An input's placeholder or an editor's prefill shows its colour codes as text | `dialogs.test.ts` "an input's placeholder and an editor's prefill" |

## Abort and queue

| Failure | Test |
|---|---|
| `abort` without `clear_queue` first: Pi runs the queued text after the abort | `steer-abort.test.ts` "abort mid-tool with a queue": commands are `clear_queue` then `abort`; no new run starts; `restored` has Pi's steers, then the host's held follow-up, which never reached Pi |
| An abort puts a queued text back into the composer in its `<hc from>` envelope, unlike its lane | `steer-abort.test.ts` "abort with an hc envelope in Pi's queue": `restored` has the text without its envelope |
| An abort forgets a held follow-up that the host sent as a prompt, so Pi's echo adds it to the timeline a second time | `steer-abort.test.ts` "abort before Pi echoes a held follow-up": one `queued` user item for it |
| A tool left `running` after an abort | `steer-abort.test.ts` "abort mid-tool with a queue": the tool ends `error` |
| Abort while a dialog is open hangs Pi | `steer-abort.test.ts` "Esc while a dialog is open" |
| After `/new` during a run, the old run goes on, or its items land in the new session | `steer-abort.test.ts` "/new during a run": Pi gets `abort`, then `new_session`; the new timeline has only the next prompt and its answer |
| Taking one steer back (×, a click, ⇄) loses the others or their order, or its own text or images | `queue.test.ts` "steer removal", "steer edit and move": the others go to Pi again in order, the taken one comes back whole |
| A steer shows up twice (queue strip and timeline) or never | `steer-abort.test.ts` "steer during a tool": queue strip while queued, then one `queued` user item |

## Composer images (`attachments.test.ts`; E2E `thumb`, `paste`)

| Failure | Test |
|---|---|
| A pasted or dropped image the chat can't show before it's sent (the app shows only files under its home) | `attach_image` answers a path under `<stateDir>/attachments/<chat>`, a copy of the file; E2E `thumb`: the chip draws it, a click enlarges it |
| An enlarged chip opening at a guessed size (the mod can't read raster files) | `attach_image` answers the copy's pixel size; E2E `misc`: the chips of a 600×200 and a 400×900 drop carry their sizes |
| `clipboard_image` saving a paste outside the chat's attachments | macOS: not covered (a test machine's clipboard holds no image). Linux: `clipboard-linux.test.ts` "on Wayland": a stand-in `wl-paste`'s PNG lands in `<stateDir>/attachments/<chat>` with its size |
| Linux: text, a fake PNG or a failing `wl-paste` taken for an image, or a file left behind | `clipboard-linux.test.ts` "on Wayland": each answers `{path: null}`, and no file is written |
| Linux: `xclip` never asked when Wayland's tool is missing (XWayland), or asked instead of `wl-paste` on Wayland | `clipboard-linux.test.ts`: with only xclip installed and both displays set, xclip's PNG; with both installed and only `WAYLAND_DISPLAY`, wl-paste's |
| Linux: no `wl-paste`/`xclip`, or a host with no display variables (herdr-core started outside the session), shown as "no image" | `clipboard-linux.test.ts` "on X11": `clipboard_image` fails with "Image paste needs wl-paste (wl-clipboard) or xclip (xclip)" / "…a Wayland or X11 session…"; the mod shows that message |
| Linux: a large image not shrunk when ImageMagick is there, or a failing or garbage-writing `magick`/`convert` sending a broken image | `clipboard-linux.test.ts` "shrink": stand-ins on PATH; `magick` first, `convert` when it fails, the original when both fail or write a non-PNG or empty file. "with the real ImageMagick" runs where `magick` is installed |
| A dropped file that isn't an image (or can't be read) staged anyway, or refused without a word | `attach_image` rejects a `.txt`, a `.png` that isn't one, a missing file, with `send`'s messages; E2E `thumb`: the drop shows the reason at once and makes no chip |
| A dropped file whose name is too long for the copy's prefix | `attach_image` shortens the name and keeps its extension |
| A drop, then Enter before the copy is made: the message goes without the image, which lands in the next one | E2E `thumb`: with the host paused, drop then send: the message carries the image, the composer stays empty |
| A paste that shows nothing until the host has saved a large image, so it looks lost | E2E `paste` (Linux/box: a clipboard owner that hands the PNG over 3 s late): a pending chip with the spinner at once, then the thumbnail |
| A paste, then Enter before the image is saved: the message goes without it, or the image is lost | E2E `paste`: Enter flashes "Attaching the image…", nothing is sent, text and chip stay; sent together once saved |
| ✕ on a pending paste: the chip comes back, or the file the host saves after is left behind | E2E `paste`: no chip after the late answer, and the late file is removed (`detach_image`) |
| A paste of an empty clipboard leaving a pending chip | E2E `paste`: the chip goes, "The clipboard has no image" |
| ✕ deleting the person's own file | `detach_image` on the dropped file leaves it; E2E `thumb` checks the dropped file after ✕ |
| ✕ deleting a file a held follow-up or a queued steer still sends | both keep their images through `detach_image`; after `queue_edit` takes the follow-up back, ✕ removes it |
| A host that ends while the chat stays open deleting the composer's images (a take-over's `shutdown`, a restart that falls back to a kill) | `take_over` from another chat, then SIGTERM: the files stay, and the next host has them; E2E `thumb`: `hc kill` on the host, Restart, the chip's image is sent |
| Attachments left behind when the chat closes | E2E `thumb`: closing the pane of a chat with a live host removes its folder at once; a chat whose host was killed, then its pane closed: another chat's host removes the folder (`sweep_attachments`, from that chat's orphan sweep), and keeps its own |

All of the Linux rows run on any OS (`HERDR_CHAT_PLATFORM=linux`, stand-ins on PATH). What only a Linux machine shows: the real `wl-paste`/`xclip` reading a real session's clipboard, and the chat's Linux keys and paste keys in a Linux Herdr app (no e2e there; `tests/e2e/` drives macOS).

## Thinking levels (`ops.test.ts`, `dialogs.test.ts`; E2E `commands`)

| Failure | Test |
|---|---|
| The chat offers a level that Pi's model lacks, or leaves out one that it has | "thinking levels": each model's own, from the start and after a change of the model or the session; E2E `commands`: the picker lists them |
| Before Pi has answered, the chat offers levels, or says that the model has none | `dialogs.test.ts` "startup dialog: Pi can't read stdin": no levels until Pi answers; E2E `commands`: the shortcut says that Pi hasn't started yet |
| A level sent right behind a change of the model: Pi still answers about the old model, so the host refuses a level that the new one has, or takes one that it lacks | "a thinking level sent right behind a change of the model" |
| A typed level that the model lacks: Pi uses another one, and the chat doesn't say so | "a thinking level that the model lacks": the error names the levels that the model has, and Pi keeps its level |
| On a model without levels, `/thinking low` reaches the model as a prompt, or `/thinking` opens an empty picker | "a thinking level that the model lacks": refused, and Pi gets no prompt; E2E `commands`: `/thinking` says that there are no levels, and the footer has no thinking chip |

## Crashes and lifecycle

| Failure | Test |
|---|---|
| Pi exits mid-run: items stuck streaming/running | `lifecycle.test.ts` "Pi crashes mid-run" |
| Pi exits while idle and nobody notices | `lifecycle.test.ts` "Pi exits between turns" |
| A crash leaves no way back | `lifecycle.test.ts` "Pi crashes mid-run": the next send restarts Pi on the same session |
| Pi doesn't start (a wrong argument, a broken extension), and the chat doesn't say why | `lifecycle.test.ts` "Pi doesn't start, or is killed": the error has Pi's exit code and what it printed; `/reload` starts Pi once the cause is fixed |
| The host itself can't start (Node is too old, a package is missing), and the chat starts one host after another and never says why | `connection.test.ts` "a host that can't start": one host, the error has its exit code and what it printed, the next host starts on Retry; "the error has the last 25 lines"; E2E `folder` |
| The chat's host failed to start, then another window's host ends before it answers, and the chat no longer says why its own host failed | `connection.test.ts` "another window's host ends before it answers": the chat shows the error again |
| The chat can't run `hc`, the chat's folder is gone, or `hc` fails after the host ended, and the chat waits for ever or doesn't say why | `connection.test.ts` "hc doesn't start the host", "hc fails after the host ended" |
| The host hangs, crashes or is killed while it starts, and the chat waits for ever or doesn't say why | `connection.test.ts` "a host that doesn't register" (the error comes after 60 s), "a host that crashes or is killed while it starts" (the error has the signal, and what the host printed if herdr-core still has it) |
| An error ends the host while it starts, and the chat's log doesn't have it | `connection.test.ts` "an error that ends a host's start": the log has the error with its stack |
| A `/reload` while Pi runs leaves the old Pi running beside the new one, or starts an empty session | `lifecycle.test.ts` "/reload while Pi runs": the first Pi is gone, the second has the same session and the conversation |
| A second request comes while the old Pi is still exiting or the new one is starting: two Pis run on one session, or a request gets no answer | `lifecycle.test.ts` "/reload again, and a message"; `handoff.test.ts` "a /reload at the same time", "Return to chat twice"; `conflict.test.ts` "take_over twice", "take_over, then switch_session into another held session", "/reload or /tui right after switch_session" |
| Pi hangs after the host has stopped it, and then the host ends: that Pi runs on | `lifecycle.test.ts` "the host ends while the old Pi hangs after a /reload" |
| A `/reload` during a session change: the chat is `idle` before the new Pi is ready | `lifecycle.test.ts` "/reload while the host reads the history of another session" |
| A message or a command right after `/new` reaches the old session, and the chat drops it | `lifecycle.test.ts` "a message, /name or /model right after /new reaches the new session" |
| A command right after `/reload` fails with "Pi is not running" while the old Pi exits | `lifecycle.test.ts` "a command right after /reload waits for the new Pi" |
| A `/tui` at the same moment as `/new` makes `/new` fail, and the terminal UI opens the old session | `lifecycle.test.ts` "/tui at the same moment as /new hands off the new session" |
| Pi doesn't start, or answers `get_state` with an error: the request is answered only after 30 s, or without the error | `lifecycle.test.ts` "Pi doesn't start, or is killed"; `conflict.test.ts` "Pi doesn't start on new_session" |
| A `take_over` fails because the other chat's host is already ending | `conflict.test.ts` "take_over from a host that is ending already" |
| After Pi exits or restarts, the chat still shows the statuses, widgets and title of its extensions, such as a list of running subagents | `lifecycle.test.ts` "an extension's status, widget and title go": when Pi exits by itself, and when `/reload` restarts it |
| After `/new`, `/resume` or `/fork`, the chat still shows the statuses, widgets and title of the old session's extensions, even those that they set only as they ended | `lifecycle.test.ts` "after /new, /resume and /fork": only those of the new session's extensions are left |
| A `/new`, `/resume` or `/fork` removes too much: what the new session's extensions set before Pi answered, or everything although the change was cancelled or failed | `lifecycle.test.ts` "after /new, the title of the new session's extension stays", "a session change that an extension cancels" |
| After `/new`, `/resume` or `/fork`, the chat still shows a question of the old session's extensions, and answering it gives an error. Or it drops a question that the new session's extensions asked as they started | `lifecycle.test.ts` "after /new, the old session's open question goes" |
| Pi never answers at startup (an extension dialog in `session_start`) | `dialogs.test.ts` "startup dialog" |
| Pi is slow or silent at startup with no dialog | not covered (the 10 s hint and the 45 s error) |
| The chat's pane closes, and its host and Pi run on, or the host's hidden pane leaves a black tab | `panewatch.test.ts`: the host has the app close the tab (or only its own pane, if the tab has another one), then ends |
| The chat's tab on a server closes, and its host there runs on | `panewatch.test.ts` "a host on a server"; app test `remote`: the host ends with its chat's tab |
| A host that somebody started by hand ends because no pane shows its chat | `panewatch.test.ts` "a host that no chat started" |
| Leftover processes after shutdown | `ops.test.ts` "shutdown": registry `pid: null`, the Pi pid is gone |
| The lock not released, or released when another host holds it | `handoff.test.ts` "forks and exits" (released for the TUI); `conflict.test.ts` (the holder keeps it; taken once it's released); `ops.test.ts` "/new"; `lifecycle.test.ts` "Pi crashes mid-run", "Pi doesn't start" |
| The hand-off never ends (the mod's watch is lost) | `handoff.test.ts`: the host resumes when the TUI's terminal finishes, is killed, with no mod connected, and after a mod reload |
| The host doesn't notice that a TUI has quit, because it still waits for pi to start after the last hand-off | `handoff.test.ts` "the host watches the next one too": `/tui` while pi starts, and a `resume` while pi starts |
| The chat resumes the old session after a fork or /resume in the TUI | `handoff.test.ts` "forks and exits" |
| Resuming while the TUI still writes the session | `handoff.test.ts` "terminal is killed" and "Return to chat": waits for the TUI's pid; "a reloaded mod": `resume` fails if the TUI runs on, and the hand-off goes on; "a TUI without the lock extension": a warning |
| Two chats write one session | `conflict.test.ts`: phase `conflict`, `take_over` |
| Two chats open one session, because their hosts start on it at the same moment (the server restarts), or because both switch to it at the same moment | `conflict.test.ts` "two chats' hosts start on one session": the second host starts 0, 100 and 300 ms after the first, and they find the lock of a host that is gone; one opens the session, the other is in `conflict`, one Pi starts; "two chats switch to one session": the same for `switch_session`, five times |
| Two processes that take a session's lock at the same moment both get it (`lock.test.ts` tests `takeLock` itself: whole hosts seldom get to the lock at the same moment) | `lock.test.ts`: 8 contenders at one instant, 25 rounds through no lock, a dead process's, one whose pid another process has now, an empty one, and one whose next holder died too; each refused contender names the one that has the lock; a process that is stuck while it replaces a lock keeps the others out; not covered: a file system without hard links, where two can get it |
| A switch that fails keeps the other session locked, or a switch leaves the chat's own session without a lock | `conflict.test.ts` "the chat holds the lock of the session that Pi is on" |
| An extension asks the person before a switch, and they take longer than the host waits: the host releases the session's lock, and Pi opens the session later | `conflict.test.ts` "an extension may ask the person first": an hour later, the chat still has the locks of both sessions, and the switch works |
| The host can't write a session's lock, and opens the session without it | `conflict.test.ts` "a session that the host can't lock" (in a read-only folder): the phase is `error` at the start, `switch_session` fails, and no Pi opens the session |
| Pi opens another chat's session by itself | `conflict.test.ts` "Pi itself opens a session" (a `--session` in the user's Pi arguments): the host stops it, the chat is in `conflict`, and the other chat keeps the lock; not covered: an extension's command that switches the session |
| A chat restarts Pi while the host is still ending the last one, and then shows a conflict that is over, or loses its session's lock | `conflict.test.ts` "the chat restarts Pi while": something left of the first Pi ignores SIGTERM, so it ends after the second one has started |
| A chat and Pi in a terminal write one session | `conflict.test.ts` "Pi in a terminal has the session open": phase `conflict` until Pi has quit; "Pi in a terminal opens a session that a chat has": the chat keeps the lock until it closes; `lock-extension.test.ts`: when Pi takes the session's lock, and when it lets go of it; a warning at each run if the user keeps Pi open beside a chat, and an error without a UI |
| Pi in a terminal can't write its session's lock, and nobody learns of it | `lock-extension.test.ts` "a lock that can't be written": Pi shows the error |
| The op `take_over` treats a process outside any chat as another chat | `conflict.test.ts` "a lock that doesn't name a chat": refused, with the process's pid and how to go on; once that process is gone, `take_over` opens the session |
| Two hosts serve one chat (two starts at once: both register, both start an agent on the session) | `one-host.test.ts` "N hosts started at once": one serves, the registry names it, the rest exit 3 with the error, one agent process; E2E `one-host`: six restarts under mod reloads, one host each, none refused |
| Two windows open a chat at once, and the window whose host was refused shows an error | `connection.test.ts` "two windows open a chat at once": both connect; "another host has the chat but doesn't register": the error comes after 8 s and says which host to end |
| Two takers of a dead host's claim both win; a reused pid keeps a dead claim (`claim.test.ts` tests the module itself: whole hosts start ~100 ms apart, too far apart to race for one claim) | `claim.test.ts`: 8 contenders at one instant, 12 rounds through fresh, released, SIGKILLed and pid-reused claims; `one-host.test.ts` "SIGKILL", "pid reuse" |
| The chat's live host can't be reached: something else wrote or removed its registry entry, and the mod starts hosts the claim refuses | `one-host.test.ts` "keeps the registry naming it": the entry overwritten, then deleted, is written back and a client works |
| A dead host's session lock, its pid now another process's, keeps the chat in `conflict` | `one-host.test.ts` "a session lock left by a host of this chat that died": a lock with another start time, and one without a start time (the pid isn't a host of the chat) |
| A restart can't start (the old host's claim not released) | `one-host.test.ts` "a restart": shutdown then a new host, SIGTERM then a new host |
| A second host that doesn't see the first one's claim shares the chat's session | `one-host.test.ts` "a host whose claim somebody deleted": the new host is in `conflict`, starts no agent; not covered: the sweep that ends the other host |

## Reconnect and several clients (E2E `two-macs`)

| Failure | Test |
|---|---|
| A client reconnecting mid-stream misses items or gets duplicates | `terminal.test.ts` "reconnect mid-stream": second client's final copy equals the first's |
| Two clients see different timelines | `terminal.test.ts` "reconnect mid-stream": the same items and state |
| Two clients answer one dialog, and Pi gets both answers, or the dialog stays open on one of them | `two-macs.test.ts` "both Macs answer a dialog": one after the other, and at the same moment |
| A late answer, to a dialog that another client has answered, goes to the dialog that is open now | `two-macs.test.ts` "one Mac loses its network": it is refused |
| One client switches the model or the thinking level, and another one shows the old one | `two-macs.test.ts` "one Mac switches the model" |
| A client whose connection hangs holds up the run or the other clients | `two-macs.test.ts` "one Mac loses its network": the other client answers the dialog and the run goes on; not covered: the host cuts off a client that has more than 64 MiB unread |
| A chat loses its host for good once the person closes another chat on the same server: Herdr ties work that waits on another chat's promise to that chat's tab | E2E `two-macs` "closing a chat's tab": not in each run, because the two chats must connect at the same moment |
| A chat that is closed while it opens the SSH connection keeps the other chats from the server | `forward.test.ts` "a chat that is closed while it opens the connection" |

## The mod's WebSocket (`transport.test.ts`; E2E `sockets`, `stall`)

The mod talks to its host over a WebSocket (`wsPort`), because Herdr never
releases a mod's `net` socket once its build reloads or its view closes.

| Failure | Test |
|---|---|
| A record reaches JSONL clients but not the WebSocket client, or arrives changed | `transport.test.ts` "same records": over a turn with tools, the WebSocket client's records equal the JSONL client's, one record per message |
| A request over the WebSocket gets no reply, or the reply goes to another client | "same records": the WebSocket client's `send` and `get_state` are answered on it, and only on it |
| A wrong token or no hello over the WebSocket is let in | "refused": no welcome, closed |
| A web page opens a WebSocket to the host's port | "refused": a handshake with an `Origin` gets no upgrade |
| The registry keeps a dead `wsPort` after a clean exit | "same records": `wsPort` set while it runs, null after |
| Herdr keeps a socket per mod reload or closed chat (the app runs out of descriptors) | E2E `sockets`: after reloads and a closed tab, Herdr holds one socket per open chat |
| The app's JS thread is busy while the agent streams, 8 messages wait unread, and Herdr's runtime closes the link (a reconnect, a full snapshot, requests fail "disconnected") | `transport.test.ts` "a stalled reader": a client that ACKs nothing through a whole turn gets at most 4 messages and keeps its connection; E2E `stall`: 0.4–3.2 s stalls while streaming, `connects N->N` and `snapshots N->N` |
| Records held back for a stalled client arrive out of order, twice or not at all | "a stalled reader": once it ACKs again, its records equal the JSONL client's, with no `seq` gap, and its requests are answered |
| A client that stops reading or ACKing for good makes the host buffer without bound | not covered (the 64 MiB cut-off has no test, on either transport) |
| An ACK the runtime fails to send leaves the host a slot short for good (4 lost and the chat hangs) | not covered (the mod reconnects when an ACK's write fails; Herdr's command queue can't be filled from a test) |

## History

| Failure | Test |
|---|---|
| Resumed timeline differs from the live one | `resume.test.ts`: the same item kinds, texts, tool titles, statuses and details |
| A compaction, a command run in Pi or an extension's message is missing from a resumed session, or one that the extension hides shows | `resume.test.ts` "a session that holds more than prompts and answers" |
| The summary of a compaction or of a branch is missing, or another one after a restart | `resume.test.ts` "a session that holds more than prompts and answers" |
| `hasOlder` paging loses or repeats items | `ops.test.ts` "history paging" |
| The image files of a session stay on disk after the chat has left it | `images.test.ts` "images: prompts downscaled": after `/new`, the chat's image folder is empty |

## Tool cards and extensions

| Failure | Test |
|---|---|
| A card shows the full path of a file in the chat's folder | `tools.test.ts` "a path in the chat's folder" |
| An extension's tool or an MCP call gets a title without its arguments, or one of several lines | `tools.test.ts` "a command of several lines" |
| An extension's status or widget stays after the extension cleared it, or the others move or disappear when the extension changes one | `stream.test.ts` "an extension's status and widget" |

## The lists of running subagents, workflows and processes (`subagents-processes-extension.test.ts`)

| Failure | Test |
|---|---|
| The chat doesn't list a running subagent, workflow or process, or still lists one that has ended | "the chat lists each running subagent", "the chat lists each running workflow", "the chat lists each running process" |
| The chat doesn't list a subagent that is resumed in the foreground, because pi-subagents doesn't send an event when the subagent starts again | "a subagent that is resumed in the foreground" |
| The chat doesn't list a subagent that waits for a free slot, or still lists it as waiting after it was stopped | "a subagent that waits for a free slot" |
| A failed subagent disappears from the list as if it had succeeded, or its line gives no reason | "the chat lists failed subagents first" |
| A failed subagent stays in the list after the person's next message or after pi-subagents dropped its record, or its next failure doesn't show | "the chat lists failed subagents first", "the chat drops a failed subagent" |
| A failed subagent leaves the list although the person hasn't written since: the host sends a follow-up that they queued earlier, or another sender's message | "a failed subagent stays in the list while Pi gets a message", and `real-extensions.test.ts` "a failed subagent stays listed" |
| A process that ignores its stop signal leaves the list while it still runs | "the chat lists each running process" |
| A process that did not stop in time stays in the list after it has ended, because pi-processes doesn't notice (aliou/pi-processes#184) | "if a process did not stop in time and ends later" |
| After somebody kills a process that did not stop in time, a newly started process disappears from the list | "it no longer checks a process once" |
| A process leaves the list while one of its children still runs, or because it belongs to another user | "as long as one of its children runs", "another user's process" |
| The list also has the subagents that another subagent or a workflow started | "it leaves out the subagents" |
| A subagent that has no description shows as "Explore · undefined" | "without a description" |
| The lists stay after `/new` | "all three lists go when the session ends" |
| A new version of pi-subagents or pi-processes changes its events or its list, and the chat lists nothing | `real-extensions.test.ts`, which runs the real pi with the versions of both that CI installs |

## Terminal

| Failure | Test |
|---|---|
| `hc send` text arrives in pieces or the `<hc from>` envelope leaks into the prompt | `terminal.test.ts` "hc send": chunked bracketed paste → one user item with `from` |
| ESC alone vs an escape sequence; ESC ESC and Ctrl-C | `terminal.test.ts` "hc send": an arrow key doesn't abort; a lone ESC, ESC ESC and Ctrl-C each abort once; Ctrl-C drops the typed draft |
| OSC status wrong (no `blocked` for dialogs, no `done`) | `dialogs.test.ts`, `stream.test.ts` assert the OSC sequence |

## Rich content (v2)

How rich rendering can fail a user, and what covers it (`rich.test.ts` drives `scenarios/rich.json` through the real host, live then resumed):

| Failure | Covered by |
|---|---|
| A fence split wrong while streaming (prose swallowed into code, a block flickering between types) | the patches seen mid-stream: `markdown code:ts(open)`, then `… mermaid(open)` |
| A fence inside a list item not recognised, or its indentation left in the code | the `~~~sh` block in item 1, dedented; the list prose around it intact |
| Spans that don't spell the text (lost or doubled characters at scope edges) | `lines`/`outputLines` joined equal `code`/`output` |
| A keyword not marked, or nested scopes colouring a whole region (outer wins) | `export` is `syn:keyword`, `parse` `syn:function`, the comment `syn:comment` |
| An SVG a native renderer can't draw (CSS variables, `color-mix()`, web fonts, `foreignObject`) or labels as paths | the SVG has no `var(`/`color-mix`/`@import`/`foreignObject`; each label is a `<text>`; checked by hand with resvg (`tests/artifacts/host/rich-flowchart.resvg.png`) |
| `set_theme` not re-sending diagrams, or re-highlighting everything | the answer is upserted before the reply with a new SVG; its code block unchanged |
| ANSI colours lost, or escapes leaking into `output` | `✗ rejects junk` is `ansi1` in `outputLines`; `output` has no ESC |
| Diff numbering off by one, counts wrong, a hunk header parsed as a line | the exact `diffLines` kinds and old/new numbers; `+2 −1` |
| Usage of a tool-only message lost (run totals too low) | item 2's input = 2000 + 2400 |
| History differs from live (blocks, SVG path, metadata) | the resumed host's rich fields deep-equal the live ones; the SVG is re-rendered after the image folder is cleared |
| A huge answer making a record over 8 MiB | span budget per item (60k spans, later blocks lose `lines`), 2000 lines per block, diff text 256 KiB (not tested: a size bound) |
| Mermaid that beautiful-mermaid can't parse | ASCII art, else the source, plus `error` (checked by hand: `pie`) |

## Fork (`fork.test.ts`; `fork-live.test.ts` with LIVE=1 on the real Pi)

| Failure | Covered by |
|---|---|
| The fork keeps the chosen message, or drops the one before it | the timeline after the fork is the messages before it; live: the forked agent remembers APPLE, not BANANA |
| The original session changes | its file is byte-for-byte the same after the fork and the next prompt |
| The chat stays on the old session (file, lock, timeline), so the next prompt lands there | a new `sessionFile`; the next prompt is in the fork's file, not the original's |
| A skill comes back as Pi's expanded block | `fork_points` and the reply give `/skill:diagnose the crash` |
| An extension cancels Pi's fork and the chat half-switches | the error, and the same session and timeline |

## The branch (`git.test.ts`)

`ChatState.git`: the branch of the chat's folder, shown under the composer.

| Failure | Covered by |
|---|---|
| A folder that isn't a repo errors, or shows a stale branch | "not a repo, then one": `git` is null, no error notice |
| A repo made during the chat (`git init`) never shows | the same test: its unborn branch once the next run settles |
| A switch outside a run (the agent's bash, another terminal) shows only at the next turn | "the branch follows switches": a new branch, a rename, with no run |
| Detached HEAD breaks it | the same test: `detached`, `name` the commit |
| A linked worktree: its HEAD is under `.git/worktrees/<name>`, so watching the main `.git` misses its switches | "a linked worktree": a switch inside it updates; one in the main checkout doesn't |
| A folder below the repo's top | the worktree test runs in a subfolder |

## Updates (`update.test.ts`; E2E `update`)

A chat whose host started before an install runs older code (protocol.md v3.5).

| Failure | Covered by |
|---|---|
| The welcome and `herdr-chat-host build` disagree, so the install's build never matches a host's and every chat looks outdated | `update.test.ts` "the build" |
| A host hashes its files only after an install has replaced them, so its chat misses the update | `update.test.ts` "the build": a file changes after the host started, and the welcome still says the old build |
| A restart's shutdown hangs on a client that never closes its side, so the new host never starts | `update.test.ts` "shutdown ends the host even when a client never closes its side" |
| A host hangs on its way out | not covered: the chat kills a host terminal that's still live 5 s after its shutdown |
| A chat restarts before the person asks | E2E `update`: the host pids of A and B unchanged until Restart |
| A restart loses the conversation | E2E `update`: the same session file and the same messages after the restart |
| A restart blanks the chat while the new host reads the history (an empty snapshot first) | `resume.test.ts` "a restarted host that is still reading the history": pending snapshots are marked, the first unmarked one has it all; E2E `update`: A's Pi takes 3 s to read its history, and every debug dump from Restart to the new host shows all its messages (`update-restart-frames.tsv`) |
| After a restart, the turns from before a compaction are missing, or another branch's turns show | `real-pi.test.ts` "a compaction, the user's or pi's own"; `resume.test.ts` "a session that holds more than prompts and answers" |
| A session too large for one `get_entries` reply loads nothing | `resume.test.ts` "a session that Pi can't send in one reply": what the model still sees, and a notice |
| A long session's history (over 8 MiB) doesn't load after a restart | `resume.test.ts` "a session whose history is over 8 MiB": an 11 MiB session, every turn back, no warning |
| A restart unpins the chat in the agents list (the pin was the old host terminal's) | E2E `update`: A pinned, restarted on a new host terminal, still pinned |
| A working chat is cut off mid-turn | E2E `update`: B, asked while it works, keeps its old host and restarts once stopped |
| A chat waiting on its own sub-agents restarts, and their reports go to a dead terminal | not covered (quiet() requires no live child of the host's terminal) |
| A new host still on another build restarts again and again | E2E `update`: no second restart; not covered: a host that comes back on another build |
| A clone's edited host code makes every chat look outdated | not covered (a host started after `installedAt` never counts) |

## /resume's sessions (`sessions.test.ts`)

| Failure | Covered by |
|---|---|
| Only the newest 100 sessions exist | 402 Pi sessions: every one is listed, newest first, and an old one is found by a search |
| Another folder's sessions in this folder's list (a Pi `--session-dir` holds every folder's flat) | two folders' sessions, once in Pi's own folders and once in one `--session-dir`: this folder's list has only its own; every folder's has both, each with its folder and `here` |
| A search finds too much or too little | every word, case-insensitive; name and first message before folder; this folder's list ignores its own path |
| A line bigger than one read (a 1.5 MiB brief inlined in the first message, 3 MB of tool output) loses the first message or miscounts | that session: `@/tmp/big.md summarise it`, 3 messages (tool output isn't one) |
| A rename, a deleted session or a new one doesn't show | after `refresh`: the new name, the file gone, the new one first; without `refresh`, what was read before (protocol) |
| `pi @brief.md` rows show the brief | `@/tmp/review/brief.task.md go` |

## A newer Pi (`real-pi.test.ts`)

The other tests run a fake Pi or a recording, so they still pass if a newer Pi behaves differently.
These tests run the real Pi with a scripted model (`tests/real-pi/`).
CI installs a fixed version of Pi for them.

| Failure | Covered by |
|---|---|
| A newer Pi drops or renames an RPC message, a command or a field, and chats break although the other tests pass | a test each for a new chat, tools, streaming and Esc, the queue, a resumed session, the session list, forks, models, compaction, skills, images, dialogs, what an extension sets, a run that an extension starts, and retries |
| Pi doesn't say any more that a run is over, so every run ends 3 s late, through the `get_state` probe | "a new chat": the host's log has no "settled by get_state probe" |
| A newer Pi ends and starts its extensions at another time, and after `/new`, `/resume` or `/fork` the chat shows the old session's statuses or lacks the new session's | "after /new, /resume and /fork" |
| A newer Pi asks the new session's questions at another time, and after `/new` the chat shows the old session's question or lacks the new session's | "after /new, the old session's open question goes" |
| The session lock doesn't work with a newer Pi, and two Pis write one session | "a second chat can't open a session", "the lock extension" |
| A newer Pi keeps its sessions in another folder, and the list of every folder's sessions misses some | not covered (this folder's list also reads the folder of the chat's own session) |
| A newer Pi drops `turn_end`, and the usage changes only when the run ends | not covered |
| A newer Pi drops the number of a retry, and the notice always says "attempt 1" | not covered |
| A newer Pi writes a `!command` from its terminal UI or the summary of a branch into the session in another form | not covered |
