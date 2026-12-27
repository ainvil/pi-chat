# The chats that the agent proposes, sourced by run.sh: flow `proposals`. The scenario proposals.json of
# fake-pi proposes three chats, with the results that our tool propose_chat gives.
#
# What could go wrong: the new tab takes the person out of this chat; a tab in the background never starts
# its host, so that the first message never arrives; Herdr doesn't count the new chat among its agents until its
# tab is shown, or shows its host's pane there; the card doesn't lead to the new chat.

if want proposals; then
  step "proposals: each has a card of its own"
  FROM=$(open_chat proposals proposals); CHAT=$FROM
  ready
  send_text "look around"
  expect '[ "$(phase)" = idle ] && [ "$(count_kind assistant)" -ge 2 ]' "the run ended" 20
  # A field of the n-th proposal, from the first chat's host: the mod's dump doesn't hold a tool's details.
  proposal() {
    inspect_chat "$FROM" | python3 -c 'import json, sys
it = [i for i in json.load(sys.stdin)["items"] if i["kind"] == "tool" and i["detail"]["type"] == "proposal"][int(sys.argv[1])]
print(it["id"] if sys.argv[2] == "id" else it["detail"].get(sys.argv[2], ""))' "$1" "$2"
  }
  shot proposals-0-open 0.4
  step "proposals: Start opens a chat in the background, and its first message arrives"
  cmd "click:proposal:start:$(proposal 0 id)"
  expect '[ "$(proposal 0 state)" = started ]' "the card says Started" 60
  [ -z "$(proposal 0 problem)" ] && ok "nothing went wrong on the way" || fail "problem: $(proposal 0 problem)"
  NEW=$(proposal 0 chat)
  expect 'inspect_chat "$NEW" | grep -q "Fix the flaky login test in tests/login.ts."' "the new chat has the first message" 15
  shown() { [ "$(d 'd["focusedPane"]')" = "$(d 'd["place"]["pane"]')" ]; }
  shown && ok "this chat stays on screen" || fail "focused: $(d 'd["focusedPane"]'), this chat: $(d 'd["place"]')"
  NEW_HOST=$(hosts_of "$NEW" | awk 'NR == 1 { print $1 }')
  NEW_TAB=$(mod_panes | grep -F "$NEW" | awk '{ print $1 }')
  expect '[ -n "$(listed "$NEW_HOST")" ]' "Herdr lists the new chat's status before its tab is shown" 20
  hidden_in "$NEW_TAB" "$NEW_HOST" && ok "its host's pane is hidden there, and is its only one" || fail "host $(node_of "$NEW_HOST"), tab $NEW_TAB"
  expect '[ "$(label_of "$NEW_HOST" herdr.tab)" = "$NEW_TAB" ]' "its host is labeled for the new tab" 10
  shown && ok "this chat is still on screen" || fail "focused: $(d 'd["focusedPane"]'), this chat: $(d 'd["place"]')"
  step "proposals: Dismiss folds the card"
  cmd "click:proposal:dismiss:$(proposal 1 id)"
  expect '[ "$(proposal 1 state)" = dismissed ]' "the card is dismissed" 10
  shot proposals-1-started 0.4
  step "proposals: the started card leads to the new chat"
  cmd "click:proposal:go:$(proposal 0 id)"
  CHAT=$NEW
  expect '[ "$(d "(d.get(\"place\") or {}).get(\"pane\") is not None")" = true ] && shown' "the new chat is on screen" 15
  expect '[ "$(count_kind user)" = 1 ] && [ "$(phase)" = idle ]' "it shows the first message, once" 15
  expect '[ "$(d "d[\"hostHidden\"]")" = true ]' "its host's pane is hidden" 20
  [ "$(hosts_of "$NEW" | wc -l | tr -d ' ')" = 1 ] && ok "it has one host" || fail "hosts: $(hosts_of "$NEW")"
  shot proposals-2-new-chat 0.4
fi
