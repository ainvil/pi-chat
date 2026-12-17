#!/usr/bin/env bash
# Scene: a long answer (headings, lists, tables, code, ending in prose) streams into the chat, which
# takes it as deltas (protocol.md "Deltas"). At the end the chat holds the whole answer, and every
# chunk has its view (codeview.js: what selection works on), the last markdown chunk included:
# the delta that ends the stream carries only `streaming: false`.
#   tests/box/box scene <item> tests/box/scenes/streaming-deltas.sh --run after
# side: app
set -euo pipefail
app() { /opt/box/app.sh "$@"; }
until_() { for _ in $(seq "${2:-100}"); do eval "$1" && return 0; sleep 0.1; done; return 1; }
. /home/box/live/env
SCEN=$REPO/tests/fake-pi/scenarios/scene-deltas.json # written by setup, in the box's copy
case ${1:?setup, play, check or crop} in
  setup)
    node -e '
      const out = [];
      for (let i = 0; i < 40; i++) {
        if (i % 10 === 0) out.push(`## Section ${i / 10 + 1}\n`);
        out.push(`Paragraph ${i}: the history of computing runs from **looms** to _lambda calculus_.\n`);
        if (i % 7 === 3) out.push("- first point\n- second point\n");
        if (i % 10 === 5) out.push("| a | b |\n|---|---|\n| 1 | 2 |\n");
        if (i % 10 === 8) out.push("```ts\nexport const f = (x: number) => x * 2;\n```\n");
      }
      out.push("The end, in prose.");
      // every 120 ms, over the 50 ms flush of the host: the end of the stream comes in a patch of its own, as with a real agent.
      process.stdout.write(JSON.stringify({ prompts: [{ match: ".", steps: [{ assistant: { text: out.join("\n"), chunk: 96, every: 120 } }] }] }));
    ' >"$SCEN"
    app chat scene-deltas deltas >/dev/null
    until_ '[ "$(app dbg "d[\"connection\"][\"status\"]")" = connected ] && [ "$(app dbg "d[\"phase\"]")" = idle ]' 200
    app do pi-chat.focus >/dev/null; sleep 0.3
    app move 900 400 900 400
    ;;
  play)
    app type "write the report"; app key Return
    until_ '[ "$(app dbg "d[\"phase\"]")" != idle ]' 50 || true
    until_ '[ "$(app dbg "d[\"phase\"]")" = idle ]' 300 || true
    sleep 1
    ;;
  check)
    until_ '[ "$(app dbg "d[\"phase\"]")" = idle ]' 300 || { echo "FAIL the answer never finished"; exit 1; }
    text=$(jq -r '.prompts[0].steps[0].assistant.text' "$SCEN")
    got=$(app dbg 'str(sum(i.get("len", 0) for i in d["items"] if i["kind"] == "assistant"))')
    [ "$got" = "${#text}" ] || { echo "FAIL the chat holds $got of the answer's ${#text} characters"; exit 1; }
    id=$(app dbg '[i["id"] for i in d["items"] if i["kind"] == "assistant"][-1]')
    # The answer's chunks, as the host splits them (host/blocks.ts): each one gets a view once the stream ends.
    n=$(cd "$REPO" && TEXT=$text node -e 'import("./host/blocks.ts").then((m) => console.log(m.splitBlocks(process.env.TEXT, false).length))')
    want=$(seq 0 $((n - 1)) | sed "s/^/$id:/" | sort | tr '\n' ' ')
    until_ '[ "$(app dbg "\" \".join(sorted(k for k in d[\"codeViews\"] if k.startswith(\"$id:\"))) + \" \"")" = "$want" ]' 30 || {
      echo "FAIL chunks without a view: want $want, have $(app dbg "sorted(k for k in d['codeViews'] if k.startswith('$id:'))")"; exit 1; }
    echo "ok: $n chunks, all with a view"
    ;;
  crop) ;;
esac
