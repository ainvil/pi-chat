# Sourced by run.sh: flow `minimap`. The marks at the pane's right edge, for a session with more turns than marks:
# hover, wheel, click and drag, with real input, since the app decides which element hears of the pointer.
# The mouse works only in the Linux app here (platform.sh).

if want minimap; then
  step "minimap: one mark for several turns, in a session of 300 turns"
  if [ "$OS" = Darwin ]; then
    skip "minimap (no mouse input for the app on macOS)"
  else
    LONG_DIR="$PI_CODING_AGENT_DIR/sessions/--$(printf %s "$PROJ" | sed 's#^/##; s#[/:]#-#g')--"
    LONG="$LONG_DIR/2026-01-01T00-00-00-000Z_e2e-minimap.jsonl"
    mkdir -p "$LONG_DIR"
    python3 - "$LONG" "$PROJ" <<'PY'
import json, sys
rows = [{"type": "session", "version": 3, "id": "e2e-minimap", "timestamp": "2026-01-01T00:00:00.000Z", "cwd": sys.argv[2]}]
def add(role, text):
    n = len(rows)
    rows.append({"type": "message", "id": f"m{n}", "parentId": f"m{n - 1}" if n > 1 else None, "timestamp": "2026-01-01T00:00:01.000Z",
                 "message": {"role": role, "content": [{"type": "text", "text": text}], "timestamp": n, **({"stopReason": "stop"} if role == "assistant" else {})}})
for i in range(300):
    add("user", f"question {i}: how does part {i} of the project work, and what would break without it?")
    add("assistant", f"answer {i}. " + "This part reads its input, checks it, and hands it on to the next one. " * 6)
open(sys.argv[1], "w").write("".join(json.dumps(r) + "\n" for r in rows))
PY
    CHAT="c-$(openssl rand -hex 4)"
    do_ pane.focus --terminal "$SHELL_T"; keys shift
    "$APP" do tab.new "{\"name\":\"minimap\",\"space\":\"$SPACE\",\"mod\":\"pi-chat\",\"props\":{\"chat\":\"$CHAT\",\"cwd\":\"$PROJ\",\"session\":\"$LONG\",\"hostEnv\":{\"FAKE_PI_SCENARIO\":\"$SCEN/long-stream.json\"}}}" >>"$LOG" 2>&1 || fail "tab.new minimap"
    ready
    map() { d "d['minimap']['$1']"; }
    mouse() { python3 "$E2E/x11input.py" sequence "$1"; }
    # Where turn $1 is on the strip (window px). The preview at a known height says where the strip starts.
    aim() { python3 -c 'import sys; at, i, h, n, to = map(float, sys.argv[1:]); print(round(at + (to - i) * h / n))' "$MID" "$MID_TURN" "$(map h)" "$(map turns)" "$1"; }
    calibrate() { # the size of the window: the pane ends 8 px before its right edge
      X=$(($1 - 16)) MID=$(($2 / 2 - 40))
      mouse "[[\"move\",$((X - 60)),$MID,$X,$MID,6]]"
      expect '[ "$(map preview)" -gt 0 ]' "the pointer on the marks previews a turn"
      MID_TURN=$(map preview)
    }
    expect '[ "$(map turns)" = 300 ] && [ "$(map marks)" -gt 10 ] && [ "$(map marks)" -lt 300 ]' "300 turns share fewer marks" 10
    [ "$(map current)" = 299 ] && ok "the newest turn stands out" || fail "turn $(map current) stands out"
    shot minimap-rest 0.3
    calibrate "$E2E_WIN_W" "$E2E_WIN_H"
    [ "$(d 'd["sticky"]')" = true ] && ok "the chat stays at its end" || fail "hovering moved the chat"
    shot minimap-hover 0.3

    step "minimap: the wheel steps the preview, and a click opens it"
    mouse "[[\"scroll\",$X,$MID,-1],[\"sleep\",0.1],[\"scroll\",$X,$MID,-1]]"
    expect '[ "$(map preview)" = '"$((MID_TURN + 2))"' ]' "two notches down: two turns on"
    [ "$(d 'd["sticky"]')" = true ] && ok "the wheel doesn't scroll the chat there" || fail "the wheel scrolled the chat"
    click "$X" "$MID"
    expect '[ "$(map current)" = '"$((MID_TURN + 2))"' ] && [ "$(d "d[\"pin\"] in [r[\"id\"] for r in d[\"rowsAt\"] if r[\"y\"] == 0]")" = true ]' "the click opens the previewed turn" 10
    cmd click:latest
    expect '[ "$(d "d[\"sticky\"]")" = true ]' "Latest leads to the end"

    step "minimap: a drag while a reply streams, in a narrow pane"
    resize 760 "$E2E_WIN_H"
    expect '[ "$(d "d[\"width\"] < 600")" = true ]' "the pane is narrow" 10
    cmd focus
    send_text "go on"
    expect '[ "$(phase)" = working ] && [ "$(map turns)" = 301 ]' "a reply streams, and its turn has a place" 15
    calibrate 760 "$E2E_WIN_H"
    shot minimap-narrow 0.3
    END=$(aim 299) START=$(aim 0)
    # The pointer leaves the strip sideways and by the top: the drag goes on.
    mouse "[[\"move\",$X,$MID,$X,$END,8],[\"press\"],[\"move\",$X,$END,$((X - 80)),$((START - 10)),40],[\"sleep\",1],[\"lift\"]]"
    expect '[ "$(map current)" = 0 ] && [ "$(d "[r[\"y\"] for r in d[\"rowsAt\"]][0]")" = 0 ]' "the drag ends at the first turn, which wasn't loaded" 10
    [ "$(map preview)" = -1 ] && ok "the preview is gone after the release" || fail "the preview shows turn $(map preview)"
    TOP=$(d 'd["rowsAt"][0]'); sleep 1.5
    [ "$(phase)" = working ] && [ "$(d 'd["rowsAt"][0]')" = "$TOP" ] && ok "it stays there while the reply streams" || fail "at $(d 'd["rowsAt"][0]'), was $TOP ($(phase))"
    shot minimap-first 0.3
    mouse "[[\"move\",$((X - 60)),$MID,$X,$((END + 6)),8],[\"click\",$X,$((END + 6))]]"
    expect '[ "$(map current)" = 300 ] && [ "$(d "d[\"sticky\"]")" = false ]' "a click on the last mark goes to the newest prompt" 10
    cmd click:latest
    expect '[ "$(d "d[\"sticky\"] and d[\"page\"] is None")" = true ]' "Latest returns to the live reply"
    keys esc
    resize "$E2E_WIN_W" "$E2E_WIN_H"
  fi
fi
