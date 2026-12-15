#!/usr/bin/env bash
# side: app
# Scene: switching to a chat's tab gives the composer the keyboard.
#   tests/box/box scene <item> tests/box/scenes/chat-tab-focus.sh --run after
# The person is in the shell's tab, clicks the chat's tab label (not the chat body),
# waits a moment and types. The text should land in the composer.
set -euo pipefail
app() { /opt/box/app.sh "$@"; }
until_() { for _ in $(seq 100); do eval "$1" && return 0; sleep 0.1; done; return 1; }
. /home/box/live/env
case ${1:?setup, play, check or crop} in
  setup)
    node "$REPO/install/layout.ts" install "$HERDR_APP_HOME" --app "$APP" >/dev/null
    until_ '[ "$(app status | python3 -c "import json,sys; print(json.load(sys.stdin)[\"layout\"])")" = main-copy ]'
    app chat tools chatA >/dev/null
    until_ '[ "$(app dbg "d[\"connection\"][\"status\"]")" = connected ] && [ "$(app dbg "d[\"phase\"]")" = idle ] && [ "$(app dbg "d[\"hostHidden\"]")" = true ]'
    # The box's display has no window manager: give the Herdr window the X input focus,
    # as a desktop does for the window the person is using (the app reads it as active).
    for w in $(xdotool search --onlyvisible --name . 2>/dev/null); do xdotool windowfocus --sync "$w" 2>/dev/null || true; done
    until_ '[ "$(app dbg "d[\"windowActive\"]")" = True ] || [ "$(app dbg "d[\"windowActive\"]")" = true ]' || { echo "setup: the Herdr window never became active" >&2; exit 1; }
    # The shell's tab in front: the chat's tab is in the background.
    app do pane.focus --terminal "$SHELL_T" >/dev/null
    app move 900 600 900 600
    sleep 1.5
    ;;
  play) # click the chat's tab label, wait a second, type: no click in the chat
    app sequence '[["move",900,600,387,20,20],["sleep",0.3],["click",387,20],["sleep",0.3],["move",387,20,900,600,10]]'
    sleep 1.2
    app type "hello"
    sleep 1
    ;;
  check)
    act=$(app dbg 'd.get("windowActive")'); f=$(app dbg 'd["focusedPane"]'); me=$(app dbg 'd["place"]["pane"]')
    text=$(app dbg 'd["composer"]["text"]')
    app shot /home/box/out/after-play.png >/dev/null || true
    echo "state: focused pane $f, the chat's pane $me, window active $act"
    [ -n "$me" ] && [ "$f" = "$me" ] || { echo "FAIL broken run: the chat's pane is not the focused one after the tab click"; exit 1; }
    [ "$text" = hello ] || { echo "FAIL switched to the chat's tab and typed hello: the composer is empty"; exit 1; }
    echo "ok: the composer holds 'hello' after the tab switch"
    ;;
  crop) echo '1280:820:0:0' ;;
esac
