# The question that the agent ends its work with, sourced by run.sh: flow `closing-question`. The
# scenario closing-question.json of fake-pi calls the tool as our extension ask-closing-question.ts does.
#
# What could go wrong: the buttons show while the agent still writes; they cover the composer or the
# last message; a click doesn't send the answer, or takes the draft in the composer with it; the
# answer that closes the chat closes a terminal beside it too, or leaves the tab or the host.

if want closing-question; then
  step "closing question: its buttons show above the composer once the run has ended"
  CHAT=$(open_chat closing-question closing-question)
  ready
  send_text "look at the parser"
  expect '[ "$(count_kind tool)" = 1 ] && [ "$(phase)" = working ]' "the agent has asked and works on" 10
  [ "$(d 'd["closingQuestion"]')" = null ] && ok "no buttons while it works" || fail "buttons: $(d 'd["closingQuestion"]')"
  expect '[ "$(phase)" = idle ] && [ "$(d "d[\"closingQuestion\"][\"answers\"][0]")" = "File it" ]' "the buttons show after the run" 15
  shot closing-question-1-shown 0.4
  step "closing question: a click sends the answer, and the draft stays"
  type_text "draft"
  cmd click:answer:0
  expect '[ "$(d "[i[\"text\"] for i in d[\"items\"] if i[\"kind\"]==\"user\"][-1]")" = "File it" ]' "the answer is the user's message" 10
  expect '[ "$(phase)" = idle ] && [ "$(d "d[\"closingQuestion\"]")" = null ]' "the buttons are gone" 15
  [ "$(d 'd["composer"]["text"]')" = draft ] && ok "the composer keeps the draft" || fail "composer: $(d 'd["composer"]["text"]')"
  shot closing-question-2-answered 0.4
  step "closing question: the answer that closes the chat leaves a terminal beside it"
  cmd clear
  need '[ "$(d "d[\"composer\"][\"text\"]")" = "" ]' "the composer is empty"
  send_text "finish"
  expect '[ "$(phase)" = idle ] && [ "$(d "d[\"closingQuestion\"][\"closesChat\"]")" = "Close the chat" ]' "the button to close the chat shows" 15
  shot closing-question-3-close 0.4
  TAB=$(d 'd["place"]["tab"]'); ME=$(d 'd["place"]["pane"]')
  do_ pane.split --direction right --pane "$ME"
  expect '[ "$(d "len(d[\"tabPanes\"])")" = 3 ]' "a terminal is beside the chat" 10
  BESIDE=$(d '[p["pane"] for p in d["tabPanes"] if p["terminal"] and p["terminal"] != d["host"]["address"]][0]')
  cmd click:answer:0
  expect '! mod_panes | grep -q "$ME" && ! hosts_of "$CHAT" | grep -q live' "the chat's pane is gone and its host ended" 20
  tab_panes "$TAB" | grep -q "$BESIDE" && ok "the terminal beside it stays" || fail "panes of the tab: $(tab_panes "$TAB")"
  do_ tab.close --id "$TAB" --confirmed true
  step "closing question: the answer that closes the chat closes the tab of a chat that is alone"
  CHAT=$(open_chat closing-question-alone closing-question)
  ready
  send_text "finish"
  expect '[ "$(phase)" = idle ] && [ "$(d "d[\"closingQuestion\"][\"closesChat\"]")" = "Close the chat" ]' "the button to close the chat shows" 15
  TAB=$(d 'd["place"]["tab"]')
  cmd click:answer:0
  expect '[ -z "$(tab_panes "$TAB")" ] && ! hosts_of "$CHAT" | grep -q live' "the tab is gone and the host ended" 20
fi
