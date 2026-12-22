# The question that the agent ends its work with, sourced by run.sh: flow `closing-question`. The
# scenario closing-question.json of fake-pi calls the tool as our extension ask-closing-question.ts does.
#
# What could go wrong: the buttons show while the agent still writes; they cover the composer or the
# last message; a click doesn't send the answer, or takes the draft in the composer with it.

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
fi
