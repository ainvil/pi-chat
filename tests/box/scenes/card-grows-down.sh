#!/usr/bin/env bash
# Scene (#91): a long code block's header is scrolled off the top of the chat; the user reads its
# lines and clicks "Show all 80 lines". The lines on screen must stay where they are (the card grows
# downward), not jump away because the card grew upward.
#   tests/box/box scene <item> tests/box/scenes/card-grows-down.sh --run after
# side: app
set -euo pipefail
app() { /opt/box/app.sh "$@"; }
until_() { for _ in $(seq "${2:-100}"); do eval "$1" && return 0; sleep 0.1; done; return 1; }
. /home/box/live/env
OUT=/home/box/out
SCEN=$REPO/tests/fake-pi/scenarios/scene-grow.json # written by setup, in the box's copy
case ${1:?setup, play, check or crop} in
  setup)
    node -e '
      const code = Array.from({ length: 80 }, (_, i) => `const line${i + 1} = ${i + 1};`).join("\n");
      const after = Array.from({ length: 6 }, (_, i) => `Note ${i + 1}: each constant above holds its own line number.`).join("\n\n");
      const text = "Here is the file:\n\n```js\n" + code + "\n```\n\n" + after;
      process.stdout.write(JSON.stringify({ prompts: [{ match: ".", steps: [{ assistant: { text } }] }] }));
    ' >"$SCEN"
    app chat scene-grow grow >/dev/null
    until_ '[ "$(app dbg "d[\"connection\"][\"status\"]")" = connected ] && [ "$(app dbg "d[\"phase\"]")" = idle ]' 200
    app do pi-chat.focus >/dev/null; sleep 0.3
    app type "show me the file"; app key Return
    until_ '[ "$(app dbg "d[\"phase\"]")" = idle ] && [ "$(app dbg "len(d[\"items\"])")" -ge 2 ]' 200
    sleep 1
    # One wheel notch up: unstuck, the card's header above the view, its lines and its
    # "Show all 80 lines" footer on screen.
    app move 800 300 800 300
    app scroll 800 300 1
    sleep 1
    app shot "$OUT/before-click.png" >/dev/null
    # The footer's top border (a line across the card, at x 1100), from the pixels: the view's
    # height differs a little between runs.
    fy=$(convert "$OUT/before-click.png" -crop 1x550+1100+85 +repage txt:- \
      | awk -F'[,: ]+' 'NR>1 && $0 ~ /#26282C/ {print $2+85; exit}')
    [ -n "$fy" ] && [ "$fy" -gt 200 ] || { echo "no Show all footer on screen (y=$fy)"; exit 1; }
    echo "$fy" >"$OUT/footer-y"
    ;;
  play)
    fy=$(cat "$OUT/footer-y"); cy=$((fy + 14))
    app sequence "[[\"move\",800,300,470,$cy,12],[\"sleep\",0.5],[\"click\",470,$cy],[\"sleep\",1.5]]"
    ;;
  check)
    until_ '[ "$(app dbg "\"yes\" if any(k.startswith(\"code:\") for k in d[\"expanded\"]) else \"no\"")" = yes ]' 20 || {
      echo "FAIL the click did not open the code block (expanded: $(app dbg 'd["expanded"]'))"; exit 1; }
    sleep 0.5
    app shot "$OUT/after-click.png" >/dev/null
    # The code lines that were on screen above the footer: what the user was reading.
    fy=$(cat "$OUT/footer-y"); REGION=740x$((fy - 100))+405+95
    convert "$OUT/before-click.png" -crop "$REGION" +repage "$OUT/read-before.png"
    convert "$OUT/after-click.png" -crop "$REGION" +repage "$OUT/read-after.png"
    moved=$(compare -metric AE -fuzz 5% "$OUT/read-before.png" "$OUT/read-after.png" null: 2>&1 || true)
    moved=${moved%% *}
    [ "${moved%.*}" -le 50 ] || {
      echo "changed pixels in the read region: $moved"
      echo "FAIL after Show all, the code lines the user was reading jumped off screen: the card grew upward"; exit 1; }
    echo "ok: the lines on screen stayed put ($moved px changed)"
    ;;
  crop) echo '1000:700:276:80' ;;
esac
