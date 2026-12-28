# A new release of pi-chat, offered and installed by a chat, sourced by run.sh.
#
# --- flow `release`: the chat's bar offers the release, and a click installs it on the server and in the app -------
# (server.sh starts the server, and lib.sh sets up the folder that takes GitHub's place.)
# The real install.sh and bin/install run here, through fake-ssh.mjs. The install writes new mods into the app, which
# reloads the chat's code while the installer runs.
if want release; then
  step "release: a chat on a server whose install is newer than the newest release"
  start_server "$SCEN/tools.json"
  # A pi for the installer, which asks for its version and calls `pi install`. The chats run the fake pi of settings.json.
  mkdir -p "$SRV/bin"
  printf '#!/bin/sh\n[ "$1" != --version ] || echo 1.10.0\n' >"$SRV/bin/pi"; chmod +x "$SRV/bin/pi"
  # Writes config.json as an install of version $1 now does.
  srv_install() {
    python3 - "$SRV_STATE/config.json" "$1" "$("$REPO/bin/herdr-chat-host" build)" "$NODE" "$SRV/bin/pi" <<'PY'
import json, sys, time
path, version, build, node, pi = sys.argv[1:]
c = json.load(open(path))
c.update(version=version, build=json.loads(build)["build"], installedAt=int(time.time() * 1000), pi=pi, installOptions=["--node", node, "--pi", pi])
json.dump(c, open(path, "w"), indent=1)
PY
  }
  release() { d "d[\"update\"][\"releases\"]$1"; }
  reload_chat() { printf '\n// e2e reload %s\n' "$RANDOM" >>"$HERDR_APP_HOME/mods/pi-chat/main.js"; }
  srv_install 10.0.0
  hc machine add box >>"$LOG" 2>&1 || fail "hc machine add box (through fake-ssh.mjs)"
  open_server_space && ok "the app opens a space on the server" || fail "the app opens a space on the server"
  SRV_T=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["terminal"])' "$BASE/server-space.json")
  open_box_chat() {
    before=$(dumped_chats)
    do_ pane.focus --terminal "$SRV_T"; sleep 0.4; keys shift
    do_ mod.open --name new-pi-chat
    expect '[ "$(dumped_chats)" != "$before" ]' "New pi chat opened a chat tab in the server's space" 15
    CHAT=$(comm -13 <(echo "$before") <(dumped_chats) | head -1)
    ready
  }
  show_tab() { do_ tab.select --id "$(d 'd["place"]["tab"]')"; sleep 0.5; }
  open_box_chat
  expect '[ "$(release "[\"release\"][\"version\"]")" = 9.9.9 ]' "the chat found the newest release, 9.9.9" 15
  [ "$(release '["offer"]')" = null ] && ok "an older release isn't offered" || fail "offered: $(release)"

  step "release: the installed one isn't offered, and a newer one is"
  srv_install 9.9.9; reload_chat
  expect '[ "$(d "d[\"update\"][\"build\"]")" != null ] && connected' "the chat reloaded" 15
  sleep 2
  [ "$(release '["offer"]')" = null ] && ok "the installed release isn't offered" || fail "offered: $(release)"
  srv_install 9.9.8; reload_chat
  expect '[ "$(release "[\"offer\"]")" = 9.9.9 ]' "the bar offers 9.9.9" 20
  ready
  send_text "quick: hello before the release"
  expect '[ "$(phase)" = idle ] && [ "$(count_kind assistant)" -ge 1 ]' "a conversation" 40
  shot release-1-bar 0.5

  step "release: an install that fails"
  PID=$(srv_reg "$CHAT" pid); SESSION=$(srv_reg "$CHAT" sessionFile); USERS=$(count_kind user)
  mkdir -p "$GITHUB/raw/v9.9.9" "$GITHUB/releases/download/v9.9.9"
  cp "$REPO/install.sh" "$GITHUB/raw/v9.9.9/install.sh"
  cmd click:update:install
  expect '[[ "$(release "[\"ended\"][\"error\"]")" == *"Can'"'"'t download pi-chat-9.9.9.tar.gz"* ]]' "the chat has the installer's message" 30
  connected && [ "$(srv_reg "$CHAT" pid)" = "$PID" ] && ok "the chat goes on with its host" || fail "the chat after a failed install: $(d 'd["connection"]')"
  shot release-2-failed 0.5

  step "release: another chat is open on the server"
  UPDATED=$CHAT
  open_box_chat
  OTHER=$CHAT
  send_text "quick: hello from the other chat"
  expect '[ "$(phase)" = idle ] && [ "$(count_kind assistant)" -ge 1 ]' "a conversation" 40
  OTHER_PID=$(srv_reg "$OTHER" pid); OTHER_SESSION=$(srv_reg "$OTHER" sessionFile); OTHER_USERS=$(count_kind user)
  CHAT=$UPDATED; show_tab

  step "release: a click installs 9.9.9, and the chat comes back on the new host"
  # The archive of the release (bin/pack), with one changed line in the host and in the chat's code.
  TREE=$(release_tree 9.9.9)
  ( cd "$GITHUB/releases/download/v9.9.9" && tar -C "$BASE/archive" -czf pi-chat-9.9.9.tar.gz pi-chat-9.9.9 && shasum -a 256 pi-chat-9.9.9.tar.gz >SHA256SUMS )
  cmd click:update:install
  expect '[ "$(release "[\"running\"] is not None")" = true ]' "the chat says that it installs" 5
  shot release-3-installing 0
  expect 'grep -q "^exit [0-9]* 0$" "$STATE/install.log"' "the installer went on to its end" 60
  tail -1 "$HERDR_APP_HOME/mods/pi-chat/.views/9.9.9/main.js" | grep -q 'version 9.9.9' && [ "$(cat "$HERDR_APP_HOME/mods/pi-chat/VERSION")" = 9.9.9 ] &&
    ok "the app has the new view" || fail "the app has no view of 9.9.9"
  expect '[ -n "$(srv_reg "$CHAT" pid)" ] && [ "$(srv_reg "$CHAT" pid)" != "$PID" ] && connected' "a new host, without another click" 40
  expect '[ "$(d "d[\"update\"][\"hostBuild\"]")" = "$(d "d[\"update\"][\"build\"]")" ] && [ "$(d "d[\"update\"][\"outdated\"]")" = false ]' "it runs the new build" 15
  ps -ww -o args= -p "$(srv_reg "$CHAT" pid)" | grep -q "installs/9.9.9-" && ok "from the server's new install" || fail "the new host: $(ps -o args= -p "$(srv_reg "$CHAT" pid)")"
  [ "$(srv_reg "$CHAT" sessionFile)" = "$SESSION" ] && ok "the same session" || fail "the session changed: $(srv_reg "$CHAT" sessionFile)"
  expect '[ "$(count_kind user)" = "$USERS" ] && [ "$(phase)" = idle ]' "the conversation is still there" 15
  [ "$(release '["offer"]')" = null ] && ok "nothing more to offer" || fail "offered: $(release)"
  shot release-4-updated 0.5
  [ "$(d 'd["release"]')" = 9.9.9 ] && ok "with the view of 9.9.9" || fail "the view: $(d 'd["release"]')"

  step "release: the other chat goes on with its old release until its restart"
  CHAT=$OTHER; show_tab
  expect 'connected && [ "$(d "d[\"update\"][\"outdated\"]")" = true ]' "it offers a restart" 15
  [ "$(srv_reg "$OTHER" pid)" = "$OTHER_PID" ] && [ "$(d 'd["release"]')" = checkout ] && ok "it has its old host and its old view" || fail "pid $OTHER_PID -> $(srv_reg "$OTHER" pid), view $(d 'd["release"]')"
  ready
  send_text "quick: still on the old release"
  expect '[ "$(phase)" = idle ] && [ "$(count_kind user)" = $((OTHER_USERS + 1)) ] && [ "$(count_kind assistant)" -ge 2 ]' "pi answers there" 40
  shot release-5-other 0.5
  cmd click:update:restart
  expect '[ -n "$(srv_reg "$OTHER" pid)" ] && [ "$(srv_reg "$OTHER" pid)" != "$OTHER_PID" ] && connected && [ "$(d "d[\"release\"]")" = 9.9.9 ]' "after the restart, it has the host and the view of 9.9.9" 40
  [ "$(srv_reg "$OTHER" sessionFile)" = "$OTHER_SESSION" ] && ok "the same session" || fail "the session changed: $(srv_reg "$OTHER" sessionFile)"
  expect '[ "$(count_kind user)" = $((OTHER_USERS + 1)) ]' "the conversation is still there" 15
  for c in "$UPDATED" "$OTHER"; do do_ tab.close --id "$(dbg "$c" 'd["place"]["tab"]')"; done
fi
