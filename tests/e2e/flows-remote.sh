# A chat in a server's space, sourced by run.sh.
#
# --- flow `remote`: "New pi chat" in a server's space runs the chat's host on the server --------------------------
# The server is a second private herdr-core session on this computer, with a home folder of its own. A script takes
# the place of ssh (fake-ssh.mjs): herdr-core finds it through HC_SSH, and the chat's forward through PI_CHAT_SSH
# (lib.sh sets both before the app and the core start). The server has its own install: config.json and settings.json
# in the host's state folder there.
if want remote; then
  step "remote: a second core as the server, and a space on it"
  SRV="$BASE/server"
  SRV_HOME="$SRV/home"
  SRV_STATE="$SRV_HOME/.local/state/pi-chat"
  mkdir -p "$SRV_HOME" "$SRV/state" "$SRV/config" "$SRV/data" "$SRV_STATE"
  python3 - "$FAKE_SSH_SERVER" "pcs${HC_SESSION#pce}" "$SRV" "$SRV_HOME" <<'PY'
import json, sys
path, session, srv, home = sys.argv[1:]
json.dump({"HC_SESSION": session, "XDG_STATE_HOME": f"{srv}/state", "XDG_CONFIG_HOME": f"{srv}/config",
           "XDG_DATA_HOME": f"{srv}/data", "HOME": home}, open(path, "w"))
