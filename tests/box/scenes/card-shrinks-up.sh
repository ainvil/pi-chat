#!/usr/bin/env bash
# Scene: an expanded 80-line code block, its header above the view, "Show less" on screen: clicking
# it keeps the footer where it was (under the pointer), so the user doesn't land in other content.
# The card shrinks from the top (timeline.js; card-grows-down.sh is the other way).
#   tests/box/box scene <item> tests/box/scenes/card-shrinks-up.sh --run after
# side: app
set -euo pipefail
app() { /opt/box/app.sh "$@"; }
until_() { for _ in $(seq "${2:-100}"); do eval "$1" && return 0; sleep 0.1; done; return 1; }
. /home/box/live/env
OUT=/home/box/out
SCEN=$REPO/tests/fake-pi/scenarios/scene-shrink.json # written by setup, in the box's copy
footer() { convert "$1" -crop 1x550+1100+85 +repage txt:- | awk -F'[,: ]+' 'NR>1 && $0 ~ /#26282C|#333437/ {print $2+85; exit}'; }
case ${1:?setup, play, check or crop} in
  setup)
    node -e '
      const code = Array.from({ length: 80 }, (_, i) => `const line${i + 1} = ${i + 1};`).join("\n");
      const after = Array.from({ length: 6 }, (_, i) => `Note ${i + 1}: each constant above holds its own line number.`).join("\n\n");
      const text = "Here is the file:\n\n```js\n" + code + "\n```\n\n" + after;
      process.stdout.write(JSON.stringify({ prompts: [{ match: ".", steps: [{ assistant: { text } }] }] }));
    ' >"$SCEN"
    app chat scene-shrink shrink >/dev/null
    until_ '[ "$(app dbg "d[\"connection\"][\"status\"]")" = connected ] && [ "$(app dbg "d[\"phase\"]")" = idle ]' 200
    app do pi-chat.focus >/dev/null; sleep 0.3
    app type "show me the file"; app key Return
    until_ '[ "$(app dbg "d[\"phase\"]")" = idle ] && [ "$(app dbg "len(d[\"items\"])")" -ge 2 ]' 200
    sleep 1
    app move 800 300 800 300
    app scroll 800 300 1; sleep 1                                        # unstick
    app shot "$OUT/s0.png" >/dev/null
    fy=$(footer "$OUT/s0.png"); app click 470 $((fy + 14)); sleep 1.5   # Show all
    fy=
    for _ in $(seq 30); do                                               # down to "Show less"
      app scroll 800 300 -1; sleep 0.4
      app shot "$OUT/before-click.png" >/dev/null
      fy=$(footer "$OUT/before-click.png")
      [ -n "$fy" ] && [ "$fy" -lt 560 ] && break
    done
    [ -n "$fy" ] && [ "$fy" -gt 200 ] || { echo "no footer on screen (y=$fy)"; exit 1; }
    echo "$fy" >"$OUT/footer-y"
    ;;
  play)
    fy=$(cat "$OUT/footer-y"); cy=$((fy + 14))
    app sequence "[[\"move\",800,300,470,$cy,12],[\"sleep\",0.5],[\"click\",470,$cy],[\"sleep\",1.5]]"
    ;;
  check)
    echo "expanded: $(app dbg 'd["expanded"]')"
    app shot "$OUT/after-click.png" >/dev/null
    a=$(cat "$OUT/footer-y"); b=$(footer "$OUT/after-click.png")
    echo "footer y before $a, after $b"
    [ "$a" = "$b" ] || { echo "FAIL after Show less the footer moved from y $a to y ${b:-none}"; exit 1; }
    echo "ok: the footer stayed under the pointer"
    ;;
  crop) echo '1000:700:276:80' ;;
esac
