# A suggestion for the next prompt, sourced by run.sh: flow `suggestion`. The scenario suggestion.json
# of fake-pi answers, then sends a suggestion as our extension pi-chat-suggestions.ts does.
#
# What could go wrong: the suggestion shows as a status in the footer; it doesn't stand where the
# placeholder stands; Tab doesn't reach the composer, or the field takes it as a tab character; the
# suggestion stays while the person types.

if want suggestion; then
  step "suggestion: the empty composer shows it in place of the placeholder, and Tab puts it in"
  CHAT=$(open_chat suggestion suggestion)
  ready
  shot suggestion-0-placeholder 0.4
  send_text "fix the bug"
  expect '[ "$(phase)" = idle ] && [ "$(d "d[\"composer\"][\"suggestion\"]")" = "Yes, run the tests" ]' "the composer shows the suggestion" 15
  [ "$(d 'd["footerStatuses"]["shown"]')" = "[]" ] && ok "the footer shows no status for it" || fail "footer statuses: $(d 'd["footerStatuses"]')"
  shot suggestion-1-shown 0.4
  press tab '[ "$(d "d[\"composer\"][\"text\"]")" = "Yes, run the tests" ]'
  expect '[ "$(d "d[\"composer\"][\"text\"]")" = "Yes, run the tests" ] && [ "$(d "d[\"composer\"][\"suggestion\"]")" = null ]' "Tab put it into the composer" 5
  shot suggestion-2-taken 0.4
  step "suggestion: once the person types over it, it doesn't come back"
  keys a:$PK backspace
  until_ '[ "$(d "d[\"composer\"][\"text\"]")" = "" ]' 3 || { cmd clear; until_ '[ "$(d "d[\"composer\"][\"text\"]")" = "" ]' 3; }
  expect '[ "$(d "d[\"composer\"][\"suggestion\"]")" = null ]' "the emptied composer shows its placeholder" 5
  send_text "and now?"
  expect '[ "$(phase)" = idle ] && [ "$(d "d[\"composer\"][\"suggestion\"]")" = "Yes, run the tests" ]' "the next run's suggestion shows" 15
  type_text "n"
  expect '[ "$(d "d[\"composer\"][\"suggestion\"]")" = null ]' "typing hides it" 5
fi
