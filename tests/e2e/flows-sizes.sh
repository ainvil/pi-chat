# Sourced by run.sh: flow `sizes`. The person's textSize, lineHeight and columnWidth (README
# "Configuration") at a small and a large text size, each at zoom 1 and 1.2. A chat that is open takes
# the sizes that the next chat reads, and measures the lines of its output again: the selection finds
# the line under the pointer by that height (selection.js).

if want sizes; then
  cp "$STATE/settings.json" "$BASE/settings.saved.json"
  set_sizes() { # JSON, merged over the run's own settings
    python3 -c 'import json, sys; s = json.load(open(sys.argv[1])); s.update(json.loads(sys.argv[3])); json.dump(s, open(sys.argv[2], "w"), indent=1)' "$BASE/settings.saved.json" "$STATE/settings.json" "$1"
  }
  app_zoom() {
    python3 -c 'import json, sys; p = sys.argv[1]; s = json.load(open(p)); s["zoom"] = float(sys.argv[2]); json.dump(s, open(p, "w"))' "$HERDR_APP_HOME/settings.json" "$1"
    expect '[ "$(python3 -c "import json,subprocess,sys; print(abs(json.loads(subprocess.check_output([sys.argv[1], \"status\"]))[\"zoom\"] - float(sys.argv[2])) < 0.001)" "$APP" '"$1"')" = True ]' "the app's UI zoom is $1" 10
  }
  sizes_now() { d '[d["sizes"][k] for k in ("textSize", "lineHeight", "columnWidth")]'; }
  # The height of a line in the output $X, as drawn.
  line_h() { d "[b['lineH'] for b in d['codeBlocks'] if b['key']=='out:$X'][0]"; }

  step "sizes: the defaults, with a tool's output on screen"
  CHAT=$(open_chat sizes mod-v2)
  ready
  send_text "write the long answer"
  expect '[ "$(phase)" = idle ] && [ "$(count_kind assistant)" -ge 1 ]' "the run settles" 40
  expect '[ "$(sizes_now)" = "[15, 24, 720]" ]' "without settings: 15 px text, 24 px lines, a 720 px column" 5
  G=$(d "[r['id'] for r in d['rows'] if r['kind']=='group'][0]")
  X=$(d "[i['id'] for i in d['items'] if i['kind']=='tool' and i['name']=='bash'][0]")
  cmd "toggle:$G"; cmd "toggle:$X"
  for _ in $(seq 1 12); do cmd scroll:up; done
  FIRST=$CHAT TAB=$(d 'd["place"]["tab"]')
  shot sizes-default

  if needs_frames "the sizes as drawn"; then
    for Z in 1 1.2; do
      for SIZE in 10 24; do
        step "sizes: $SIZE px text at zoom $Z, set while the chat is open"
        app_zoom "$Z"
        set_sizes "{\"textSize\": $SIZE, \"columnWidth\": 640}"
        WANT="[$SIZE, $((SIZE * 16 / 10)), 640]"
        CHAT=$(open_chat "next$SIZE" mod-v2); ready
        NEXT=$(d 'd["place"]["tab"]')
        expect '[ "$(sizes_now)" = "$(d "$WANT")" ]' "the new chat has them, and the line height that goes with the text" 5
        shot "sizes-$SIZE-zoom$Z-new" 0.4
        do_ tab.close --id "$NEXT"; do_ tab.select --id "$TAB"
        CHAT=$FIRST
        expect '[ "$(sizes_now)" = "$(d "$WANT")" ]' "the open chat took them" 5
        for _ in $(seq 1 12); do cmd scroll:up; done; draw
        # A line of output is 18 px high with 14 px text; the app rounds it to the window's pixels.
        expect '[ "$(python3 -c "import sys; print(abs(float(sys.argv[1]) - 18 * float(sys.argv[2]) / 14) <= 1)" "$(line_h)" $SIZE)" = True ]' "its output is drawn with lines that go with the text, and measured for the selection ($(line_h) px)" 8
        shot "sizes-$SIZE-zoom$Z-top" 0.4
        cmd click:latest
        expect '[ "$(d "d[\"sticky\"]")" = true ]' "back at the newest" 5
        shot "sizes-$SIZE-zoom$Z-bottom" 0.4
      done
    done
    app_zoom 1
  fi
  mv "$BASE/settings.saved.json" "$STATE/settings.json"
fi