PY
  # The command that follows, run against the server's core, with the server's environment.
  srv() { env $(python3 -c 'import json,sys; print(" ".join(f"{k}={v}" for k, v in json.load(open(sys.argv[1])).items()))' "$FAKE_SSH_SERVER") "$@"; }
  srv_cleanup() {
    for t in $(srv hc ls --json 2>/dev/null | python3 -c 'import json,sys; print(" ".join(t["address"] for t in json.load(sys.stdin)["terminals"]))' 2>/dev/null); do
      srv hc kill "$t" >/dev/null 2>&1
    done
    srv hc server stop >/dev/null 2>&1
    # (Under run.sh's set -e, the function must not return the status of a process that belongs to another core.)
    for p in $(pgrep -f '(hc|herdr-core) (serve|hold)'); do
      if env_of "$p" | grep -qx "XDG_STATE_HOME=$SRV/state"; then kill "$p" 2>/dev/null || true; fi
    done
  }
  trap 'srv_cleanup; cleanup' EXIT
  # The server's own document of the app's layout, and its terminal $1's panes there: "<tab> <pane> hidden|shown".
  srv_doc() {
    printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"hello","params":{"generation":1}}' \
      '{"jsonrpc":"2.0","id":2,"method":"doc.get","params":{"name":"herdr-app"}}' | srv hc connect |
      python3 -c 'import json,sys; print(json.dumps([json.loads(l) for l in sys.stdin if l.strip()][-1]["result"]["value"]))'
  }
  srv_node_of() {
    srv_doc | python3 -c '
import json, sys
doc = json.load(sys.stdin)
def walk(tab, n):
    c = n.get("content") or {}
    if c.get("terminal") == sys.argv[1]: print(tab, n["id"], "hidden" if n.get("hidden") else "shown")
    for ch in n.get("children", []): walk(tab, ch)
for s in doc.get("spaces", []):
    for t in s["tabs"]: walk(t["id"], t["root"])' "$1"
  }
  # Whether the server's document has terminal $1 (an address, with or without the prefix) in a hidden pane.
  srv_hidden() { [ "$(srv_node_of "${1#box/}" | awk '{print $3}')" = hidden ]; }
  srv_live() { srv hc get "${1#box/}" --json 2>/dev/null | grep -q '"state":"live"'; }
  srv_doc_version() {
    printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"hello","params":{"generation":1}}' \
      '{"jsonrpc":"2.0","id":2,"method":"doc.get","params":{"name":"herdr-app"}}' | srv hc connect |
      python3 -c 'import json,sys; print([json.loads(l) for l in sys.stdin if l.strip()][-1]["result"]["version"])'
  }
  host_now() { d 'd["host"]["address"]'; }
  srv_reg() { python3 -c 'import json,sys; v=json.load(open(sys.argv[1])).get(sys.argv[2]); print("" if v is None else v)' "$SRV_STATE/chats/$1.json" "$2" 2>/dev/null; }
  srv hc server start >>"$LOG" 2>&1 || fail "the server's core didn't start"
  # The server's install, with the fake pi on the rich scenario (an answer with a Mermaid diagram). The prompt
  # "clean the build" gets the dialogs scenario's answer instead, which blocks on a dialog.
  python3 - "$SRV_STATE" "$REPO/bin/herdr-chat-host" "$NODE" "$FAKE/fake-pi.mjs" "$SCEN" "$BASE/fake-pi-server.log" "$BASE/remote-scenario.json" <<'PY'
import json, sys
state, host, node, pi, scen, log, scenario = sys.argv[1:]
rich = json.load(open(f"{scen}/rich.json"))
block = dict(json.load(open(f"{scen}/dialogs.json"))["prompts"][0], match="^clean the build")
json.dump(dict(rich, prompts=[block] + rich["prompts"]), open(scenario, "w"), indent=1)
json.dump({"host": host, "node": node}, open(f"{state}/config.json", "w"), indent=1)
json.dump({"pi": {"command": pi}, "env": {"FAKE_PI_SPEED": "2", "FAKE_PI_SCENARIO": scenario, "FAKE_PI_LOG": log}}, open(f"{state}/settings.json", "w"), indent=1)
PY
  hc machine add box >>"$LOG" 2>&1 || fail "hc machine add box (through fake-ssh.mjs)"
  expect '"$APP" do space.new --name server --folder "$PROJ" --machine box >"$BASE/server-space.json" 2>>"$LOG"' "the app opens a space on the server" 20
  SRV_SPACE=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["space"])' "$BASE/server-space.json")
  SRV_T=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["terminal"])' "$BASE/server-space.json")
  [ "${SRV_SPACE%%/*}" = box ] && ok "the space's id names the server ($SRV_SPACE)" || fail "the space $SRV_SPACE isn't the server's"

  step "remote: New pi chat in the server's space"
  before=$(dumped_chats)
  do_ pane.focus --terminal "$SRV_T"; sleep 0.4; keys shift
  do_ mod.open --name new-pi-chat
  expect '[ "$(dumped_chats)" != "$before" ]' "New pi chat opened a chat tab in the server's space" 15
  CHAT=$(comm -13 <(echo "$before") <(dumped_chats) | head -1)
  echo "chat $CHAT (on box)" >>"$LOG"
  expect '[ "$(d "(d[\"place\"] or {}).get(\"machine\")")" = box ]' "the chat found its pane in the server's layout document" 15
  [ "$(d 'd["place"]["space"]')" = "$SRV_SPACE" ] && ok "in the server's space" || fail "place $(d 'd["place"]')"
  expect connected "the chat connected to its host through the forward" 40
  HOST_T=$(d 'd["host"]["address"]')
  [ "${HOST_T%%/*}" = box ] && ok "the host runs on the server ($HOST_T)" || fail "the host's terminal is $HOST_T"
  [ "$(srv_reg "$CHAT" terminal)" = "${HOST_T#box/}" ] && ok "the host wrote its registry on the server, in its default state folder" ||
    fail "the server's registry: $(cat "$SRV_STATE/chats/$CHAT.json" 2>&1)"
  [ ! -e "$STATE/chats/$CHAT.json" ] && ok "no registry entry of the chat on this computer" || fail "a registry entry on this computer"
  expect '[ "$(d "d[\"hostHidden\"]")" = true ] && [ "$(srv_node_of "${HOST_T#box/}" | awk "{print \$3}")" = hidden ]' \
    "the host's pane is hidden in the chat's tab, in the server's layout document" 15
  expect '[ "$(phase)" = idle ]' "the fake pi on the server is idle" 15
  TAB=$(d 'd["place"]["tab"]'); HP=$(d 'd["hostNodePane"]')
  expect '[ "$(d "[d[\"hostAgent\"][k] for k in (\"pane\", \"tab\", \"status\")]")" = "[\"$HP\", \"$TAB\", \"idle\"]" ]' \
    "Herdr lists the host on the server as an agent, with its hidden pane in the chat's tab ($(d 'd["hostAgent"]'))" 10

  step "remote: the chat shows the streamed answer of the pi on the server"
  cmd focus; sleep 0.3
  send_text "write the parser"
  expect '[ "$(phase)" = working ] || [ "$(count_kind assistant)" -ge 1 ]' "pi works" 10
  expect '[ "$(phase)" = idle ]' "the run settles" 40
  # The debug dump has no text: the host on the server has it (herdr-chat-host inspect, with the server's state folder).
  "$REPO/bin/herdr-chat-host" inspect --chat "$CHAT" --state-dir "$SRV_STATE" >"$ART/remote-host.json" || fail "herdr-chat-host inspect on the server's state folder"
  python3 - "$ART/remote-host.json" "$STATE/debug/$CHAT.json" <<'PY' && ok "the chat shows the answer that pi streamed on the server (the host's items, in order)" || fail "the chat's items differ from the host's (run.log)"
