if want stall; then
  step "stall: a chat streams while another mod keeps the app's JS thread busy"
  STALL_LOG="$ART/stall.txt"; : >"$STALL_LOG"
  mkdir -p "$HERDR_APP_HOME/mods/staller"; cp "$E2E/stall/main.js" "$E2E/stall/mod.json" "$HERDR_APP_HOME/mods/staller/"
  sleep 2
  STALLER=$("$APP" do tab.new "{\"name\":\"staller\",\"space\":\"$SPACE\",\"mod\":\"staller\",\"props\":{}}" | python3 -c 'import json,sys; print(json.load(sys.stdin)["tab"])') ||
    fail "tab.new staller"
  do_ tab.select --id "$STALLER"
  STALLS=0
  stall_for() {
    STALLS=$((STALLS + 1))
    echo "$1" >"$HERDR_APP_HOME/stall-$STALLS"
    until_ '[ -f "$HERDR_APP_HOME/stalled-$STALLS" ]' 20 || fail "the staller never ran stall $STALLS ($1 ms)"
  }
  stall_row() {
    local when=$1 ms=$2 c0 c1 s0 s1 ph row
    c0=$(d 'd["connection"]["connects"]'); s0=$(d 'd["snapshots"]')
    stall_for "$ms"; sleep 2
    c1=$(d 'd["connection"]["connects"]'); s1=$(d 'd["snapshots"]'); ph=$(phase)
    row="$when stall ${ms}ms: connects $c0->$c1 snapshots $s0->$s1 phase $ph"
    printf '%s\n' "$row" >>"$STALL_LOG"
    [ "$c0" = "$c1" ] && [ "$s0" = "$s1" ] || fail "$row: the link dropped"
    [ "$when" = idle ] || [ "$ph" = working ] || fail "$row: the turn ended before the stall did"
    ok "$row"
  }

  CHAT=$(open_chat stall long-stream); ready
  stall_row idle 3200
  send_text "stream please"
  expect '[ "$(phase)" = working ]' "the answer streams" 10
  sleep 2
  for ms in 400 800 1600 3200; do stall_row streaming "$ms"; done
  cmd click:stop
  expect '[ "$(phase)" = idle ]' "stopped" 10
  do_ tab.close --id "$(d 'd["place"]["tab"]')"
  do_ tab.close --id "$STALLER"
  rm -rf "$HERDR_APP_HOME/mods/staller"
  cat "$STALL_LOG"
fi
