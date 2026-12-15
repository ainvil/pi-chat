#!/usr/bin/env bash
# side: app
# Scene: the chat's tab has a split, and the person last used the split's shell.
# Switching back to that tab must leave the keyboard in the shell, not pull it
# into the composer (the negative of chat-tab-focus.sh).
#   tests/box/box scene <item> tests/box/scenes/chat-tab-focus-split.sh --run after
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
    for w in $(xdotool search --onlyvisible --name . 2>/dev/null); do xdotool windowfocus --sync "$w" 2>/dev/null || true; done
    until_ '[ "$(app dbg "d[\"windowActive\"]")" = True ] || [ "$(app dbg "d[\"windowActive\"]")" = true ]' || { echo "setup: the Herdr window never became active" >&2; exit 1; }
    # A shell split beside the chat, and the person's focus in it.
    me=$(app dbg 'd["place"]["pane"]')
    "$APP" do pane.split --direction right --pane "$me" > /home/box/out/split.json
    new=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["pane"])' /home/box/out/split.json)
    sleep 1.5
    "$APP" do pane.focus --pane "$new" >/dev/null
    until_ '[ "$(app dbg "d[\"focusedPane\"]")" = "$new" ]'
    sleep 1
    # Then the shell's tab in front.
    app do pane.focus --terminal "$SHELL_T" >/dev/null
    app move 900 600 900 600
    sleep 1.5
    ;;
  play) # click the chat's tab label, wait, type: the split's shell had the keyboard last
    app sequence '[["move",900,600,387,20,20],["sleep",0.3],["click",387,20],["sleep",0.3],["move",387,20,900,600,10]]'
    sleep 1.2
    app type "hello"
    sleep 1
    ;;
  check)
    new=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["pane"])' /home/box/out/split.json)
    f=$(app dbg 'd["focusedPane"]'); text=$(app dbg 'd["composer"]["text"]')
    echo "state: focused pane $f, the split's pane $new"
    app shot /home/box/out/after-play.png >/dev/null || true
    [ "$f" = "$new" ] || { echo "FAIL broken run: the split's pane is not the focused one after the tab click"; exit 1; }
    [ -z "$text" ] || { echo "FAIL the split's shell had the focus, but the composer took the keys: '$text'"; exit 1; }
    echo "ok: the keys stayed in the split's shell, the composer is empty"
    ;;
  crop) echo '1280:820:0:0' ;;
esac
