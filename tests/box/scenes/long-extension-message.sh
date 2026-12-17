#!/usr/bin/env bash
# Scene: messages from other agents. An extension pushes messages into the chat (Pi's
# sendUserMessage: source "extension"): a short one, an 80-line hand-back, and an 80-line
# `hc send` report (its <hc from> envelope in the text). Answers follow. The host names each
# one's sender (`from`); the chat draws every message from another agent as a report card,
# folded when long. The person scrolls up to the hand-back, opens it ("Show all") and reads
# through it: each paragraph is its own row piece, so its height holds while it scrolls.
#   tests/box/box scene <item> tests/box/scenes/long-extension-message.sh --run after
# side: app
set -euo pipefail
app() { /opt/box/app.sh "$@"; }
until_() { for _ in $(seq "${2:-100}"); do eval "$1" && return 0; sleep 0.1; done; return 1; }
. /home/box/live/env
SCEN=$REPO/tests/fake-pi/scenarios/scene-long-extension.json # written by setup, in the box's copy
HOVER=/tmp/scene-long-extension-hover.json # the hovered card's action buttons, from play
# A row's y in the viewport and its height (layout px).
row() { app dbg "next(([r['y'], (d['heightsSeen'].get(r['id']) or [[0,0]])[-1][1]] for r in d['rowsAt'] if r['id'] == '$1'), None)"; }
user() { app dbg "[i['id'] for i in d['items'] if i['kind'] == 'user' and ($1)][0]"; }
handback() { user 'i["text"].startswith("## Subagent t7")'; }
case ${1:?setup, play, check or crop} in
  setup)
    python3 - "$SCEN" <<'PY'
import json, sys
finding = lambda i: f"- Finding {i}: `src/module{i}.ts` line {i*3} reads the config before it is loaded; move the read after `init()`."
handback = "\n".join(["## Subagent t7 review: report", ""] + [finding(i) for i in range(1, 79)])
lint = "\n\n".join(f"Lint {i}: `src/file{i}.ts` has an unused import." for i in range(1, 41))
answer = "\n\n".join(f"Paragraph {i} of the answer: the review found the config is read too early in several modules, so each one moves its read after init()." for i in range(1, 9))
fast = lambda text: {"assistant": {"text": text, "chunk": 400, "every": 1}}
run = [fast("Starting the subagents now."),
       {"user": "Short note from an extension."},
       {"user": f'<hc from="t9 lint">{lint}</hc>'},
       {"user": handback},
       fast(answer), fast(answer)]
