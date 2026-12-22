# Sourced by run.sh: flow `quote`. The person selects text in an answer with the mouse and presses the "Quote" button
# under it (quote.js), with real input: a press clears Herdr's selection, and one drag runs over several paragraphs.
# It needs the mouse, which only the Linux app gets here (platform.sh).

if want quote; then
  step "quote: a drag selects text in an answer, and the Quote button puts it in the composer"
  if [ "$OS" = Darwin ]; then
    skip "quote (no mouse input for the app on macOS)"
  else
    CHAT=$(open_chat quote quote)
    ready
    send_text "give me the answer"
    expect '[ "$(phase)" = idle ] && [ "$(count_kind assistant)" = 1 ]' "the run settles" 20
    sleep 0.5
    # Window pt: the column's left edge, and the middle of the answer's first line. The pane ends 9 pt before the window does.
    X=$(d "round($E2E_WIN_W - 9 - (d['width'] + d['colW']) / 2)")
    Y=$(d "[r['y'] for r in d['rowsAt']][-1] + 108")
    composer() { d 'd["composer"]["text"]'; }
    drag $((X + 1)) "$Y" $((X + 300)) "$Y"
    expect '[ "$(d "d[\"quote\"]")" = "> Run \`npm test\` before **every push**" ]' "the selection is a quote with its markup, whole" 5
    expect '[ "$(d "d[\"quoteShown\"]")" = true ]' "the button shows, without another move of the mouse" 3
    shot quote-button 0.4
    click $((X + 325)) $((Y + 27))
    expect '[ "$(composer)" = "> Run \`npm test\` before **every push**" ]' "a press on Quote puts it in the composer" 5
    expect '[ "$(d "d[\"quote\"]")" = null ]' "the button is gone" 5
    keys text:why
    expect '[ "$(composer)" = "> Run \`npm test\` before **every push**"$'"'\n\n'"'why ]' "the composer has the keyboard: the reply goes under the quote" 5

    step "quote: one drag over a paragraph and a list, then a press elsewhere"
    drag $((X + 166)) $((Y + 37)) $((X + 230)) $((Y + 102))
    expect '[ "$(d "d[\"quote\"]")" = "> [its notes](https://example.com/notes) for the reasons."$'"'\n>\n> - the tokenizer keeps **no state**\n> - both report the line number'"' ]' "both are quoted, the link with its address" 5
    shot quote-paragraphs 0.4
    click $((X + 600)) $((Y + 330))
    expect '[ "$(d "d[\"quote\"]")" = null ]' "a press elsewhere takes the button away" 5
  fi
fi
