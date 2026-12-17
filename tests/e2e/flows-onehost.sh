# One host process per chat, sourced by run.sh.
#
# --- flow `one-host`: restarts never leave a chat two hosts ---------------------------------------
# The live bug (0.5.0): an install reloads the mod, the person says Restart, and the restart's two
# paths each start a host, in the same millisecond. Both served the chat and opened its session.
# Checks: every host terminal a chat ever had (`hc ls --all --label`), how many served it (their
# "serve" log lines) and how many refused, and that the registry names the one that runs.
if want one-host; then
  step "one-host: restarts under mod reloads, the way an install does them"
  OH_ART="$ART/one-host.json"
  # The artifact: every host terminal of the chat, and its host log lines. Written at the end and on a
  # failure (lib.sh's fail exits: the EXIT trap runs it first).
  oh_artifact() {
    [ -n "${OH:-}" ] && [ -f "$STATE/logs/$OH.log" ] || return 0
    python3 - "$OH_ART" "$OH" "$STATE" "$(hosts_of "$OH" | tr '\n' ';')" <<'PY'
import json, sys
out, chat, state, hosts = sys.argv[1:]
log = [l.rstrip("\n") for l in open(f"{state}/logs/{chat}.log") if any(k in l for k in (" serve ", "refused", "shutting", "took over", "written back"))]
json.dump({"chat": chat, "hosts": [h for h in hosts.split(";") if h], "log": log}, open(out, "w"), indent=1)
PY
  }
  trap 'oh_artifact; cleanup' EXIT
  # Every host terminal of chat $1 the core knows (live or finished): address, state.
  hosts_of() { hc ls --all --json --label "pi-chat.chat=$1" | python3 -c 'import json,sys; [print(t["address"], t["state"]) for t in json.load(sys.stdin)["terminals"]]'; }
  live_hosts() { hosts_of "$1" | awk '$2 == "live"' | wc -l | tr -d ' '; }
  served() { grep -c " serve chat=$1 " "$STATE/logs/$1.log" || true; }
  refused() { grep -c " refused: chat $1 already has a host" "$STATE/logs/$1.log" || true; }
  reload_chat_mod() { printf '\n// e2e one-host reload %s\n' "$RANDOM" >>"$HERDR_APP_HOME/mods/pi-chat/main.js"; }
  # An install: config.json names another build, installed now (so the running host is older).
  CFGF="$HERDR_APP_HOME/mods/pi-chat/config.json"
  install_build() { python3 - "$CFGF" "$1" <<'PY'
import json, sys, time
p = sys.argv[1]; c = json.load(open(p)); c["build"] = sys.argv[2]; c["installedAt"] = int(time.time() * 1000); json.dump(c, open(p, "w"), indent=1)
PY
  }
  OH=$(open_chat one-host); CHAT=$OH; ready
  send_text "quick: before the restarts"
  expect '[ "$(phase)" = idle ]' "the first turn ended" 15
  SESSION=$(reg "$OH" sessionFile)
  ROUNDS=6
  for i in $(seq 1 $ROUNDS); do
    OLD_PID=$(reg "$OH" pid)
    # What an install does: another build, new mod files (a reload); then the chat's Restart (its update bar).
    install_build "e2e-one-host-$i"
    reload_chat_mod
    expect '[ "$(d "d[\"update\"][\"canRestart\"]")" = true ] && connected' "restart $i: the reloaded chat offers its restart" 20
    cmd click:update:restart
    expect '[ -n "$(reg "$OH" pid)" ] && [ "$(reg "$OH" pid)" != "$OLD_PID" ] && connected' "restart $i: a new host serves the chat" 30
    sleep 3 # a second start, if any, has registered or refused by now
    [ "$(live_hosts "$OH")" = 1 ] && ok "restart $i: one live host terminal" || fail "restart $i: live hosts: $(hosts_of "$OH" | tr '\n' ' ')"
    [ "$(d 'd["host"]["address"]')" = "$(reg "$OH" terminal)" ] && ok "restart $i: the chat's host is the registry's" ||
      fail "restart $i: the dump's host $(d 'd["host"]') vs the registry's $(reg "$OH" terminal)"
  done
  [ "$(reg "$OH" sessionFile)" = "$SESSION" ] && ok "the same session through the restarts" || fail "the session changed"
  USERS=$(count_kind user)
  send_text "quick: after the restarts"
  expect '[ "$(phase)" = idle ] && [ "$(count_kind user)" -gt "$USERS" ]' "the chat still answers" 15
  N_SERVED=$(served "$OH"); N_REFUSED=$(refused "$OH")
  [ "$N_SERVED" = $((ROUNDS + 1)) ] && ok "one host served each start: $N_SERVED serve lines for $ROUNDS restarts" ||
    fail "$N_SERVED hosts served $ROUNDS restarts (want $((ROUNDS + 1))); $N_REFUSED refused"
  # A restart starts one host: its two paths (the old host's bye, then its terminal's end) never start a second one,
  # which the host would refuse (a wasted process). (Two windows on one core still can: the host refuses it.)
  [ "$N_REFUSED" = 0 ] && ok "no restart started a second host (none refused)" || fail "$N_REFUSED second hosts started and refused"
  oh_artifact; note "artifact: $OH_ART"
  trap cleanup EXIT
  do_ tab.close --id "$(d 'd["place"]["tab"]')"
fi
