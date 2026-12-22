# Sourced by run.sh: flow `turns`. After a press in the conversation, ↑ and ↓ go from turn to turn, also to a prompt
# that isn't loaded; in the composer they go through the messages sent before. The presses are real input, since the
# app decides what has the keyboard. The mouse works only in the Linux app here (platform.sh).

if want turns; then
  step "turns: ↑ and ↓ in the conversation go from prompt to prompt"
  if [ "$OS" = Darwin ]; then
    skip "turns (no mouse input for the app on macOS)"
  else
    CHAT=$(open_chat turns mod-extras)
    ready
    send_text "the first question"
    expect '[ "$(phase)" = idle ] && [ "$(count_kind assistant)" -ge 1 ]' "the first answer" 20
    send_text "many answers please"
    expect '[ "$(phase)" = idle ] && [ "$(count_kind assistant)" -ge 230 ]' "230 answers" 60
    FIRST=$(d "[i['id'] for i in d['items'] if i['kind']=='user'][0]")
    MANY=$(d "[i['id'] for i in d['items'] if i['kind']=='user'][1]")
    restart_app
    expect connected "reconnected after the window came back" 30
    expect '[ "$(d "len([i for i in d[\"items\"] if i[\"kind\"]==\"user\"])")" = 0 ]' "no prompt is loaded" 10
    top() { d "next((r['y'] for r in d['rowsAt'] if r['id'] == '$1'), None)"; }
    composer() { d 'd["composer"]["text"]'; }
    cmd focus; sleep 0.5
    # The empty right half of the pane, beside the answers.
    X=$((E2E_WIN_W - 60)) Y=300 DRAG=438 # (DRAG: where the text starts)
    click "$X" "$Y"
    keys up
    expect '[ "$(top "$MANY")" = 0 ]' "↑ puts the prompt of the turn at the top" 10
    keys up
    expect '[ "$(top "$FIRST")" = 0 ]' "↑ again leads to the first prompt" 10
    [ "$(composer)" = "" ] && ok "the composer stays empty" || fail "the composer has $(composer)"
    shot turns-first 0.4
    keys down
    expect '[ "$(top "$MANY")" = 0 ]' "↓ leads back to the next one" 10
    keys down
    expect '[ "$(d "d[\"sticky\"]")" = true ]' "↓ past the newest turn leads to the end" 10
    keys text:hi
    expect '[ "$(composer)" = hi ]' "what is typed goes into the composer" 5
    keys backspace
    expect '[ "$(composer)" = h ]' "which has the keyboard again" 5

    step "turns: a press on an answer's text, and Esc"
    drag "$DRAG" "$Y" $((DRAG + 40)) "$Y"
    keys c:$PK v:$PK
    expect '[ "$(composer)" = hAnswe ]' "the selected text is copied, and a paste goes into the composer" 5
    drag "$DRAG" "$Y" $((DRAG + 40)) "$Y"
    keys up
    expect '[ "$(top "$MANY")" = 0 ]' "a drag over text takes the keyboard too" 10
    keys esc a:$PK backspace
    expect '[ "$(composer)" = "" ]' "Esc gives the keyboard back to the composer" 5
    keys up
    expect '[ "$(composer)" = "many answers please" ]' "where ↑ brings back the last message" 5
  fi
fi
