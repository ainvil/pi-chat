#!/usr/bin/env bash
# side: app
# Scene (#66, part 1): the user's Claude Code settings say
# permissions.defaultMode = "bypassPermissions". A new Claude Code chat should
# start in Bypass, and Bypass should be in the permission-mode picker.
#   tests/box/box scene <item> tests/box/scenes/claude-bypass-mode.sh --run before   (fails on main)
# play: the user opens the mode picker (Ctrl+Shift+A, the "mode" key on Linux).
set -euo pipefail
app() { /opt/box/app.sh "$@"; }
until_() { for _ in $(seq 150); do eval "$1" && return 0; sleep 0.1; done; return 1; }
case ${1:?setup, play, check or crop} in
  setup)
    . /home/box/live/env
    mkdir -p "$BASE/claude-config"
    echo '{"permissions": {"defaultMode": "bypassPermissions"}}' >"$BASE/claude-config/settings.json"
    DEV_DIR=/home/box/live "$REPO/tests/e2e/dev-ctl.sh" openc e2e claude >/dev/null
    until_ '[ "$(app dbg "d[\"connection\"][\"status\"]")" = connected ] && [ "$(app dbg "d[\"phase\"]")" = idle ] && [ "$(app dbg "d[\"capabilities\"] is not None")" = true ]'
    app do chat.focus >/dev/null; sleep 0.5
    app move 900 400 900 400
    sleep 0.5
    ;;
  play)
    sleep 0.8
    app key a Control_L Shift_L
    sleep 1.5
    ;;
  check)
    until_ '[ "$(app dbg "d[\"picker\"] is not None")" = true ]' || { echo "FAIL the permission-mode picker did not open"; exit 1; }
    mode=$(app dbg 'd["permissionMode"]')
    rows=$(app dbg '",".join(d["picker"]["labels"])')
    [ "$mode" = bypassPermissions ] && echo "$rows" | grep -qi bypass || {
      echo "FAIL with defaultMode bypassPermissions the chat starts in '$mode' and the mode picker offers [$rows], no Bypass"; exit 1; }
    echo "ok: mode $mode, picker [$rows]"
    ;;
  crop) echo '880:390:330:140' ;;
esac
