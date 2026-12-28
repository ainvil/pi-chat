# Two Macs with the Herdr app, both connected to one server, sourced by run.sh.
#
# --- flow `two-macs`: both show and drive the same chats ----------------------------------------------------------
# Each Mac is an app with a home folder and a herdr-core of its own. The server (server.sh) is a third core. After
# `mac a` or `mac b`, every helper (d, cmd, expect, do_…) acts on that Mac. Each Mac has its own file for fake-ssh.mjs,
# so one of them can lose its network while the other keeps it.
# Only one window of the display gets its keys, so this flow types and answers with the mod's own commands.
MAC=a
mac() {
  [ "$MAC" != "$1" ] || return 0
  if [ "$MAC" = a ]; then APP_PID_A=$APP_PID; else APP_PID_B=$APP_PID; fi
  MAC=$1
  if [ "$1" = a ]; then BASE=$BASE_A HC_SESSION=$SESSION_A APP_PID=$APP_PID_A; else BASE=$BASE_A/mac-b HC_SESSION=${SESSION_A}b APP_PID=$APP_PID_B; fi
  HERDR_APP_HOME=$BASE/home XDG_STATE_HOME=$BASE/state XDG_CONFIG_HOME=$BASE/config XDG_DATA_HOME=$BASE/data
  FAKE_SSH_SERVER=$BASE/server.json STATE=$HERDR_APP_HOME/data/pi-chat
}
# Runs the commands $1 on each Mac.
on_both() { mac a; eval "$1"; mac b; eval "$1"; }
# Checks condition $1 on each Mac.
both() { mac a; expect "$1" "$2 (Mac A)" "${3:-10}"; mac b; expect "$1" "$2 (Mac B)" "${3:-10}"; }
# Shows the chat's tab on this Mac: the mod's commands go to the chat that the app shows.
show() { do_ tab.select --id "$(d 'd["place"]["tab"]')"; sleep 0.4; }
say() {
  cmd clear; cmd "type:$1"; cmd click:send
  until_ '[ "$(d "d[\"composer\"][\"text\"]")" = "" ]' 5 || fail "Mac $MAC didn't send \"$1\": $(d 'd["composer"]["text"]')"
}
users() { d "[i['text'] for i in d['items'] if i['kind'] == 'user']"; }
# Both Macs show the items that the host has, in order.
same_items() {
  "$REPO/bin/herdr-chat-host" inspect --chat "$CHAT" --state-dir "$SRV_STATE" >"$ART/two-macs-host.json" 2>>"$LOG" || return 1
  python3 - "$ART/two-macs-host.json" "$BASE_A/home/data/pi-chat/debug/$CHAT.json" "$BASE_A/mac-b/home/data/pi-chat/debug/$CHAT.json" <<'PY'
import json, sys
a, b, c = ([(i["id"], i["kind"]) for i in json.load(open(p))["items"]] for p in sys.argv[1:])
sys.exit(0 if a and a == b == c else 1)
PY
}
# How many hosts run on the server for chat $1. (Processes, because after a restart herdr-core puts a shell with the
# labels of the host in the place of its terminal.)
srv_hosts() { pgrep -f "host/main.ts serve .*--chat $1( |\$)" | wc -l | tr -d ' '; }
# How many pis the hosts of chats $@ run. (The fake pi calls its process `pi`, as pi does.)
srv_pis() { local c; for c in "$@"; do pgrep -x -P "$(srv_reg "$c" pid)" pi; done | wc -l | tr -d ' '; }
# The answers that the fake pi on the server got to its dialogs, in order.
answers() { python3 -c '
import json, sys
print([r.get("value", r.get("confirmed", r.get("cancelled"))) for r in map(json.loads, open(sys.argv[1])) if r["type"] == "extension_ui_response"])' "$SRV_PI_LOG"; }
# Waits until no app has changed the server's layout document for 2 s. If two apps change it at nearly the same
# moment, Herdr drops one of the changes, also without our chat: a tab that one Mac just opened is gone.
quiet_layout() {
  local v new n=0
  v=$(srv_doc_version)
  for _ in $(seq 60); do
    sleep 0.5; new=$(srv_doc_version)
    if [ "$new" = "$v" ]; then n=$((n + 1)); else n=0 v=$new; fi
    [ $n -lt 4 ] || return 0
  done
  fail "the server's layout document keeps changing"
}
# Closes the tab of this Mac's chat soon after the chat opened. A new chat's mod writes the layout document once, to hide
# its host's pane. If the app closes a tab between that write and its next read of the document, the close is lost.
close_new_chat() {
  until_ '[ "$(d "d[\"hostHidden\"]")" = true ]' 20 || fail "the host's pane isn't hidden, so its write may still come"
  quiet_layout
  do_ tab.close --id "$(d 'd["place"]["tab"]')"
}
# Opens a chat in the server's space from this Mac ($1: the tab's name, $2: a session file or nothing), and sets CHAT and TAB.
open_on_server() {
  quiet_layout
  CHAT="c-$(openssl rand -hex 4)"
  TAB=$("$APP" do tab.new "$(python3 -c 'import json,sys; n,s,c,w,f=sys.argv[1:]; print(json.dumps({"name": n, "space": s, "mod": "pi-chat", "props": {"chat": c, "cwd": w, **({"session": f} if f else {})}}))' "$1" "$SRV_SPACE" "$CHAT" "$PROJ" "${2:-}")" 2>>"$LOG" |
    python3 -c 'import json,sys; print(json.load(sys.stdin)["tab"])') || fail "tab.new $1"
  echo "chat $CHAT ($1) in tab $TAB" >>"$LOG"
}
# Shows tab $TAB on both Macs. The Mac that didn't open it finds it in the server's layout document.
show_on_both() { both 'app_ls | grep -q "\"$TAB\""' "the app lists the chat's tab" 20; on_both 'do_ tab.select --id "$TAB"'; }

if want two-macs; then
  step "two-macs: a server, and two Macs that show its space"
  BASE_A=$BASE SESSION_A=$HC_SESSION APP_PID_A= APP_PID_B=
  # "ask": two dialogs. "keep working": a run that goes on for a few seconds. "crash": pi ends while messages wait.
  python3 - "$BASE/two-macs-scenario.json" <<'PY'
import json, sys
say = lambda text: {"assistant": {"text": text}}
json.dump({"prompts": [
    {"match": "^ask", "once": False, "steps": [
        {"dialog": {"method": "select", "title": "Which folder?", "options": ["build", "dist"]}},
        {"dialog": {"method": "select", "title": "Which branch?", "options": ["main", "next"]}},
        say("Both answered.")]},
    {"match": "^keep working", "once": False, "steps": [say("Started."), {"wait": 12000}, say("Finished.")]},
    {"match": "^crash", "once": False, "steps": [say("About to crash."), {"wait": 12000}, {"crash": 1}]},
]}, open(sys.argv[1], "w"), indent=1)
PY
  start_server "$BASE/two-macs-scenario.json"
  mac b
  private_home
  cp "$BASE_A/home/update-notes.json" "$HERDR_APP_HOME/"
  cp "$SRV_ENV" "$FAKE_SSH_SERVER"
  trap 'set +e; mac b; stop_mac_b; mac a; srv_cleanup; cleanup' EXIT
  stop_mac_b() { # (No command in it may fail, because run.sh runs under set -e.)
    kill "$APP_PID" 2>/dev/null || true; wait "$APP_PID" 2>/dev/null || true
    cp "$BASE/app.log" "$ART/app-mac-b.log" || true; rm -rf "$ART/mac-b"; cp -R "$STATE" "$ART/mac-b" || true
    hc server stop >/dev/null 2>&1 || true
    for p in $(pgrep -f '(hc|herdr-core) (serve|hold)'); do
      if env_of "$p" | grep -qx "XDG_STATE_HOME=$BASE/state"; then kill "$p" 2>/dev/null || true; fi
    done
    # The port forwards of fake-ssh.mjs outlive the app.
    # Their command lines name this Mac's state folder.
    for p in $(pgrep -f "$STATE"); do kill "$p" 2>/dev/null || true; done
  }
  install_mods "$CONFIG"
  hc server start >>"$LOG" 2>&1
  start_app
  expect '"$APP" status' "Mac B's app answers" 30
  [ "$OS" != Darwin ] || do_ app.hide
  on_both 'hc machine add box >>"$LOG" 2>&1 || fail "hc machine add box"'
  mac a
  open_server_space && ok "Mac A opens a space on the server" || fail "Mac A opens a space on the server"
  SRV_SPACE=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["space"])' "$BASE/server-space.json")
  mac b
  expect 'app_ls | grep -q "\"$SRV_SPACE\""' "Mac B shows the space too" 20

  step "two-macs: both show the same chat, and each can send"
  mac a; open_on_server shared; show_on_both
  SHARED=$CHAT
  both 'connected && [ "$(phase)" = idle ]' "connected, and pi is idle" 40
  [ "$(srv_hosts "$CHAT")" = 1 ] && ok "the server runs one host for the chat" || fail "$(srv_hosts "$CHAT") hosts for the chat"
  mac a; say "hello from A"
  both '[ "$(users)" = "[\"hello from A\"]" ] && [ "$(count_kind assistant)" = 1 ] && [ "$(phase)" = idle ]' "A's message and its answer" 15
  mac b; say "hello from B"
  both '[ "$(users)" = "[\"hello from A\", \"hello from B\"]" ] && [ "$(count_kind assistant)" = 2 ] && [ "$(phase)" = idle ]' "B's message and its answer" 15
  expect same_items "both show the host's items, in order"

  step "two-macs: both answer a dialog: the first answer counts, and the dialog closes on both"
  mac a; say "ask"
  both '[ "$(d "d[\"dialog\"][\"title\"]")" = "Which folder?" ]' "the first dialog"
  mac b; cmd key:enter
  both '[ "$(d "d[\"dialog\"][\"title\"]")" = "Which branch?" ]' "B's answer closed it, and the second dialog shows"
  [ "$(answers)" = "['build']" ] && ok "pi got B's answer" || fail "pi got $(answers)"
  # Both answer at once: A picks the first option and B the second one.
  mac b; cmd key:down
  mac a; "$APP" do pi-chat.key:enter >>"$LOG" 2>&1 & P1=$!
  mac b; "$APP" do pi-chat.key:enter >>"$LOG" 2>&1 & P2=$!
  wait "$P1" "$P2" || fail "the keys of the second dialog"
  both '[ "$(d "d[\"dialog\"]")" = null ] && [ "$(phase)" = idle ]' "the second dialog closed, and the run ended"
  case "$(answers)" in "['build', 'main']" | "['build', 'next']") ok "pi got one answer to it: $(answers)" ;; *) fail "pi got $(answers)" ;; esac

  step "two-macs: one switches the model, and the other shows it"
  mac a; say "/model anthropic/claude-sonnet-5"
  both '[ "$(d "d[\"model\"]")" = anthropic/claude-sonnet-5 ]' "the model that A set"
  mac b; say "/model local/tiny"
  both '[ "$(d "d[\"model\"]")" = local/tiny ]' "the model that B set"

  step "two-macs: several chats run at the same time"
  mac b; open_on_server second; show_on_both
  SECOND=$CHAT SECOND_TAB=$TAB
  both 'connected && [ "$(phase)" = idle ]' "the second chat connected" 40
  mac b; say "keep working"
  CHAT=$SHARED; mac a; show; say "keep working"
  WORKING='[ "$(dbg "$SHARED" "d[\"phase\"]")" = working ] && [ "$(dbg "$SECOND" "d[\"phase\"]")" = working ]'
  both "$WORKING" "both chats work" 5
  both '[ "$(dbg "$SHARED" "d[\"phase\"]")" = idle ] && [ "$(dbg "$SECOND" "d[\"phase\"]")" = idle ]' "both runs ended" 20
  expect same_items "the shared chat's items are the host's"
  CHAT=$SECOND; expect same_items "and so are the second chat's"
  CHAT=$SHARED; on_both show

  step "two-macs: text that the host hands back appears only on the Mac that sent it"
  mac a; say "crash"
  both '[ "$(phase)" = working ]' "pi works" 5
  mac b; say "from B"
  both '[ "$(d "len(d[\"queue\"][\"steering\"]) + len(d[\"queue\"][\"followUp\"])")" = 1 ]' "B's message waits" 5
  mac b; expect '[ "$(d "d[\"composer\"][\"text\"]")" = "from B" ]' "pi ended, and B's text is back in B's composer" 20
  sleep 1
  mac a; [ "$(phase)" = exited ] && [ "$(d 'd["composer"]["text"]')" = "" ] && ok "A's composer stays empty" || fail "A: $(phase), composer \"$(d 'd["composer"]["text"]')\""
  mac b; cmd clear; say "/reload"
  both '[ "$(phase)" = idle ]' "pi runs again" 20

  step "two-macs: A loses its network: the chat goes on, and B still shows it"
  mac a; N=$(count_kind assistant); say "keep working"
  both '[ "$(phase)" = working ]' "pi works" 5
  mac a; touch "$FAKE_SSH_SERVER.down"
  expect '[ "$(d "d[\"connection\"][\"status\"]")" = unreachable ]' "A says that it can't reach the server" 30
  mac b; connected && ok "B is still connected" || fail "B: $(d 'd["connection"]')"
  expect '[ "$(phase)" = idle ] && [ "$(count_kind assistant)" = $((N + 2)) ]' "B shows the end of the run" 20
  say "B goes on"
  expect '[ "$(phase)" = idle ] && [ "$(count_kind assistant)" = $((N + 3)) ]' "B sends another message, and pi answers" 10
  mac a; [ "$(d 'd["connection"]["status"]')" = unreachable ] && ok "A still waits for the server" || fail "A: $(d 'd["connection"]')"
  rm "$FAKE_SSH_SERVER.down"
  expect connected "A connects again" 90
  expect same_items "A shows what it missed" 15
  [ "$(srv_hosts "$CHAT")" = 1 ] && ok "the chat still has one host" || fail "$(srv_hosts "$CHAT") hosts for the chat"

  step "two-macs: A installs a host with a newer protocol version: B's chat works, and says that B has the older one"
  NEW="$BASE_A/host-new"
  mkdir -p "$NEW"; cp -R "$REPO/bin" "$REPO/host" "$REPO/package.json" "$NEW/"; ln -sfn "$REPO/node_modules" "$NEW/node_modules"
  V=$(sed -nE 's/^export const PROTOCOL_VERSION = ([0-9]+);$/\1/p' "$REPO/host/server.ts")
  # Raises the version in file $1 (constant $2) by one.
  bump() { grep -q "^export const $2 = $V;" "$1" || fail "$1 has no $2 = $V"; sed "s/^export const $2 = $V;/export const $2 = $((V + 1));/" "$1" >"$1.new" && mv "$1.new" "$1"; }
  bump "$NEW/host/server.ts" PROTOCOL_VERSION
  python3 - "$SRV_STATE/config.json" "$NEW/bin/herdr-chat-host" <<'PY'
