# The chat views of two releases in one app, sourced by run.sh.
#
# --- flow `views`: each chat shows the view of the release that its host runs ---------------------------------------
# Two hosts of this computer take the place of two servers with releases 9.9.7 and 9.9.8. The app has neither view, so the
# launcher downloads both with install.sh, from the folder that takes GitHub's place (lib.sh).
if want views; then
  step "views: a chat on a host of release 9.9.7, whose view this computer lacks"
  # release <version>: its host in $BASE/release-<version>/, and its archive on GitHub with only what a view needs.
  release_of() {
    local tree="$BASE/release-$1" at="$GITHUB/releases/download/v$1" name="pi-chat-$1"
    mkdir -p "$tree/herdr-app" "$at" "$BASE/view-archive"
    cp -R "$REPO/bin" "$REPO/host" "$REPO/extension" "$REPO/package.json" "$REPO/install.sh" "$tree/"
    cp -R "$REPO/herdr-app/mods" "$tree/herdr-app/"
    echo "$1" >"$tree/VERSION"
    printf '\n// e2e: version %s\n' "$1" | tee -a "$tree/host/build.ts" >>"$tree/herdr-app/mods/chat/main.js"
    ln -sfn "$tree" "$BASE/view-archive/$name"
    ( cd "$at" && tar -C "$BASE/view-archive" -czhf "$name.tar.gz" "$name" && shasum -a 256 "$name.tar.gz" >SHA256SUMS )
    ln -sfn "$REPO/node_modules" "$tree/node_modules"
  }
  install_of() { setcfg host="$BASE/release-$1/bin/herdr-chat-host" build="$(build_of "$BASE/release-$1/bin/herdr-chat-host")" version="$1" release="$1" installed; }
  view_file() { echo "$HERDR_APP_HOME/mods/pi-chat/.views/$1/main.js"; }
  # What the launcher of chat $1 says while no view shows.
  says() { python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["text"] or "")' "$STATE/debug/launcher-$1.json" 2>/dev/null; }
  release_of 9.9.7; release_of 9.9.8
  cp "$CFGF" "$BASE/config.before-views.json"

  install_of 9.9.7
  A=$(open_chat views rich); CHAT=$A
  ready
  [ "$(d 'd["release"]')" = 9.9.7 ] && tail -1 "$(view_file 9.9.7)" | grep -q 'version 9.9.7' && ok "the chat shows the view of 9.9.7, which the launcher downloaded" || fail "the view of A: $(d 'd["release"]')"
  send_text "show me rich content"
  expect '[ "$(phase)" = idle ] && [ "$(count_kind tool)" = 3 ]' "a conversation with a diagram" 30
  A_PID=$(reg "$A" pid); A_CONNECTS=$(d 'd["connection"]["connects"]'); A_PANE=$(d 'd["place"]["pane"]'); A_TAB=$(d 'd["place"]["tab"]')

  step "views: a download with a wrong checksum isn't loaded, and the chat says why"
  install_of 9.9.8
  SUMS="$GITHUB/releases/download/v9.9.8/SHA256SUMS"
  cp "$SUMS" "$BASE/sums"; echo "0000  pi-chat-9.9.8.tar.gz" >"$SUMS"
  # split_chat: opens a chat beside A, and prints its id.
  split_chat() {
    local chat="c-$(openssl rand -hex 4)"
    "$APP" do pane.split "{\"pane\":\"$A_PANE\",\"direction\":\"right\",\"mod\":\"pi-chat\",\"props\":{\"chat\":\"$chat\",\"cwd\":\"$PROJ\",\"hostEnv\":{}}}" >>"$LOG" 2>&1 || fail "pane.split with a chat"
    echo "$chat"
  }
  B=$(split_chat)
  expect '[[ "$(says "$B")" == *"doesn'"'"'t match its checksum"* ]]' "the chat says that the download doesn't match its checksum" 20
  note "it says: $(says "$B")"
  [ ! -e "$(view_file 9.9.8)" ] && [ ! -e "$STATE/debug/$B.json" ] && ok "no view of 9.9.8 is here, and none is loaded" || fail "a view of 9.9.8 is here"
  shot views-1-checksum 0.4
  do_ pane.close --pane "$(app_doc | python3 -c '
import json, sys
def walk(n):
    if ((n.get("content") or {}).get("props") or {}).get("chat") == sys.argv[1]: print(n["id"])
    for c in n.get("children", []): walk(c)
for s in json.load(sys.stdin)["spaces"]:
    for t in s["tabs"]: walk(t["root"])' "$B")"

  step "views: two chats side by side, each with the view of its own host's release"
  cp "$BASE/sums" "$SUMS"
  B=$(split_chat); CHAT=$B
  expect connected "the second chat connects" 30
  [ "$(d 'd["release"]')" = 9.9.8 ] && [ "$(dbg "$A" 'd["release"]')" = 9.9.7 ] && ok "the views are of 9.9.7 and 9.9.8" || fail "the views: $(dbg "$A" 'd["release"]') and $(d 'd["release"]')"
  [ "$(d 'd["place"]["tab"]')" = "$A_TAB" ] && ok "both are in one tab" || fail "the second chat's tab: $(d 'd["place"]')"
  expect '[ "$(phase)" = idle ]' "the second chat's agent is idle" 15
  CHAT=$A
  connected && [ "$(d 'd["connection"]["connects"]')" = "$A_CONNECTS" ] && [ "$(reg "$A" pid)" = "$A_PID" ] && ok "the first chat stayed connected through both downloads" || fail "the first chat: $(d 'd["connection"]')"
  shot views-2-side-by-side 0.6

  step "views: an enlarged diagram in the chat on the older release"
  do_ pane.focus --pane "$A_PANE"; sleep 0.4
  ITEM=$(d "[i['id'] for i in d['items'] if i['kind']=='assistant'][0]")
  K=$(host | python3 -c 'import json,sys; a=[i for i in json.load(sys.stdin)["items"] if i["kind"]=="assistant"][0]; print([k for k,b in enumerate(a["blocks"]) if b["type"]=="mermaid"][0])')
  cmd "click:enlarge:$ITEM:$K"
  expect 'overlay_open pi-chat' "a click enlarges the diagram (a dialog)" 5
  expect '[ "$(dbg viewer "d[\"release\"]")" = 9.9.7 ] && [ "$(dbg viewer "d[\"viewer\"][\"natural\"] is not None")" = true ]' "the dialog has the view of 9.9.7, and the diagram" 10
  shot views-3-enlarged 0.6
  keys esc
  until_ '! overlay_open pi-chat' 5 || note "Esc didn't close the dialog"
  do_ tab.close --id "$A_TAB"
  cp "$BASE/config.before-views.json" "$CFGF"
fi
