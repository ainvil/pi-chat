#!/usr/bin/env bash
# Run every e2e flow on its own in box <item> (run.sh stops at a flow's first
# FAIL, so one run of all of them shows only the first). Prints one line a flow,
# writes <proof>/<item>/each/summary.tsv and exits 1 if a flow failed.
# Usage: tests/box/each.sh <item> | --no-box [--suite NAME | flows...]
#   --no-box      without a box, on this machine (macOS, which the box doesn't have);
#                 <item> is then "no-box" in the proof's path
#   --suite NAME  only the flows of this suite (tests/e2e/suites)
set -uo pipefail
E2E="$(cd "$(dirname "$0")/../e2e" && pwd)"
BOX="$(cd "$(dirname "$0")" && pwd)/box"
item=${1:?item, or --no-box}; shift
flows=("$@")
# Every flow an `if want <flow> [|| want <flow>…]` line names, but the live one (a real login, network).
all=$(grep -hE '^\s*if want [a-z0-9-]+' "$E2E/"*.sh | grep -oE 'want [a-z0-9-]+' | awk '{print $2}' | sort -u | grep -v '^live$')
if [ "${1:-}" = --suite ]; then
  # A flow in no suite would never run in CI, and nobody would notice.
  diff <(sed -n 's/^[a-z-]*: //p' "$E2E/suites" | tr ' ' '\n' | sort) <(echo "$all") >&2 ||
    { echo "each: tests/e2e/suites must list every flow once (> is missing there, < is there twice or no flow)" >&2; exit 2; }
  read -ra flows <<<"$(awk -F': ' -v s="${2:-}" '$1 == s { print $2 }' "$E2E/suites")"
elif [ ${#flows[@]} = 0 ]; then
  read -ra flows <<<"$(echo "$all" | tr '\n' ' ')"
fi
[ ${#flows[@]} -gt 0 ] || { echo "each: no flows to run${2:+ (no suite $2 in tests/e2e/suites)}" >&2; exit 2; }
root=${BOX_PROOF_DIR:-$HOME/.cache/herdr-chat-box}/${item#--}/each
mkdir -p "$root"
run_flow() {
  if [ "$item" = --no-box ]; then
    rm -rf "${root:?}/$1"
    "$E2E/run.sh" "$root/$1/box" "$1"
  else
    "$BOX" run "$item" --run "each/$1" "$1"
  fi
}
summary=$(mktemp)
failed=0
for f in "${flows[@]}"; do
  s=$SECONDS
  out=$(run_flow "$f" 2>&1); rc=$?
  [ $rc = 0 ] || failed=1
  printf '%s\n' "$out" >"$root/$f/box.out" 2>/dev/null || true
  log="$root/$f/box/run.log"
  pass=$(grep -c '^PASS' "$log" 2>/dev/null); skip=$(grep -c '^SKIP' "$log" 2>/dev/null); fail=$(grep -m1 '^FAIL' "$log" 2>/dev/null | cut -c1-140)
  printf '%s\t%s\t%s\t%s\t%ss\t%s\n' "$f" "$([ $rc = 0 ] && echo ok || echo FAIL)" "${pass:-0}" "${skip:-0}" "$((SECONDS - s))" "$fail" | tee -a "$summary"
done
mv "$summary" "$root/summary.tsv"
exit $failed