json.dump({"description": "scene: messages from other agents", "timers": [{"after": 300, "steps": [{"run": run}]}]}, open(sys.argv[1], "w"))
PY
    app chat scene-long-extension chat >/dev/null
    until_ '[ "$(app dbg "d[\"connection\"][\"status\"]")" = connected ]' 150
    until_ '[ "$(app dbg "d[\"phase\"]")" = idle ] && [ "$(app dbg "len([i for i in d[\"items\"] if i[\"kind\"] == \"assistant\"])")" -ge 3 ]' 150
    app move 900 450 900 450
    sleep 1
    ;;
  play)
    id=$(handback)
    # Scroll up until the folded hand-back is on screen, its "Show all" visible.
    for _ in $(seq 30); do
      r=$(row "$id"); y=$(echo "$r" | jq '.[0] // 9999'); h=$(echo "$r" | jq '.[1] // 0')
      [ "$y" -ge 20 ] && [ "$y" -le 250 ] && [ "$h" -gt 0 ] && break
      app scroll 900 450 2; sleep 0.25
    done
    sleep 0.5
    r=$(row "$id"); y=$(echo "$r" | jq '.[0]'); h=$(echo "$r" | jq '.[1]')
    # "Show all": the card's last line. The timeline starts 81 px down the window (the tab bar, the pane's title).
    at=$((81 + y + h - 18))
    app sequence "[[\"move\",900,450,434,$at,20],[\"sleep\",0.4],[\"click\",434,$at],[\"sleep\",0.8]]"
    # The pointer is on the card: the buttons its action row shows (for check).
    app dbg "[d['hover'], d['hoverActions']]" >"$HOVER"
    # Read through the opened card, down and up again, then up to the hc report.
    for _ in $(seq 10); do app scroll 900 450 -3; sleep 0.2; done
    for _ in $(seq 6); do app scroll 900 450 3; sleep 0.2; done
    for _ in $(seq 8); do app scroll 900 450 5; sleep 0.2; done
    sleep 1
    ;;
  check)
    id=$(handback)
    hc=$(user 'i["text"].startswith("Lint 1:")' 2>/dev/null || true)
    short=$(user 'i["text"] == "Short note from an extension."')
    reports=$(app dbg 'd["reports"]')
    # A report card offers copy, not Edit and resend: that is for the person's own messages.
    [ "$(jq -r '.[0]' "$HOVER")" = "$id" ] || { echo "FAIL the pointer on the hand-back card did not hover it: $(cat "$HOVER")"; exit 1; }
    [ "$(jq -c '.[1]' "$HOVER")" = '["copy"]' ] || { echo "FAIL the report card's actions are $(jq -c '.[1]' "$HOVER"), not just copy"; exit 1; }
    has() { echo "$reports" | jq -e --arg x "$1" 'index($x) != null' >/dev/null; }
    [ -n "$hc" ] || { echo "FAIL the hc report's text still carries its <hc from> envelope: the host did not take its sender out"; exit 1; }
    [ "$(app dbg "[i.get('from') for i in d['items'] if i['id'] == '$hc'][0]")" = "t9 lint" ] || { echo "FAIL the hc report has no sender"; exit 1; }
    [ "$(app dbg "[i.get('from') for i in d['items'] if i['id'] == '$id'][0]")" = "an extension" ] || { echo "FAIL the hand-back from an extension has no sender"; exit 1; }
    has "$id" || { echo "FAIL the 80-line hand-back from an extension is a bubble, not a report card"; exit 1; }
    has "$hc" || { echo "FAIL the 80-line hc report is not a report card"; exit 1; }
    has "$short" || { echo "FAIL the short message from an extension is not a report card"; exit 1; }
    # Folded: the hc report never grew past its first lines; the short one is shown whole.
    hmax=$(app dbg "max([x[1] for x in (d['heightsSeen'].get('$hc') or [])] or [0])")
    [ "$hmax" -gt 0 ] && [ "$hmax" -le 600 ] || { echo "FAIL the 80-line hc report is ${hmax} px tall, not folded"; exit 1; }
    smax=$(app dbg "max([x[1] for x in (d['heightsSeen'].get('$short') or [])] or [0])")
    [ "$smax" -gt 0 ] && [ "$smax" -le 200 ] || { echo "FAIL the short extension message is ${smax} px tall"; exit 1; }
    app dbg 'd["expanded"]' | jq -e --arg k "report:$id" 'index($k) != null' >/dev/null || { echo "FAIL Show all did not open the hand-back"; exit 1; }
    # Opened, its rows each measured: the card's height grew once and then held while it scrolled.
    seen=$(app dbg "d['heightsSeen'].get('$id') or []")
    echo "hand-back $id heights: $(echo "$seen" | jq -c '[.[][1]]'); hc report max ${hmax} px; short ${smax} px"
    first=$(echo "$seen" | jq '.[0][1]')
    [ "$first" -le 600 ] || { echo "FAIL the hand-back was ${first} px before Show all: not folded"; exit 1; }
    last=$(echo "$seen" | jq '.[-1][1]')
    [ "$last" -gt 1500 ] || { echo "FAIL the opened hand-back is only ${last} px: it did not open in full"; exit 1; }
    n=$(echo "$seen" | jq 'length')
    [ "$n" -le 4 ] || { echo "FAIL the hand-back's height changed $n times while it scrolled: $(echo "$seen" | jq -c '[.[][1]]')"; exit 1; }
    echo "ok: the hand-back and the hc report are folded cards, the short extension message a card shown whole; opened, the hand-back holds its height"
    ;;
  crop) ;;
esac
