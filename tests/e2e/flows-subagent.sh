# A subagent's conversation, sourced by run.sh: flow `subagent`. The scenario lists a subagent as our extension
# pi-chat-subagents-processes.ts does, and the flow writes the subagent's session file itself.
#
# What could go wrong: the header or the way back doesn't draw; the timeline comes back at another place, since
# its rows are measured again; Esc stops the run or does nothing, since the conversation doesn't have the keyboard;
# a new message doesn't move the view.

if want subagent; then
  step "subagent: a click in the list opens its conversation in place of the chat's"
  SUB="$BASE/subagent.jsonl"
  # The function sub <role> <text> writes one more message in the subagent's session.
  sub() { python3 -c 'import json,sys; print(json.dumps({"type":"message","id":"e","parentId":None,"timestamp":"2026-01-15T12:00:00.000Z","message":{"role":sys.argv[1],"content":[{"type":"text","text":sys.argv[2]}],"timestamp":1,"stopReason":"stop"}}))' "$1" "$2" >>"$SUB"; }
  echo '{"type":"session","version":3,"id":"s","timestamp":"2026-01-15T12:00:00.000Z","cwd":"'"$PROJ"'"}' >"$SUB"
  sub user "Find the session lock, and say which file takes it."
  sub assistant "The lock is taken in \`host/lock.ts\`."
  python3 - "$SUB" >"$BASE/subagent.json" <<'EOF'
import json, sys
agents = [{"id": "a1", "name": "Explore · Find the session lock", "line": "Explore · Find the session lock", "running": True, "sessionFile": sys.argv[1]},
          {"id": "a2", "name": "Plan · Plan the fix", "line": "Plan · Plan the fix · waiting", "running": False}]
print(json.dumps({"default": [{"ui": {"method": "setStatus", "statusKey": "pi-chat-subagents", "statusText": json.dumps(agents)}},
                              {"assistant": {"text": "\n\n".join(f"Paragraph {i} of a long answer." for i in range(60))}}]}))
EOF
  CHAT=$(open_chat subagent "$BASE/subagent.json")
  ready
  send_text "start two subagents"
  expect '[ "$(phase)" = idle ] && [ "$(d "d[\"widgets\"]")" = "[\"subagents\"]" ]' "the chat lists the subagents" 20
  cmd click:widget:subagents
  shot subagent-0-list 0.6
  if needs_frames "the place in the chat"; then
    cmd scroll:by:900
    expect '[ "$(d "d[\"sticky\"]")" = false ]' "the chat is scrolled up" 5
    sleep 0.6
    draw
    BEFORE=$(d 'd["rowsAt"]')
    sub_d() { d "(d['subagent'] or {}).get('$1')"; }
    cmd click:subagent:a1
    expect '[ "$(sub_d name)" = "Explore · Find the session lock" ] && [ "$(d "len(d[\"subagent\"][\"items\"])")" = 2 ]' "its conversation shows" 10
    shot subagent-1-open 0.6
    sub assistant "It holds the process id, and \`releaseLock\` removes it."
    expect '[ "$(d "len(d[\"subagent\"][\"items\"])")" = 3 ]' "a message arrives as the subagent writes it" 10
    keys text:hi
    sleep 0.4
    [ "$(d 'd["composer"]["text"]')" = "" ] && ok "what is typed goes nowhere" || fail "the composer has $(d 'd["composer"]["text"]')"
    shot subagent-2-next 0.6
    keys esc
    expect '[ "$(d "d[\"subagent\"] is None")" = true ]' "Esc goes back to the chat" 5
    draw
    sleep 0.4
    expect '[ "$(d "d[\"rowsAt\"]")" = "$BEFORE" ]' "at the place where it was" 5
    [ "$(d 'd["sticky"]')" = false ] && ok "still scrolled up" || fail "the chat went to its end"
    shot subagent-3-back 0.4
    keys text:hi
    expect '[ "$(d "d[\"composer\"][\"text\"]")" = hi ]' "the composer has the keyboard again" 5
  fi
fi
