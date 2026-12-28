# A chat in a server's space, sourced by run.sh.
#
# --- flow `remote`: "New pi chat" in a server's space runs the chat's host on the server --------------------------
# (server.sh starts the server.)
if want remote; then
  step "remote: a second core as the server, and a space on it"
  # The fake pi has the rich scenario (an answer with a Mermaid diagram). The prompt
  # "clean the build" gets the dialogs scenario's answer instead, which blocks on a dialog. The prompt "answer the
  # dialogs" gets the same dialogs without their time limits, and "keep working" a run that goes on for a few seconds.
  python3 - "$SCEN" "$BASE/remote-scenario.json" <<'PY'
import json, sys
scen, scenario = sys.argv[1:]
rich = json.load(open(f"{scen}/rich.json"))
block = dict(json.load(open(f"{scen}/dialogs.json"))["prompts"][0], match="^clean the build")
untimed = json.loads(json.dumps(dict(block, match="^answer the dialogs")))
for step in untimed["steps"]:
    step.get("dialog", {}).pop("timeout", None)
working = {"match": "^keep working", "once": False, "steps": [
    {"assistant": {"text": "Started on the migration."}},
    {"wait": 8000},
    {"assistant": {"text": "Finished the migration while you were away."}}]}
json.dump(dict(rich, prompts=[block, untimed, working] + rich["prompts"]), open(scenario, "w"), indent=1)
PY
  start_server "$BASE/remote-scenario.json" empty
  # The installer looks for Node and pi in a login shell. This server's Node is too old at first.
  mkdir -p "$SRV/bin"
  printf '#!/bin/sh\n[ "$1" != --version ] || echo 1.10.0\n' >"$SRV/bin/pi"
  printf '#!/bin/sh\necho v22.1.0\n' >"$SRV/bin/node"
  chmod +x "$SRV/bin/pi" "$SRV/bin/node"
  for profile in .profile .zprofile; do echo "export PATH='$SRV/bin':\"\$PATH\"" >"$SRV_HOME/$profile"; done
  # The install on this computer, without a server. (No chat offers the "newest release" 9.9.9, which is older.)
  "$(release_tree 10.0.0)/bin/install" >>"$LOG" 2>&1 && ok "the installer needs no server" || fail "bin/install without a server (run.log)"
  host_now() { d 'd["host"]["address"]'; }
  # The chat can connect before the app lists the server's terminals. Until then, host_now is empty.
  host_listed() { need '[ -n "$(host_now)" ]' "the app never listed the chat's host on the server" 15; }
  hc machine add box >>"$LOG" 2>&1 || fail "hc machine add box (through fake-ssh.mjs)"
  open_server_space && ok "the app opens a space on the server" || fail "the app opens a space on the server"
  SRV_SPACE=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["space"])' "$BASE/server-space.json")
  SRV_T=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["terminal"])' "$BASE/server-space.json")
  [ "${SRV_SPACE%%/*}" = box ] && ok "the space's id names the server ($SRV_SPACE)" || fail "the space $SRV_SPACE isn't the server's"

  step "remote: a chat on a server whose Node is too old says so, and changes nothing there"
  new_server_chat() { do_ pane.focus --terminal "$SRV_T"; sleep 0.4; keys shift; do_ mod.open --name new-pi-chat; }
  srv_files() { find "$SRV_HOME" | sort; }
  FILES=$(srv_files); before=$(launched_chats)
  new_server_chat
  expect '[ "$(launched_chats)" != "$before" ]' "New pi chat opened a chat" 15
  OLD=$(comm -13 <(echo "$before") <(launched_chats) | head -1)
  expect '[[ "$(says "$OLD")" == *"Node on box ($SRV/bin/node) is version 22.1.0. pi-chat needs 24 or later."* ]]' "the chat shows the installer's message" 30
  note "it says: $(says "$OLD")"
  [ "$(srv_files)" = "$FILES" ] && ok "the server has no new files" || fail "new files on the server: $(diff <(echo "$FILES") <(srv_files))"
  shot remote-0-old-node 0.4
  do_ tab.close --id "box/$(srv_doc | python3 -c '
