#!/usr/bin/env bash
# Run every e2e flow on its own in box <item> (run.sh stops at a flow's first
# FAIL, so one run of all of them shows only the first). Prints one line a flow,
# writes <proof>/<item>/each/summary.tsv and exits 1 if a flow failed.
# Usage: tests/box/each.sh <item> | --no-box [--part I/N] [flows...]
#   --no-box    without a box, on this machine (macOS, which the box doesn't have);
#               <item> is then "no-box" in the proof's path
#   --part I/N  only the I-th of N parts of the flows (CI runs the parts side by side)
set -uo pipefail
E2E="$(cd "$(dirname "$0")/../e2e" && pwd)"
BOX="$(cd "$(dirname "$0")" && pwd)/box"
item=${1:?item, or --no-box}; shift
part=
if [ "${1:-}" = --part ]; then
  part=${2:-}; shift 2
  [[ "$part" =~ ^([1-9][0-9]*)/([1-9][0-9]*)$ ]] && [ "${BASH_REMATCH[1]}" -le "${BASH_REMATCH[2]}" ] || { echo "each: --part needs I/N, such as 2/4" >&2; exit 2; }
fi
flows=("$@")
if [ ${#flows[@]} = 0 ]; then
  # Every flow an `if want <flow> [|| want <flow>…]` line names, but the live one (a real login, network).
  read -ra flows <<<"$(grep -hE '^\s*if want [a-z0-9-]+' "$E2E/"*.sh | grep -oE 'want [a-z0-9-]+' | awk '{print $2}' | sort -u | grep -v '^live$' | tr '\n' ' ')"
fi
# Every N-th flow from the I-th on.
[ -z "$part" ] || read -ra flows <<<"$(printf '%s\n' ${flows[@]+"${flows[@]}"} | awk -v i="${part%/*}" -v n="${part#*/}" 'NR % n == i % n' | tr '\n' ' ')"
[ ${#flows[@]} -gt 0 ] || { echo "each: no flows to run" >&2; exit 2; }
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