import json, sys
c = json.load(open(sys.argv[1])); c["host"] = sys.argv[2]; json.dump(c, open(sys.argv[1], "w"), indent=1)
PY
  mac a; PID=$(srv_reg "$CHAT" pid)
  bump "$HERDR_APP_HOME/mods/pi-chat/.views/checkout/connection.js" PROTOCOL
  echo "// reload" >>"$HERDR_APP_HOME/mods/pi-chat/main.js"
  expect '[[ "$(d "d[\"connection\"][\"gap\"]")" == "The host on box runs an older pi-chat"* ]]' "A's new mod says that the host is older" 30
  show; cmd click:protocol:restart
  expect '[ "$(srv_reg "$CHAT" pid)" != "$PID" ] && connected && [ "$(d "d[\"connection\"][\"gap\"]")" = null ]' "A's chat restarted on the new host" 40
  mac b
  expect 'connected && [[ "$(d "d[\"connection\"][\"gap\"]")" == "This computer runs an older pi-chat than the host on box. The chat works."* ]]' "B's chat says that this Mac has the older version" 40
  say "B on the new host"
  both '[ "$(phase)" = idle ] && [[ "$(users)" == *"B on the new host\"]" ]]' "B's message reached the new host" 15
  [ "$(srv_hosts "$CHAT")" = 1 ] && ok "the chat still has one host" || fail "$(srv_hosts "$CHAT") hosts for the chat"

  step "two-macs: pi has a session open in a terminal on the server: a chat doesn't open it"
  # The session of a chat that has been closed, in a pi with our lock extension.
  mac b; open_on_server third; show_on_both
  mac b; expect 'connected && [ "$(phase)" = idle ]' "a third chat" 40
  say "hello"
  expect '[ "$(phase)" = idle ] && [ "$(count_kind assistant)" = 1 ]' "pi answers, so its session has a file" 15
  S=$(d 'd["sessionFile"]'); THIRD=$CHAT
  close_new_chat
  expect '[ "$(srv_hosts "$THIRD")" = 0 ]' "the third chat is closed" 20
  PI_T=$(srv hc run --bg --json --cwd "$PROJ" -- env FAKE_PI_MODE=tui "$NODE" "$FAKE/fake-pi.mjs" --mode rpc --session "$S" -e "$REPO/extension/herdr-chat-lock.ts" 2>>"$LOG" | tee -a "$LOG" | python3 -c 'import json,sys; print(json.load(sys.stdin)["address"])') || fail "hc run pi"
  expect '[ -e "$S.herdr-chat.lock" ]' "pi in terminal $PI_T has the session open" 10
  mac a; open_on_server fourth "$S"
  expect '[ "$(phase)" = conflict ] && [ "$(d "d[\"conflict\"][\"terminal\"]")" = "$PI_T" ]' "a chat on that session doesn't open it, and names pi's terminal" 40
  close_new_chat
  srv hc kill "$PI_T" >>"$LOG" 2>&1

  step "two-macs: two chats use one session, and the server restarts: one of them opens it again"
  CHAT=$SHARED; mac a; S=$(d 'd["sessionFile"]')
  mac b; open_on_server rival "$S"; show_on_both
  RIVAL=$CHAT
  both '[ "$(phase)" = conflict ] && [ "$(d "d[\"conflict\"][\"chat\"]")" = "$SHARED" ]' "the second chat on the session says that the first one has it" 40
  states() { for c in "$SHARED" "$RIVAL"; do echo "$(dbg "$c" 'd["connection"]["status"]') $(dbg "$c" 'd["phase"]')"; done | sort | tr '\n' ','; }
  # How often this Mac's views of the two chats have connected.
  connects() { echo "$(dbg "$SHARED" 'd["connection"]["connects"]') $(dbg "$RIVAL" 'd["connection"]["connects"]')"; }
  mac a; WAS_a=$(connects); mac b; WAS_b=$(connects)
  PID1=$(srv_reg "$SHARED" pid) PID2=$(srv_reg "$RIVAL" pid)
  srv hc server stop >>"$LOG" 2>&1
  srv hc server start >>"$LOG" 2>&1
  # herdr-core starts both hosts again, at the same moment (host/resume.ts).
  # An app that reconnects can start the stopped core before this script does, so this looks for new hosts, not for none.
  expect 'N1=$(srv_reg "$SHARED" pid) N2=$(srv_reg "$RIVAL" pid); [ -n "$N1" ] && [ "$N1" != "$PID1" ] && [ -n "$N2" ] && [ "$N2" != "$PID2" ]' "herdr-core started both hosts again" 30
  for m in a b; do
    mac $m; read -r W1 W2 <<<"$(eval "echo \$WAS_$m")"
    expect 'read -r N1 N2 <<<"$(connects)" && [ "$N1" -gt "$W1" ] && [ "$N2" -gt "$W2" ] && [ "$(states)" = "connected conflict,connected idle," ]' \
      "both chats are back without a click: one has the session, and the other one says so (Mac $m)" 60
  done
  [ "$(srv_hosts "$SHARED") $(srv_hosts "$RIVAL")" = "1 1" ] && ok "each chat has one host" || fail "hosts: $(srv_hosts "$SHARED") $(srv_hosts "$RIVAL")"
  [ "$(srv_pis "$SHARED" "$RIVAL")" = 1 ] && ok "only one of the hosts runs a pi" || fail "the two hosts run $(srv_pis "$SHARED" "$RIVAL") pis"

  step "two-macs: closing a chat's tab on either Mac ends the chat on both"
  for m in a b; do
    mac a; CHAT=$SHARED; [ $m = a ] || CHAT=$SECOND
    if [ $m = b ]; then TAB=$SECOND_TAB; show_on_both; both connected "the second chat runs again too" 60; fi
    # A restarted chat has a new host, so its mod writes the layout document again to hide that host's pane (close_new_chat).
    for c in "$CHAT" "$RIVAL"; do
      until_ 'srv_hidden "$(srv_reg "$c" terminal)"' 30 || fail "the pane of $c's new host isn't hidden, so its write may still come"
    done
    quiet_layout
    mac $m; T=$(d 'd["place"]["tab"]')
    do_ tab.close --id "$T"
    both '! app_ls | grep -q "\"$T\""' "the tab that Mac $m closed is gone" 20
    expect '[ "$(srv_hosts "$CHAT")" = 0 ]' "and its host on the server ended" 30
  done
  sleep 3
  [ "$(srv_hosts "$SHARED") $(srv_hosts "$SECOND")" = "0 0" ] && ok "no Mac started a closed chat again" || fail "a closed chat has a host again"

  mac b; expect no_mod_errors "no mod errors on Mac B" 3
  stop_mac_b; mac a; srv_cleanup
  trap cleanup EXIT
fi