import json, sys
def holds(n): return ((n.get("content") or {}).get("props") or {}).get("chat") == sys.argv[1] or any(holds(c) for c in n.get("children", []))
print(*[t["id"] for s in json.load(sys.stdin)["spaces"] for t in s["tabs"] if holds(t["root"])])' "$OLD")"

  step "remote: two chats that open at once on a server without a host install it once"
  ln -sf "$NODE" "$SRV/bin/node"
  before=$(dumped_chats)
  new_server_chat; new_server_chat
  expect '[ "$(comm -13 <(echo "$before") <(dumped_chats) | grep -c .)" = 2 ]' "both chats show their view" 60
  [ "$(ls "$SRV_HOME/.local/share/pi-chat/installs" | wc -l | tr -d ' ')" = 1 ] && ok "one install on the server ($(ls "$SRV_HOME/.local/share/pi-chat/installs"))" ||
    fail "the installs on the server: $(ls -A "$SRV_HOME/.local/share/pi-chat/installs")"
  read -r OTHER CHAT <<<"$(comm -13 <(echo "$before") <(dumped_chats) | tr '\n' ' ')"
  [ "$(d 'd["release"]')" = 10.0.0 ] && ok "the chat has the view of the installed release" || fail "the view: $(d 'd["release"]')"
  # The rest of the flow goes on with one chat.
  expect '[ "$(dbg "$OTHER" "d[\"connection\"][\"status\"]")" = connected ]' "the other chat connected too" 40
  do_ tab.close --id "$(dbg "$OTHER" 'd["place"]["tab"]')"
  do_ tab.select --id "$(d 'd["place"]["tab"]')"
  echo "chat $CHAT (on box)" >>"$LOG"
  expect '[ "$(d "(d[\"place\"] or {}).get(\"machine\")")" = box ]' "the chat found its pane in the server's layout document" 15
  [ "$(d 'd["place"]["space"]')" = "$SRV_SPACE" ] && ok "in the server's space" || fail "place $(d 'd["place"]')"
  expect connected "the chat connected to its host through the forward" 40
  host_listed; HOST_T=$(host_now)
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
  # The diagram's file is on the server: the chat draws a copy of it. The size in svgSizes comes from the copy.
  SVG=$(python3 -c 'import json,sys; print(json.loads(sys.argv[1]).get("svg", ""))' "$MERMAID")
  copy_of_svg() { ls "$STATE/copies/box/$CHAT"/*/"$(basename "$SVG")" 2>/dev/null; }
  if needs_frames "the Mermaid diagram from the server"; then
    expect '[ "$(d "(d[\"svgSizes\"].get(\"$SVG\") or {}).get(\"w\", 0) > 0")" = true ]' "the chat draws the Mermaid diagram from its copy" 20
    cmp -s "$(copy_of_svg)" "$SVG" && ok "the copy has the bytes of the server's file ($(copy_of_svg))" || fail "the copy of $SVG: $(d 'd["copies"]')"
    no_mod_errors && ok "the chat draws the answer with the Mermaid diagram without an error" || fail "a render error (run.log)"
  fi
  shot remote-1-answer 0.6

  step "remote: a click on a tool card's path opens the file in the server's editor, over the chat"
  # Only the server's login shell names this editor. It writes down how it was started, and stays open.
  mkdir -p "$SRV/bin"
  printf '#!/bin/sh\necho "$HOME $PWD $*" >>"%s"\nexec sleep 600\n' "$SRV/editor.log" >"$SRV/bin/nvim"
  chmod +x "$SRV/bin/nvim"
  for profile in .profile .zprofile; do echo "export VISUAL='$SRV/bin/nvim'" >"$SRV_HOME/$profile"; done
  cmd "click:open:$(d "[i['id'] for i in d['items'] if i['kind']=='tool' and i['name']=='read'][0]")"
  expect '[ "$(d "(d[\"editorTerm\"] or {}).get(\"address\", \"\").split(\"/\")[0]")" = box ]' "the editor's terminal is on the server" 15
  ED=$(d 'd["editorTerm"]["address"]')
  expect 'grep -q "^$SRV_HOME $PROJ +[0-9]* $PROJ/src/parse.ts$" "$SRV/editor.log"' "the server's own editor runs in the chat's folder, with the line and the file" 10
  # (macOS's bash 3.2 splits the words of this command at a comma inside braces, so awk's program has none.)
  expect '[ "$(srv_node_of "${ED#box/}" | awk "{print \$1 \" \" \$3}")" = "${TAB#box/} shown" ]' "in a pane of the chat's tab, in the server's layout document" 15
  EDPANE="box/$(srv_node_of "${ED#box/}" | awk '{print $2}')"
  expect '[ "$(d "d[\"zoomedPane\"]")" = "$EDPANE" ]' "zoomed: the editor fills the tab" 10
  shot remote-1b-editor 0.5
  srv hc kill "${ED#box/}" >>"$LOG" 2>&1
  expect '[ "$(d "d[\"editorTerm\"]")" = null ] && [ "$(d "d[\"zoomed\"]")" = false ] && srv_hidden "$HOST_T"' "the editor closed: the chat alone, the host still hidden" 15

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

  step "remote: a dropped file is copied to the server"
  # A paste needs the Mac's clipboard, which is the person's own: tests/view/uploads.test.ts checks it with stand-ins.
  UP="$BASE/uploads"; mkdir -p "$UP"
  python3 - "$UP" <<'PY'
import struct, sys, zlib
chunk = lambda t, d: struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d))
open(f"{sys.argv[1]}/shot.png", "wb").write(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 40, 30, 8, 2, 0, 0, 0)) +
    chunk(b"IDAT", zlib.compress((b"\0" + b"\xff\0\xff" * 40) * 30)) + chunk(b"IEND", b""))
open(f"{sys.argv[1]}/notes.txt", "w").write("the notes")
open(f"{sys.argv[1]}/large.bin", "wb").write(bytes(9 * 1024 * 1024))
PY
  cmd "drop:$UP/shot.png,$UP/notes.txt"
  expect '[ "$(d "len(d[\"composer\"][\"chips\"])")" = 1 ] && [ "$(d "d[\"composer\"][\"pending\"]")" = 0 ]' "the image has its chip" 15
  IMG=$(d 'd["composer"]["chips"][0]')
  [[ "$IMG" == "$SRV_STATE/attachments/$CHAT/"* ]] && cmp -s "$IMG" "$UP/shot.png" && ok "the host on the server has its own copy ($IMG)" || fail "the chip's file is $IMG"
  expect '[[ "$(d "d[\"composer\"][\"text\"]")" == @*notes.txt* ]]' "the text names the other file" 15
  NOTES=$(d 'd["composer"]["text"].strip()[1:]')
  [[ "$NOTES" == "$SRV/state/"* ]] && cmp -s "$NOTES" "$UP/notes.txt" && ok "by its path on the server ($NOTES)" || fail "the text names $NOTES"
  if needs_frames "the chip's thumbnail"; then
    expect '[ "$(d "d[\"composer\"][\"chipsDrawn\"][0]")" = thumbnail ]' "the chip shows the image's thumbnail" 15
  fi
  shot remote-upload 0.3
  cmd click:chip-x:0
  cmd clear
  cmd "drop:$UP/large.bin"
  expect '[[ "$(d "d[\"flash\"]")" == *"larger than 8 MB"* ]] && [ "$(d "d[\"composer\"][\"text\"]")" = "" ]' "a file of 9 MB isn't copied, and the chat names the limit" 10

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

  step "remote: the chat answers the dialogs of pi on the server"
  # The answers go from the chat to the host through the forward, as extension_ui_response.
  send_text "answer the dialogs"
  expect '[ "$(d "d[\"dialog\"][\"method\"]")" = select ]' "a select dialog of pi on the server is open" 15
  # Enter answers a select with its selected option, the first, and a confirm with Yes. Only an input has a Submit button.
  cmd key:enter
  expect '[ "$(d "d[\"dialog\"][\"method\"]")" = confirm ]' "Allow → the confirm comes next" 8
  cmd key:enter
  expect '[ "$(d "d[\"dialog\"][\"method\"]")" = input ]' "Yes → the input comes next" 8
  cmd click:dialog:value:nightly
  cmd click:dialog:submit
  expect '[ "$(d "d[\"dialog\"]")" = null ] && [ "$(phase)" = idle ]' "the dialogs closed and the run settled" 15
  "$REPO/bin/herdr-chat-host" inspect --chat "$CHAT" --state-dir "$SRV_STATE" >"$ART/remote-dialogs-host.json" || fail "herdr-chat-host inspect on the server's state folder"
  python3 - "$ART/remote-dialogs-host.json" <<'PY' && ok "pi on the server got each answer: Allow, Yes and the name nightly" || fail "an answer didn't reach pi on the server (run.log)"
import json, sys
items = json.load(open(sys.argv[1]))["items"]
said = [i.get("text", "") for i in items]
print("last items:", [(i["kind"], i.get("text", "")[:50]) for i in items[-6:]])
sys.exit(0 if any("Cache cleared" in t for t in said) and "nightly" in [i for i in items if i["kind"] == "assistant"][-1].get("text", "") else 1)
PY

  step "remote: the server goes away while pi works: the chat says so, and shows what pi did meanwhile once it's back"
  # The stand-in for ssh refuses every connection while the file exists, and ends the ones that run: herdr-core's line
  # to the server and the chat's forward (fake-ssh.mjs). The host and pi keep running on the server.
  HOST_T=$(host_now); PID=$(srv_reg "$CHAT" pid); RUNS=$(srv hc ls --json | grep -o "pi-chat.chat\":\"$CHAT\"" | wc -l)
  send_text "keep working"
  expect '[ "$(phase)" = working ]' "pi on the server works" 10
  touch "$FAKE_SSH_SERVER.down"
  expect '[ "$(d "d[\"connection\"][\"status\"]")" = unreachable ]' "the chat says that it can't reach the server" 30
  d 'd["connection"]["error"]' | grep -Eq "^Herdr (can't reach|is connecting to) box" && ok "it names the server and why: $(d 'd["connection"]["error"]')" || fail "the chat's error: $(d 'd["connection"]')"
  shot remote-3-unreachable 0.3
  until_ '"$REPO/bin/herdr-chat-host" inspect --chat "$CHAT" --state-dir "$SRV_STATE" | grep -q "while you were away"' 30 &&
    ok "pi on the server finished its run meanwhile" || fail "pi on the server didn't finish its run"
  [ "$(d "d[\"connection\"][\"status\"]")" = unreachable ] && ok "the chat still waits for the server: no Restart, no host started" || fail "the chat's connection: $(d 'd["connection"]')"
  rm -f "$FAKE_SSH_SERVER.down"
  expect connected "the chat connects again once the server is back" 90
  host_listed
  [ "$(host_now)" = "$HOST_T" ] && [ "$(srv_reg "$CHAT" pid)" = "$PID" ] && srv_live "$HOST_T" &&
    ok "the same host ($HOST_T, pid $PID) ran on" || fail "host $(host_now), pid $(srv_reg "$CHAT" pid), before $HOST_T $PID"
  [ "$(d 'd["fallback"]')" = null ] && srv_hidden "$HOST_T" && ok "the host's pane is still hidden, without the fallback for a Herdr that can't hide panes" ||
    fail "the chat's fallback: $(d 'd["fallback"]'), the host's pane: $(srv_node_of "${HOST_T#box/}")"
  [ "$(srv hc ls --json | grep -o "pi-chat.chat\":\"$CHAT\"" | wc -l)" = "$RUNS" ] && ok "the server runs no second host for this chat" ||
    fail "the server's terminals of chat $CHAT: $(srv hc ls --json)"
  "$REPO/bin/herdr-chat-host" inspect --chat "$CHAT" --state-dir "$SRV_STATE" >"$ART/remote-away-host.json"
  python3 - "$ART/remote-away-host.json" "$STATE/debug/$CHAT.json" <<'PY' && ok "the chat shows what pi did while the server was away (the host's items, in order)" || fail "the chat's items differ from the host's (run.log)"
import json, sys, time
for _ in range(30):
    h = json.load(open(sys.argv[1])); m = json.load(open(sys.argv[2]))
    hi = [(i["id"], i["kind"]) for i in h["items"]]; mi = [(i["id"], i["kind"]) for i in m["items"]]
    if hi == mi and any("while you were away" in i.get("text", "") for i in h["items"]): sys.exit(0)
    time.sleep(0.3)
print("host:", hi[-4:], "chat:", mi[-4:])
sys.exit(1)
PY
  expect '[ "$(phase)" = idle ]' "the chat shows the run as done" 10
  shot remote-4-back 0.3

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
  host_listed
  [ "$(host_now)" = "$HOST_T" ] && [ "$(srv_reg "$CHAT" pid)" = "$PID" ] && srv_live "$HOST_T" &&
    ok "the same host ($HOST_T, pid $PID) ran on through the quit" || fail "host $(host_now), pid $(srv_reg "$CHAT" pid), before $HOST_T $PID"
  expect 'srv_hidden "$HOST_T" && [ "$(d "d[\"hostHidden\"]")" = true ]' "its pane is still hidden in the server's document" 15
  if needs_frames "the copies after the restart"; then
    # A chat copies a file only once it draws it. In a small window, such as on GitHub's Macs, the answer with the diagram is above the turns that show.
    until_ '[ "$(d "len(d[\"copies\"]) > 0")" = true ] || { cmd scroll:up; sleep 0.5; false; }' 20 || note "no file to copy came into view"
    expect '[ "$(d "len(d[\"copies\"]) > 0 and all(c[\"state\"] == \"here\" for c in d[\"copies\"])")" = true ]' "the reopened chat has the copies of the files it draws" 20
    cmd click:latest
  fi

  step "remote: /tui runs pi's TUI on the server, and the chat offers it again after a restart of the app"
  SESSION=$(d 'd["sessionFile"]')
  : >"$FAKE_TUI_LOG"
  cmd focus; sleep 0.3
  send_text "/tui"
  expect 'grep -q -- "--session $SESSION" "$FAKE_TUI_LOG"' "the TUI runs with --session <the chat's file>" 15
  handoff_tui
  [ "${TUI%%/*}" = box ] && srv_live "$TUI" && ok "its terminal runs on the server ($TUI)" || fail "the TUI's terminal is $TUI"
  expect '[ "$(d "(d[\"hostHandoff\"] or {}).get(\"terminal\")")" = "${TUI#box/}" ]' "the host knows it by its address on the server" 10
  expect 'overlay_open layout' "it shows in a dialog over the chat" 10
  restart_app
  expect connected "the reopened chat reconnects" 40
  sleep 3 # past the reopened chat's own look at the hand-off (main.js tick)
  [ "$(phase)" = handoff ] && srv_live "$TUI" && ok "the TUI still has the session" || fail "phase $(phase), the TUI $TUI"
  cmd click:handoff:show
  expect '[ "$(d "(d[\"handoff\"] or {}).get(\"terminal\")")" = "$TUI" ] && overlay_open layout' "Show it opens the TUI again" 10
  shot remote-5-tui 0.6
  srv hc send "${TUI#box/}" q >>"$LOG" 2>&1 || srv hc send --force "${TUI#box/}" q >>"$LOG" 2>&1
  expect '[ "$(d "d[\"handoff\"]")" = null ] && [ "$(phase)" = idle ] && ! overlay_open layout' "quitting the TUI brings the chat back" 20

  step "remote: /login runs pi --no-session on the server"
  : >"$FAKE_TUI_LOG"
  cmd focus; sleep 0.3
  send_text "/login"
  expect 'grep -q -- "--no-session" "$FAKE_TUI_LOG"' "pi --no-session in a terminal" 15
  handoff_tui
  [ "${TUI%%/*}" = box ] && srv_live "$TUI" && ok "its terminal runs on the server ($TUI)" || fail "the terminal of /login is $TUI"
  do_ pi-chat.termbar:done
  expect '! srv_live "$TUI"' "Done ends the terminal" 10
  expect '[ "$(d "d[\"handoff\"]")" = null ] && [ "$(phase)" = idle ] && ! overlay_open layout' "back, Pi restarted, the dialog gone" 20

  step "remote: the server's herdr-core restarts while pi works: the chat goes on without a click, and says that the run was interrupted"
  # (After the checks of the diagram: these messages push it out of view.)
  HOST_T=$(host_now); PID=$(srv_reg "$CHAT" pid)
  send_text "keep working"
  expect '[ "$(phase)" = working ]' "pi on the server works" 10
  srv hc server stop >>"$LOG" 2>&1
  srv hc server start >>"$LOG" 2>&1
  expect '[ -n "$(srv_reg "$CHAT" pid)" ] && [ "$(srv_reg "$CHAT" pid)" != "$PID" ]' "herdr-core started the host again" 30
  expect 'connected && [ "$(phase)" = idle ]' "the chat connects to it by itself, and pi is idle" 90
  host_listed
  [ "$(host_now)" = "$HOST_T" ] && srv_live "$HOST_T" && ok "in the same terminal ($HOST_T)" || fail "host $(host_now), before $HOST_T"
  expect '[ "$(d "any(\"run was interrupted\" in i.get(\"text\", \"\") for i in d[\"items\"])")" = true ]' "the chat says that the run was interrupted" 10
  shot remote-6-restarted 0.3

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
  hc machine rm box >>"$LOG" 2>&1 || fail "hc machine rm box" # the flow two-macs adds a server of that name too
  srv_cleanup
  trap cleanup EXIT
fi
