#!/bin/sh
# The fake pi, for a host that must not pass on the token of its terminal (host/resume.ts).
[ -z "$OSC7577_TOKEN" ] || { echo "Pi got the token" >&2; exit 9; }
exec "$(dirname "$0")/fake-pi.mjs" "$@"
