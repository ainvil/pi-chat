# The file paths in an answer (docs/dev/visual-v2.md §6 "Paths in an answer"), sourced by run.sh: flow `paths`.
#
# What could go wrong: Herdr draws the link around inline code as its Markdown source, or doesn't report
# a click on it; the address that it reports isn't the path; the host finds the wrong file, or none.
#
# The clicks are real ones on the drawn text, so on macOS, whose app takes none (platform.sh), they are skipped.

# Clicks the $1th link that starts a line of the answer: a row of pixels in the link's color, which the
# scenario's first two paragraphs have in their first 60 pt and nothing above them has.
click_link() {
  local at
  "$APP" shot "$BASE/links.png" >/dev/null
  at=$(python3 - "$E2E" "$BASE/links.png" "$1" "$E2E_WIN_W" <<'PY'
import sys
sys.path.insert(0, sys.argv[1])
from png import rgba
px, w, h, row = rgba(sys.argv[2])
k = w / float(sys.argv[4])
def blue(x, y):
    r, g, b = px[y * row + x * 4:y * row + x * 4 + 3]
    return b > 190 and b - r > 50 and b - g > 25
# The chat fills the window right of the sidebar (268 pt); its border is as blue as a link.
left, right, top = int(290 * k), int(1100 * k), int(130 * k)
lines, last = [], None
for y in range(top, h - int(150 * k)):
    xs = [x for x in range(left, right) if blue(x, y)]
    if not xs: continue
    if last is None or y - last > 6 * k: lines.append([y, y, min(xs)])
    lines[-1][1:] = [y, min(lines[-1][2], min(xs))]
    last = y
y0, y1, x = lines[int(sys.argv[3]) - 1]
print(int(x / k) + 20, int((y0 + y1) / 2 / k))
PY
  ) || fail "link $1 isn't on the screen"
  note "a click on link $1, at $at"
  click $at
}
opened() { d "[(d['lastOpen'] or {}).get('path'), (d['lastOpen'] or {}).get('line'), (d['lastOpen'] or {}).get('how')]"; }

if want paths; then
  step "paths: inline code that names a file is drawn as a link"
  mkdir -p "$PROJ/lib/deep" "$PROJ/lib/other"
  seq 20 >"$PROJ/lib/deep/only-one-file-has-this-name.ts"
  echo 1 >"$PROJ/lib/deep/index.ts"; echo 2 >"$PROJ/lib/other/index.ts"
  CHAT=$(open_chat paths paths)
  ready
  send_text "where is it?"
  expect '[ "$(phase)" = idle ] && [ "$(count_kind assistant)" = 1 ]' "the answer is there" 15
  shot paths-1-answer 0.6

  if [ "$OS" = Darwin ]; then skip "paths: a click on a path (no synthetic clicks on macOS)"
  else
    step "paths: selected links are quoted as the agent wrote them"
    # Window pt, as in flows-quote.sh: the column's left edge, and the middle of the answer's first line.
    X=$(d "round($E2E_WIN_W - 9 - (d['width'] + d['colW']) / 2)")
    Y=$(d "[r['y'] for r in d['rowsAt']][-1] + 117")
    drag $((X + 1)) "$Y" $((X + 300)) $((Y + 41))
    expect '[ "$(d "d[\"quote\"]")" = "> \`only-one-file-has-this-name.ts:7-9\`"$'"'\n>\n> \`index.ts\`'"' ]' "the paths are plain code in the quote" 5
    shot paths-1-quote 0.4
    click $((X + 600)) "$Y"
    expect '[ "$(d "d[\"quote\"]")" = null ]' "a press elsewhere clears the selection" 5
    expect '[ "$(d "d[\"lastOpen\"]")" = null ]' "selecting a link doesn't open it" 1

    step "paths: a click on a name that one file has opens that file at the line"
    click_link 1
    expect '[ "$(opened)" = "[\"$PROJ/lib/deep/only-one-file-has-this-name.ts\", 7, \"editor\"]" ]' "lib/deep/only-one-file-has-this-name.ts, line 7" 10
    ED=$(d 'd["editorTerm"]["address"]')
    expect 'term_panes | grep -q " $ED$"' "the editor is in a pane of the chat's tab" 10
    shot paths-2-editor 0.6
    hc kill "$ED" >>"$LOG" 2>&1
    expect '[ "$(d "d[\"editorTerm\"]")" = null ] && [ "$(d "d[\"zoomed\"]")" = false ]' "the editor closed" 10

    step "paths: a click on a name that two files have lists both, and the picked one opens"
    sleep 0.6
    click_link 2
    expect '[ "$(d "d[\"picker\"][\"kind\"]")" = path ]' "the picker opened" 10
    shot paths-3-picker 0.4
    cmd click:picker:1
    expect '[ "$(opened)" = "[\"$PROJ/lib/other/index.ts\", null, \"editor\"]" ]' "lib/other/index.ts" 10
    hc kill "$(d 'd["editorTerm"]["address"]')" >>"$LOG" 2>&1
  fi
fi
