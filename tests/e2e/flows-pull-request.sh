# The state of a chat's pull request as the chat's icon in Herdr, sourced by run.sh: flow `pull-request`.
# A stand-in for gh answers with the state in a file.
#
# What could go wrong: Herdr doesn't know the name that the host reports, so the chat loses its icon or
# its name "Pi"; or a chat that the person has seen gets its "done" dot back when only the pull request changes.

if want pull-request; then
  step "pull-request: the chat's icon follows its pull request"
  PR_REPO="$BASE/pr-project"
  git init -q -b main "$PR_REPO"
  git -C "$PR_REPO" -c user.email=e@x -c user.name=e commit -q --allow-empty -m init
  git -C "$PR_REPO" checkout -q -b work
  echo '"state":"OPEN","isDraft":true,"isInMergeQueue":false' >"$BASE/pr-state"
  cat >"$BASE/gh" <<EOS
#!/bin/sh
pr="{\"id\":\"PR_1\",\$(cat "$BASE/pr-state"),\"isCrossRepository\":false,\"headRepositoryOwner\":{\"login\":\"me\"}}"
echo "{\"data\":{\"viewer\":{\"login\":\"me\"},\"repository\":{\"defaultBranchRef\":{\"name\":\"main\"},\"pullRequests\":{\"nodes\":[\$pr]}},\"node\":\$pr}}"
EOS
  chmod +x "$BASE/gh"
  CHAT="c-$(openssl rand -hex 4)"
  "$APP" do tab.new "{\"name\":\"pr\",\"space\":\"$SPACE\",\"mod\":\"pi-chat\",\"props\":{\"chat\":\"$CHAT\",\"cwd\":\"$PR_REPO\",\"hostEnv\":{\"HERDR_CHAT_GH\":\"$BASE/gh\",\"HERDR_CHAT_PR_POLL_MS\":\"300\"}}}" >>"$LOG" 2>&1 || fail "tab.new pr"
  ready
  HOST_T=$(d 'd["host"]["address"]')
  # The chat's terminal as the app lists it: its name for the icon, and its status.
  listed() {
    "$APP" ls | python3 -c '
import json, sys
def walk(n):
    if isinstance(n, dict):
        if n.get("terminal") == sys.argv[1] and "app" in n: print(n["app"], n["status"])
        for v in n.values(): walk(v)
    elif isinstance(n, list):
        for v in n: walk(v)
walk(json.load(sys.stdin))' "$HOST_T" | sort -u
  }
  expect '[ "$(listed)" = "pi-pr-draft idle" ]' "a draft"
  shot pull-request-1-draft
  send_text "look around the repo"
  expect '[ "$(phase)" = idle ] && [ "$(count_kind tool)" -ge 1 ]' "a run ends" 30
  until_ '[ "$(listed)" = "pi-pr-draft done" ]' 5 || note "the chat is $(listed) after the run"
  # Seen, as when the person looks at the chat (main.js markSeen; this window may not be active).
  hc label "$HOST_T" "herdr.seen=$(hc ls --json | python3 -c 'import json,sys; print([t["turn"] for t in json.load(sys.stdin)["terminals"] if t["address"]==sys.argv[1]][0])' "$HOST_T")" >>"$LOG" 2>&1
  expect '[ "$(listed)" = "pi-pr-draft idle" ]' "the person has seen the chat"
  for pr in open:OPEN:false queued:OPEN:true closed:CLOSED:false merged:MERGED:false; do
    IFS=: read -r name state queue <<<"$pr"
    echo "\"state\":\"$state\",\"isDraft\":false,\"isInMergeQueue\":$queue" >"$BASE/pr-state"
    expect "[ \"\$(listed)\" = \"pi-pr-$name idle\" ]" "$name, and the chat stays seen"
    shot "pull-request-2-$name"
  done
  [ ! -s "$HERDR_APP_HOME/programs.error" ] && ok "Herdr takes programs.json" || fail "programs.error: $(cat "$HERDR_APP_HOME/programs.error")"
fi
