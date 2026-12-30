# The server of the flows `remote`, `two-macs` and `release`, sourced by run.sh.
#
# The server is a second private herdr-core session on this computer, with a home folder of its own. A script takes
# the place of ssh (fake-ssh.mjs): herdr-core finds it through HC_SSH, and the chat's forward through PI_CHAT_SSH
# (lib.sh sets both before the app and the core start). The server has its own install: config.json and settings.json
# in the host's state folder there. In the flow `remote`, the chat makes that install.

# The command that follows, run against the server's core, with the server's environment.
srv() { env $(python3 -c 'import json,sys; print(" ".join(f"{k}={v}" for k, v in json.load(open(sys.argv[1])).items()))' "$SRV_ENV") "$@"; }
# The server's own core and holder processes: their pids.
srv_cores() {
  local p
  for p in $(pgrep -f '(hc|herdr-core) (serve|hold)'); do
    if env_of "$p" | grep -qx "XDG_STATE_HOME=$SRV/state"; then echo "$p"; fi
  done
}
# Ends the server. The app keeps running, so its core first forgets the server.
# Otherwise that core connects again, and `hc connect` starts the server's core.
srv_cleanup() {
  hc machine rm box >>"$LOG" 2>&1 || true
  rm -f "$SRV_ENV.down"
  for t in $(srv hc ls --json 2>/dev/null | python3 -c 'import json,sys; print(" ".join(t["address"] for t in json.load(sys.stdin)["terminals"]))' 2>/dev/null); do
    srv hc kill "$t" >/dev/null 2>&1
  done
  srv hc server stop >/dev/null 2>&1
  for p in $(srv_cores); do kill "$p" 2>/dev/null || true; done
}
# The server's own document of the app's layout, and its terminal $1's panes there: "<tab> <pane> hidden|shown".
srv_doc() {
  printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"hello","params":{"generation":1}}' \
    '{"jsonrpc":"2.0","id":2,"method":"doc.get","params":{"name":"herdr-app"}}' | srv hc connect |
    python3 -c 'import json,sys; print(json.dumps([json.loads(l) for l in sys.stdin if l.strip()][-1]["result"]["value"]))'
}
srv_node_of() {
  srv_doc | python3 -c '
import json, sys
doc = json.load(sys.stdin)
def walk(tab, n):
    c = n.get("content") or {}
    if c.get("terminal") == sys.argv[1]: print(tab, n["id"], "hidden" if n.get("hidden") else "shown")
    for ch in n.get("children", []): walk(tab, ch)
for s in doc.get("spaces", []):
    for t in s["tabs"]: walk(t["id"], t["root"])' "$1"
}
# Whether the server's document has terminal $1 (an address, with or without the prefix) in a hidden pane.
srv_hidden() { [ "$(srv_node_of "${1#box/}" | awk '{print $3}')" = hidden ]; }
srv_live() { srv hc get "${1#box/}" --json 2>/dev/null | grep -q '"state":"live"'; }
srv_doc_version() {
  printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"hello","params":{"generation":1}}' \
    '{"jsonrpc":"2.0","id":2,"method":"doc.get","params":{"name":"herdr-app"}}' | srv hc connect |
    python3 -c 'import json,sys; print([json.loads(l) for l in sys.stdin if l.strip()][-1]["result"]["version"])'
}
srv_reg() { python3 -c 'import json,sys; v=json.load(open(sys.argv[1])).get(sys.argv[2]); print("" if v is None else v)' "$SRV_STATE/chats/$1.json" "$2" 2>/dev/null; }

# Opens the space "server" on the server from this app, and writes {space, terminal} to $BASE/server-space.json.
# While the app still connects to the server, space.new fails, so this tries again for up to 60 s.
# If the window is busy for more than 5 s, Herdr answers with an error but still opens the space afterwards.
# So each try first looks for the space. Herdr's errors go to the log.
open_server_space() {
  local deadline=$((SECONDS + 60)) out="$BASE/server-space.json"
  while :; do
    if app_ls >"$BASE/server-ls.json" 2>>"$LOG"; then
      if python3 - "$BASE/server-ls.json" >"$out" 2>>"$LOG" <<'PY'
import json, sys
for s in json.load(open(sys.argv[1]))["spaces"]:
    if s["id"].startswith("box/") and s["name"] == "server":
        print(json.dumps({"space": s["id"], "terminal": s["tabs"][0]["terminals"][0]["terminal"]}))
        sys.exit(0)
sys.exit(1)
PY
      then return 0; fi
      if "$APP" do space.new --name server --folder "$PROJ" --machine box >"$out" 2>>"$LOG"; then return 0; fi
      echo "space.new: $(cat "$out")" >>"$LOG"
    else
      echo "ls: $(cat "$BASE/server-ls.json")" >>"$LOG"
    fi
    [ $SECONDS -lt $deadline ] || return 1
    sleep 0.5
  done
}

# The unpacked archive of release $1 (bin/pack), with one changed line in the host and in the chat's code: prints its folder.
release_tree() {
  local tree="$BASE/archive/pi-chat-$1" p
  mkdir -p "$tree/herdr-app" "$tree/node_modules"
  cp -R "$REPO/bin" "$REPO/host" "$REPO/extension" "$REPO/package.json" "$REPO/install.sh" "$tree/"
  cp -R "$REPO/herdr-app/mods" "$tree/herdr-app/"
  for p in $(python3 -c 'import json,sys; print(" ".join(k for k, v in json.load(open(sys.argv[1]))["packages"].items() if k.startswith("node_modules/") and not v.get("dev")))' "$REPO/package-lock.json"); do
    mkdir -p "$(dirname "$tree/$p")"; cp -R "$REPO/$p" "$tree/$p"
  done
  printf '\n// e2e: version %s\n' "$1" | tee -a "$tree/host/build.ts" >>"$tree/herdr-app/mods/chat/main.js"
  echo "$1" >"$tree/VERSION"
  echo "$tree"
}

# Starts the server, with the fake pi on scenario file $1. Every command of the fake pi there goes to $SRV_PI_LOG.
# With "empty" as $2, the server has no pi-chat, only the settings for the fake pi.
start_server() {
  SRV="$BASE/server"
  SRV_ENV="$FAKE_SSH_SERVER"
  SRV_HOME="$SRV/home"
  SRV_STATE="$SRV_HOME/.local/state/pi-chat"
  SRV_PI_LOG="$BASE/fake-pi-server.log"
  rm -rf "$SRV" "$SRV_PI_LOG" # what an earlier flow of this run left
  mkdir -p "$SRV_HOME" "$SRV/state" "$SRV/config" "$SRV/data" "$SRV_STATE"
  python3 - "$SRV_ENV" "pcs${HC_SESSION#pce}" "$SRV" "$SRV_HOME" <<'PY'
import json, sys
path, session, srv, home = sys.argv[1:]
json.dump({"HC_SESSION": session, "XDG_STATE_HOME": f"{srv}/state", "XDG_CONFIG_HOME": f"{srv}/config",
           "XDG_DATA_HOME": f"{srv}/data", "HOME": home}, open(path, "w"))
PY
  trap 'srv_cleanup; cleanup' EXIT
  srv hc server start >>"$LOG" 2>&1 || fail "the server's core didn't start"
  python3 - "$SRV_STATE" "$REPO/bin/herdr-chat-host" "$NODE" "$FAKE/fake-pi.mjs" "$SRV_PI_LOG" "$1" "$BASE/fake-tui.sh" "${2:-}" <<'PY'
import json, sys
state, host, node, pi, log, scenario, tui, empty = sys.argv[1:]
if not empty: json.dump({"host": host, "node": node, "release": "checkout"}, open(f"{state}/config.json", "w"), indent=1)
json.dump({"pi": {"command": pi, "tui": [tui]}, "env": {"FAKE_PI_SPEED": "2", "FAKE_PI_SCENARIO": scenario, "FAKE_PI_LOG": log}}, open(f"{state}/settings.json", "w"), indent=1)
PY
}