import json, sys
h = json.load(open(sys.argv[1])); m = json.load(open(sys.argv[2]))
hi = [(i["id"], i["kind"]) for i in h["items"]]; mi = [(i["id"], i["kind"]) for i in m["items"]]
first = next((i for i in h["items"] if i["kind"] == "assistant"), {})
print("host:", hi, "chat:", mi, "answer:", first.get("text", "")[:40])
sys.exit(0 if hi == mi and first.get("text", "").startswith("Here's the plan") else 1)
PY
  MERMAID=$(python3 -c "import json,sys; print(json.dumps([b for i in json.load(open(sys.argv[1]))['items'] if i['kind'] == 'assistant' for b in (i.get('blocks') or []) if b['type'] == 'mermaid'][0]))" "$ART/remote-host.json" 2>/dev/null)
  [ -n "$MERMAID" ] && ok "the answer has a Mermaid diagram" || fail "no Mermaid block in the host's items"
  echo "mermaid block: ${MERMAID:0:400}" >>"$LOG"
  # The diagram's file is on the server: the chat shows the diagram's source. Drawing it as before threw a TypeError
  # (no `ascii`), which the debug dump shows as the last render's error.
  if needs_frames "the Mermaid diagram's source"; then
    no_mod_errors && ok "the chat draws the answer with the Mermaid diagram without an error" || fail "a render error (run.log)"
  fi
  shot remote-1-answer 0.6

  step "remote: the chat keeps running while the chats look for leftover hosts (every 30 s)"
  PID=$(srv_reg "$CHAT" pid)
  # Two sweeps 30 s apart end a host that each of them finds without its chat's pane: 70 s cover three sweeps.
  sleep 70
  connected && [ "$(d 'd["host"]["address"]')" = "$HOST_T" ] && [ "$(srv_reg "$CHAT" pid)" = "$PID" ] &&
    ok "after 70 s, the chat is still connected to the same host" || fail "the host changed or the chat isn't connected: $(d 'd["connection"]')"
  srv hc get "${HOST_T#box/}" --json | grep -q '"state":"live"' && ok "the host's terminal still runs on the server" || fail "the host's terminal ended"
  USERS=$(count_kind user)
  send_text "and again"
  expect '[ "$(phase)" = idle ] && [ "$(count_kind user)" -gt "$USERS" ]' "the chat still answers" 40

  step "remote: the host on the server blocks on a dialog: Herdr's agents list, the tab's dot and a toast say so"
  do_ pane.focus --terminal "$SRV_T" # the person looks at another tab
  srv hc send "${HOST_T#box/}" "clean the build" >>"$LOG" 2>&1
  expect '[ "$(d "d[\"dialog\"] is not None")" = true ]' "pi on the server blocks on a dialog (sent from outside)" 20
  expect '[ "$(d "d[\"hostAgent\"][\"status\"]")" = blocked ] && [ "$(d "d[\"tabStatus\"]")" = blocked ]' "Herdr's agents list and the chat's tab dot say blocked" 5
  expect 'overlay_open toast' "Herdr shows its own toast for it" 5
  shot remote-2-blocked-toast 0.3
  do_ tab.select --id "$TAB"; sleep 0.8
  cancel_dialogs
  if [ "$(d 'd["windowActive"]')" = true ]; then
    expect '[ "$(d "d[\"hostAgent\"][\"status\"]")" = idle ]' "looked at, the host's turn is seen: idle, not done" 8
  else
    skip "done → idle while looking at the chat (the private window is never active)"
  fi

  step "remote: a tab opened in the server's space right after the chat writes its host's hidden pane there: the app keeps it"
  # As the flow race does on this computer, over the forward to the server's core: each round a new host
  # (Restart), and 0.15 s after the server's core has the chat's write, a tab with a mod pane in the server's space.
  # This checks that the chat's timing of its write (beforeAppRead) also holds for a document on a server.
  MADE_TABS= LOST=()
  for round in 1 2 3 4; do
    H=$(host_now)
    srv hc kill "${H#box/}" >>"$LOG" 2>&1
    expect '[ "$(d "d[\"connection\"][\"status\"]")" = stopped ] && [ -z "$(srv_node_of "${H#box/}")" ]' "round $round: the host on the server stopped, its pane gone" 15
    sleep 1.5; V=$(srv_doc_version)
    cmd click:restart
    until_ '[ "$(srv_doc_version)" -gt "$V" ]' 30 || fail "round $round: no write of the new host's pane in the server's document"
    sleep 0.15
    T=$("$APP" do tab.new "{\"name\":\"race-$round\",\"space\":\"$SRV_SPACE\",\"mod\":\"pane\"}" 2>>"$LOG" | python3 -c 'import json,sys; print(json.load(sys.stdin)["tab"])') || fail "tab.new race-$round"
    MADE_TABS="$MADE_TABS $T"
    sleep 1.5
    app_ls | grep -q "\"$T\"" || LOST+=("$round")
    do_ tab.select --id "$TAB"
    expect 'connected && srv_hidden "$(host_now)"' "round $round: the new host's pane is hidden in the server's document" 30
  done
  [ ${#LOST[@]} -le 1 ] && ok "the tabs opened 0.15 s after the chat's write are still there (4 rounds, lost: ${LOST[*]:-none})" || fail "tabs lost in rounds ${LOST[*]}"
  note "the chat timed $(d 'd["hidePhased"]') write(s) to the app's read ($(d 'd["hideUnphased"]') without an echo), waited $(d 'd["hideWaits"]') time(s)"
  [ "$(d 'd["healed"]')" = 0 ] && [ "$(d 'd["fallback"]')" = null ] && ok "no host restarted for sitting in another tab, and no fallback" ||
    fail "healed $(d 'd["healed"]'), fallback $(d 'd["fallback"]')"
  for T in $MADE_TABS; do "$APP" do tab.close --id "$T" >>"$LOG" 2>&1 || true; done

  step "remote: quitting the app leaves the host on the server running, and the reopened chat reconnects to it"
  HOST_T=$(host_now); PID=$(srv_reg "$CHAT" pid)
  restart_app
  expect connected "the reopened chat reconnects through the forward" 40
  [ "$(host_now)" = "$HOST_T" ] && [ "$(srv_reg "$CHAT" pid)" = "$PID" ] && srv_live "$HOST_T" &&
    ok "the same host ($HOST_T, pid $PID) ran on through the quit" || fail "host $(host_now), pid $(srv_reg "$CHAT" pid), before $HOST_T $PID"
  expect 'srv_hidden "$HOST_T" && [ "$(d "d[\"hostHidden\"]")" = true ]' "its pane is still hidden in the server's document" 15

  step "remote: closing only the chat's pane ends its host on the server, and the tab stays with its other pane"
  CHAT1=$CHAT
  before=$(dumped_chats)
  do_ pane.focus --terminal "$SRV_T"; sleep 0.4; keys shift
  do_ mod.open --name new-pi-chat
  expect '[ "$(dumped_chats)" != "$before" ]' "New pi chat opened a second chat in the server's space" 15
  CHAT=$(comm -13 <(echo "$before") <(dumped_chats) | head -1)
  expect 'connected && [ "$(d "d[\"hostHidden\"]")" = true ]' "the second chat connected, its host hidden" 40
  TAB2=$(d 'd["place"]["tab"]'); ME=$(d 'd["place"]["pane"]'); H2=$(host_now)
  NEW=$("$APP" do pane.split --direction right --pane "$ME" | python3 -c 'import json,sys; print(json.load(sys.stdin)["pane"])') || fail "pane.split"
  expect '[ "$(d "d[\"hostHidden\"]")" = true ] && srv_hidden "$H2"' "a pane beside the chat, the host's still hidden" 10
  sleep 1.5
  do_ pane.close --pane "$ME"
  expect '! srv_live "$H2"' "the host on the server ended with its chat's pane" 15
  sleep 1
  app_ls | grep -q "\"$TAB2\"" && ok "the tab stays open, with the pane beside the chat" || fail "the tab $TAB2 closed"
  [ -z "$(srv_node_of "${H2#box/}")" ] && ok "the host's hidden pane went with its terminal" || fail "the host's pane is still in the server's document: $(srv_node_of "${H2#box/}")"
  do_ tab.close --id "$TAB2"
  CHAT=$CHAT1

  step "remote: closing the chat's tab ends its host on the server"
  do_ tab.close --id "$(d 'd["place"]["tab"]')"
  # The host's pane watch reads the server's layout document. The sweep would take a minute, and it runs only in an open chat.
  expect '! srv hc get "${HOST_T#box/}" --json | grep -q "\"state\":\"live\""' "the host on the server ended with its chat's tab" 15
  srv_cleanup
  trap cleanup EXIT
fi
