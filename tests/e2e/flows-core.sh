# The core-restart flow, sourced last by run.sh (it restarts the private core).

# --- flow `core`: herdr-core restarts (an update, a reboot) under open chats --------------------
# herdr-core starts each chat's host again in its own terminal (host/resume.ts). hc still gives a shell as the
# terminal's argv, and the chat must not take the host for that shell and end it.
if want core; then
  step "core: herdr-core restarts under two open chats, one in a background tab: both go on without a click"
  CORE_CHATS=()
  for name in core core-shown; do
    CHAT=$(open_chat "$name")
    ready
    send_text "hello before the restart"
    expect '[ "$(phase)" = idle ]' "$name: the first turn ended" 15
    CORE_CHATS+=("$CHAT")
  done
  core_was() { for c in "${CORE_CHATS[@]}"; do reg "$c" terminal; reg "$c" sessionFile; done; }
  WAS=$(core_was)
  status_of() { dbg "$1" 'd["connection"]["status"]'; }
  live_hosts_of() { hosts_of "$1" | awk '$2 == "live"' | wc -l | tr -d ' '; }
  # Restarts the core, then waits until each chat has a new host. $1: a command to run meanwhile.
  restart_core() {
    local pids=() i
    for c in "${CORE_CHATS[@]}"; do pids+=("$(reg "$c" pid)"); done
    hc server stop >>"$LOG" 2>&1
    hc server start >>"$LOG" 2>&1
    ${1:-:}
    for i in "${!CORE_CHATS[@]}"; do
      C=${CORE_CHATS[$i]} OLD_PID=${pids[$i]}
      expect '[ -n "$(reg "$C" pid)" ] && [ "$(reg "$C" pid)" != "$OLD_PID" ]' "chat $((i + 1)): herdr-core started its host again" 30
    done
  }
  restart_core
  for C in "${CORE_CHATS[@]}"; do expect '[ "$(status_of "$C")" = connected ]' "$C connects to it by itself" 30; done
  [ "$(core_was)" = "$WAS" ] && ok "the same terminals and sessions" || fail "terminals and sessions: $(core_was), before: $WAS"
  sleep 65 # two orphan sweeps, 30 s apart
  for C in "${CORE_CHATS[@]}"; do
    [ "$(live_hosts_of "$C")" = 1 ] && [ "$(status_of "$C")" = connected ] && ok "$C still has its one host after two sweeps" || fail "$C: $(status_of "$C"), hosts: $(hosts_of "$C")"
  done
  send_text "hello after the restart"
  expect '[ "$(phase)" = idle ] && [ "$(d "len([i for i in d[\"items\"] if i[\"kind\"] == \"user\"])")" = 2 ]' "it answers, in the same conversation" 15
  shot core-1-after-restart 0.3

  step "core: herdr-core and the app restart: the shown chat goes on"
  restart_core restart_app
  expect connected "the chat reconnects" 40
  expect '[ "$(live_hosts_of "$CHAT")" = 1 ]' "one host" 10

  step "core: a host that someone ended stays stopped"
  hc kill "$(reg "$CHAT" terminal)" >>"$LOG" 2>&1
  expect '[ "$(status_of "$CHAT")" = stopped ]' "the chat offers Restart" 15
  sleep 5
  [ "$(status_of "$CHAT")" = stopped ] && [ "$(live_hosts_of "$CHAT")" = 0 ] && ok "no host starts by itself" || fail "$(status_of "$CHAT"), hosts: $(hosts_of "$CHAT")"
fi
