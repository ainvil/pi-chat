# Chat shortcuts

The chat binds these keys in its own key context only: they work while the
chat pane has the keyboard, never in a terminal pane, and none of them is one
of Herdr's keys or a key in the shipped `keys.json`.

The defaults below are macOS's (`keys.default.json`).

**On Linux** `keys.default.linux.json` replaces the chords that differ there:
Ctrl where macOS has ⌘ (Super belongs to the desktop), on chords that Herdr's
own Linux keys, the desktop and the chat's text fields leave free:

| Action | Linux default |
|---|---|
| `model` / `effort` | Ctrl+Shift+M / Ctrl+Shift+I |
| `tui` | Ctrl+Alt+Shift+T |
| `resume` | Ctrl+Shift+R |
| `latest` | Ctrl+Shift+↓ |
| `focusComposer` | Ctrl+L |
| `newChat` | Ctrl+Alt+N |

The others are the same as on macOS. Ctrl+C is a text field's copy there, so
`stop` on Ctrl+C works outside the composer and the pickers' fields only (the
Stop button's tooltip leaves it out); Esc stops the run anywhere. Checked
against Herdr 0.1.16's Linux keys, gpui-kit's text fields
(`crates/base/src/input/base/state.rs`), GNOME's defaults
(`org.gnome.desktop.wm.keybindings`, gnome-shell, gnome-settings-daemon's
media keys with Ubuntu's Ctrl+Alt+T) and KDE Plasma's (KWin, plasma-workspace,
Konsole's Ctrl+Alt+T).

| Action | Default | What it does |
|---|---|---|
| `steer` | ↩ (`enter`) | Sends the message. While the agent works, it **steers**: the message joins the blue "Steer: next turn" lane and reaches the agent at its next step. |
| `followUp` | ⌥↩ (`alt-enter`) | Sends the message. While the agent works, it **queues a follow-up**: the message waits in the yellow "Follow-up: after this run" lane and is sent when the run ends, one per run. |
| `model` | ⇧⌘M (`cmd-shift-m`) | Opens the model picker. Press it again to close the picker. |
| `effort` | ⇧⌘T (`cmd-shift-t`) | Opens the thinking-level (effort) picker. |
| `cycleEffort` | ⇧⇥ (`shift-tab`) | Switches to the next thinking level, wrapping around, and says it in the hint line ("Thinking: high"). It works only in the composer, and not while a menu is open. |
| `stop` | ⌃C (`ctrl-c`) | Stops the agent's run. Esc stops it too. |
| `tui` | ⌥⌘T (`cmd-alt-t`) | Continues the chat in the agent's own terminal UI (`/tui`). |
| `resume` | ⇧⌘R (`cmd-shift-r`) | Opens the sessions picker (`/resume`). |
| `latest` | ⇧⌘B (`cmd-shift-b`) | Scrolls to the latest message. |
| `prevTurn` / `nextTurn` | ↑ / ↓ (`up` / `down`) | Goes to the turn before, or to the next one, and puts its prompt at the top. They work while the conversation has the keyboard: click in it first. |
| `focusComposer` | ⌘L (`cmd-l`) | Puts the keyboard back in the composer and closes an open picker. |
| `newChat` | ⇧⌘N (`cmd-shift-n`) | Opens a new chat tab in the same folder. |

After a click in the conversation, it has the keyboard, and the composer's border is dimmed.
If you then type or paste, the text goes into the composer, which takes the keyboard back.
Esc gives it back too, if no run works and no question waits for you.
⌘C (Ctrl+C on Linux) copies the text you selected in an answer.
Without a selection, Ctrl+C stops the run, as `stop` says.
In the composer, ↑ and ↓ go through the messages you sent before, as long as you haven't typed anything.

A subagent's conversation has no composer, so it keeps the keyboard, and what you type goes nowhere.
Esc goes back to the chat, and so does `focusComposer`.
If a question waits for you there, ↑, ↓ and Enter choose an answer, and Esc cancels the question.

Both `steer` and `followUp` work in the composer only. In a menu Enter picks.
Shift+Enter is always a new line. If you unbind `steer` (or move it to another
chord), Enter in the composer types a new line.

## Favorite models

In the model picker, **Ctrl+S** adds or removes a star without switching models.
The picker opens on **Favorites** if any available model has a star. Use Tab to see **All**.
Stars also set which models Pi cycles through with Ctrl+P. They change `enabledModels`
in the project's `.pi/settings.json` if it defines that list, otherwise in the agent's settings.
Removing a star from a group like `anthropic/*` replaces the pattern with the other
currently available models, so future models won't join that group automatically.

## The queue

The lanes above the composer hold what you sent while the agent works, oldest
first. On each row you can:
- click it: the text (and its images) goes back into the composer and leaves
  the queue. Sending puts it back: a follow-up back with the follow-ups, a
  steer as a steer;
- ⇄: a follow-up steers now; a steer waits for the run's end instead;
- ×: remove it.

Esc while the agent works stops it, and both lanes come back into the composer.

You can take a steer back until Pi gives it to the model. You can always take
a follow-up back, because the chat holds it, not Pi.

The action `newChat` works only in a chat.
To open a chat from anywhere in Herdr, set one of Herdr's global keys in Herdr's own `keys.json`:

```json
{ "global": { "cmd-i": "mod.open:new-pi-chat" } }
```

macOS turns ⌘. into Esc before an app sees it, so `stop` uses ⌃C.

## Your own keys

Put your overrides in `~/.config/herdr-app/data/pi-chat/keys.json`. It uses the
same shape as `keys.default.json` in this folder, and goes over the defaults
(on Linux, over the Linux ones):

```json
{
  "model": "cmd-shift-y",
  "stop": null,
  "latest": ["cmd-shift-b", "cmd-shift-down"]
}
```

- A string binds one chord. A list binds several.
- `null` unbinds the action.
- Actions you leave out keep their defaults.
- Chords use Herdr's spelling: `cmd`, `ctrl`, `alt`, `shift`, joined with `-`.
  A space separates the steps of a sequence. `cmd` is the platform key: ⌘ on
  macOS, Super on Linux (where the desktop often takes it), so on Linux you
  usually want `ctrl`. The chat shows `cmd` as "Super" there.
- On Linux a chord that is a text field's own key (Ctrl+C, Ctrl+A, Ctrl+Z,
  Ctrl+End and the other Ctrl editing keys) works outside the chat's text
  fields only, whatever action you bind it to: inside them it stays theirs.
- A chord you give one action leaves the action that has it by default. For
  example `{"effort": "shift-tab"}` takes Shift+Tab from `cycleEffort`, so
  you don't have to unbind `cycleEffort` too.
- If a chord is invalid, only its own action loses its binding. The chat's
  debug dump lists the error under `keyErrors`, along with a chord you bound
  to two actions.

Pi's TUI opens its model picker with ⌃L.
To use that key here too, write `{"model": "ctrl-l"}`.
The composer's text field doesn't use ⌃L, so the key reaches the chat.
On Linux, this takes ⌃L from `focusComposer`.

The chat reads the file when it starts. After you edit it, restart the app.
A mod reload rebinds your keys too, but a key that you removed can stay bound
until the app restarts.

Tooltips (the model and effort chips, the Stop button), picker titles and
the `/` menu (`/model`, `/thinking`, `/resume`, `/tui`) show the key that is
bound now.
