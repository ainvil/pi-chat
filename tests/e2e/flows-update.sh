# The update flow, sourced by run.sh.

# config.json as an install writes it, a host's build.
CFGF="$HERDR_APP_HOME/mods/chat/config.json"
# setcfg k=v…: set keys in config.json; `installed` also stamps installedAt (an install happened now).
setcfg() { python3 - "$CFGF" "$@" <<'PY'
import json, sys, time
p = sys.argv[1]; c = json.load(open(p))
for kv in sys.argv[2:]:
    if kv == "installed": c["installedAt"] = int(time.time() * 1000); continue
    k, v = kv.split("=", 1); c[k] = v
json.dump(c, open(p, "w"), indent=1)
PY
}
build_of() { "$1" build | python3 -c 'import json,sys; print(json.load(sys.stdin)["build"])'; }

# --- flow `update`: an install with new host code, under open chats ----------------------------
# Nothing restarts until the person asks: the Restart in the chat's bar, or /reload. The chat
# (not a sub-agent) then restarts its host on the same session, a working one once its turn ends.
if want update; then
  step "update: chats on older host code restart on the same session when the person says so"
  # What an install does to a running app: new mod files (the app reloads them), config.json naming the new host.
  reload_mods() { printf '\n// e2e reload %s\n' "$RANDOM" >>"$HERDR_APP_HOME/mods/chat/main.js"; }
  # An install with new host code: this checkout's host, one line changed (so another build).
  new_host() {
    local dir="$BASE/host-$1"
    mkdir -p "$dir"; cp -R "$REPO/bin" "$REPO/host" "$REPO/package.json" "$dir/"; ln -sfn "$REPO/node_modules" "$dir/node_modules"
    printf '\n// e2e: version %s\n' "$1" >>"$dir/host/build.ts"
    echo "$dir/bin/herdr-chat-host"
  }
  show_tab() { do_ tab.select --id "$(dbg "$1" 'd["place"]["tab"]')"; sleep 0.5; }

  V1_BUILD=$(build_of "$REPO/bin/herdr-chat-host")
  setcfg build="$V1_BUILD" version=0.2.0 installed
  sleep 1

  # A: idle with a conversation. B: working (a bash that runs until stopped). S: a sub-agent's chat.
  # A's Pi takes 3 s to read its history (slow-history.json), as a long session's does.
  A=$(open_chat upd-idle slow-history); CHAT=$A; ready
  send_text "quick: hello before the update"
  expect '[ "$(phase)" = idle ]' "A: the first turn ended" 15
  A_SESSION=$(reg "$A" sessionFile); A_PID=$(reg "$A" pid); A_USERS=$(count_kind user)
  # The person pinned A in the agents list: the pin is its host terminal's.
  A_OLD_HOST=$(reg "$A" terminal)
  do_ terminal.pin --terminal "$A_OLD_HOST" --pinned true
  expect '[ "$(d "d[\"hostAgent\"][\"pinned\"]")" = true ]' "A: pinned in the agents list" 10
  B=$(open_chat upd-busy abort); CHAT=$B; ready
  B_SESSION=$(reg "$B" sessionFile)
  RUN=$(hc run --bg --json --parent "$SHELL_T" --name upd-sub --cwd "$PROJ" -- env FAKE_PI_SCENARIO="$SCEN/abort.json" "$REPO/bin/herdr-chat-subagent" --provider pi 2>>"$LOG") || fail "hc run the sub-agent"
  SUB=$(echo "$RUN" | python3 -c 'import json,sys; print(json.load(sys.stdin)["address"])')
  until_ '[ -n "$(term_field "$SUB" "t[\"labels\"].get(\"herdr-chat.chat\")")" ]' 10 || fail "the sub-agent labeled itself"
  SUBCHAT=$(term_field "$SUB" 't["labels"]["herdr-chat.chat"]')
  until_ '[ -n "$(reg "$SUBCHAT" port)" ]' 10 || fail "the sub-agent's host registered"
  SUB_PID=$(reg "$SUBCHAT" pid)
  [ "$(reg "$A" build)" = "$V1_BUILD" ] && ok "the registry records the host's build" || fail "registry build $(reg "$A" build), want $V1_BUILD"
  CHAT=$B; show_tab "$B"
  send_text "build it"
  expect '[ "$(phase)" = working ]' "B: working (a long bash)" 15
  [ "$(dbg "$A" 'd["update"]["outdated"]')" = false ] && ok "same build: nothing to update" || fail "A outdated before any install"

  step "update: install 0.3.0 (new host code): nothing restarts before the person asks"
  V2_HOST=$(new_host 0.3.0); V2_BUILD=$(build_of "$V2_HOST")
  [ "$V2_BUILD" != "$V1_BUILD" ] && ok "the changed host has another build ($V2_BUILD)" || fail "same build after a change"
  setcfg host="$V2_HOST" build="$V2_BUILD" version=0.3.0 installed
  reload_mods
  expect '[ "$(dbg "$A" "d[\"update\"][\"outdated\"]")" = true ] && [ "$(dbg "$B" "d[\"update\"][\"outdated\"]")" = true ]' "A and B know their host is older" 15
  B_PID=$(reg "$B" pid); sleep 3
  [ "$(reg "$A" pid)" = "$A_PID" ] && [ "$(reg "$B" pid)" = "$B_PID" ] && [ "$(dbg "$A" 'd["update"]["wanted"]')" = false ] &&
    ok "nothing restarts: the bar in each chat offers it" || fail "a chat restarted before the person asked"
  CHAT=$A; show_tab "$A"; shot update-1-bar 0.3
  # Every debug dump of A from the Restart on, until its new host has the history: what the person
  # saw of the conversation during the restart (the artifact: update-restart-frames.tsv).
  FRAMES="$ART/update-restart-frames.tsv"
  printf 'ms\twrites\tconnection\tphase\theld\tusers\n' >"$FRAMES"
  ( last=; end=$((SECONDS + 40)); while [ $SECONDS -lt $end ]; do
      f=$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print("\t".join(str(x) for x in [d["at"], d["writes"], d["connection"]["status"], d["phase"], d.get("held"), len([i for i in d["items"] if i["kind"] == "user"])]))' "$STATE/debug/$A.json" 2>/dev/null) || continue
      [ "$f" = "$last" ] || { echo "$f" >>"$FRAMES"; last=$f; }
      sleep 0.05
    done ) &
  FRAMES_PID=$!
  cmd click:update:restart

  step "update: A restarts at once, on the same session; B once its turn ends; the sub-agent never"
  expect '[ "$(reg "$A" pid)" != "$A_PID" ] && [ "$(d "d[\"held\"]")" = true ]' "A: the new host is reading the history; the chat keeps showing the conversation" 30
  [ "$(count_kind user)" = "$A_USERS" ] && ok "A: all $A_USERS messages on screen while the history loads" || fail "A: $(count_kind user) messages while the history loads, want $A_USERS"
  show_tab "$A"; shot update-2a-history-loading 0.2
  expect '[ "$(reg "$A" pid)" != "$A_PID" ] && [ "$(dbg "$A" "d[\"update\"][\"outdated\"]")" = false ] && connected' "A: a new host, on the new build" 30
  [ "$(reg "$A" sessionFile)" = "$A_SESSION" ] && ok "A: the same session" || fail "A's session changed: $(reg "$A" sessionFile)"
  expect '[ "$(count_kind user)" = "$A_USERS" ] && [ "$(d "d[\"held\"]")" = false ]' "A: the conversation is still there ($A_USERS messages), now the new host's" 10
  kill "$FRAMES_PID" 2>/dev/null || true; wait "$FRAMES_PID" 2>/dev/null || true
  BLANK=$(awk -F'\t' -v n="$A_USERS" 'NR > 1 && $6 != n' "$FRAMES" | wc -l | tr -d ' ')
  [ "$BLANK" = 0 ] && [ "$(wc -l <"$FRAMES" | tr -d ' ')" -gt 3 ] && ok "A: every frame of the restart showed all $A_USERS messages ($(($(wc -l <"$FRAMES") - 1)) frames, update-restart-frames.tsv)" ||
    fail "A: $BLANK frames of the restart showed fewer messages (update-restart-frames.tsv)"
  A_NEW_HOST=$(reg "$A" terminal)
  [ "$A_NEW_HOST" != "$A_OLD_HOST" ] && ok "A: a new host terminal ($A_NEW_HOST)" || fail "A: the same host terminal after a restart"
  expect '[ "$(d "d[\"hostAgent\"][\"pinned\"]")" = true ]' "A: still pinned (the new host has the old one's pin)" 10
  expect '[ "$(d "d[\"flash\"]")" = "Restarted on herdr-chat 0.3.0" ]' "A: says it restarted on 0.3.0" 10
  [ "$(d 'd["byeAt"]')" = null ] && ok "A: not shown as closed by another chat" || fail "A byeAt $(d 'd["byeAt"]')"
  A_TAB=$(d 'd["place"]["tab"]'); A_HOST=$(d 'd["host"]["address"]')
  expect '[ "$(tab_panes "$A_TAB" | wc -l | tr -d " ")" = 2 ] && hidden_in "$A_TAB" "$A_HOST"' "A's tab: the chat and its new host, hidden (no pane left from the old one)" 15
  CHAT=$B; show_tab "$B"
  cmd click:update:restart
  sleep 3
  [ "$(phase)" = working ] && [ "$(reg "$B" pid)" = "$B_PID" ] && ok "B: asked while it works: it keeps its host" || fail "B: phase $(phase), pid $B_PID -> $(reg "$B" pid)"
  shot update-2-waiting 0.3
  cmd click:stop
  expect '[ "$(reg "$B" pid)" != "$B_PID" ] && [ "$(dbg "$B" "d[\"update\"][\"outdated\"]")" = false ] && connected' "B: its turn stopped: a new host, on the new build" 30
  [ "$(reg "$B" sessionFile)" = "$B_SESSION" ] && ok "B: the same session" || fail "B's session changed"
  [ "$(reg "$SUBCHAT" pid)" = "$SUB_PID" ] && [ "$(term_field "$SUB" 't["state"]')" = live ] && ok "the sub-agent's host is untouched (its parent's)" || fail "the sub-agent was restarted"
  A_PID=$(reg "$A" pid); sleep 3
  [ "$(reg "$A" pid)" = "$A_PID" ] && ok "no second restart (A's host stays)" || fail "A restarted again"

  step "update: 0.4.0: /reload restarts an outdated host too"
  V3_HOST=$(new_host 0.4.0); V3_BUILD=$(build_of "$V3_HOST")
  setcfg host="$V3_HOST" build="$V3_BUILD" version=0.4.0 installed
  reload_mods
  expect '[ "$(dbg "$B" "d[\"update\"][\"outdated\"]")" = true ]' "B knows its host is older again" 15
  B_PID=$(reg "$B" pid); ready
  send_text "/reload"
  expect '[ "$(reg "$B" pid)" != "$B_PID" ] && [ "$(dbg "$B" "d[\"update\"][\"outdated\"]")" = false ]' "B: /reload restarts the outdated host" 30
  [ "$(reg "$B" sessionFile)" = "$B_SESSION" ] && ok "B: still the same session" || fail "B's session changed"
  hc kill "$SUB" >>"$LOG" 2>&1 || true
  # Its chats go (their hosts end with their tabs).
  for c in "$A" "$B"; do do_ tab.close --id "$(dbg "$c" 'd["place"]["tab"]')"; done
  until_ '[ -z "$(reg "$A" pid)" ] && [ -z "$(reg "$B" pid)" ]' 15 || note "a chat's host outlived its tab"
fi
