# The platform's input, in one place: macOS (the host) or Linux (the test box,
# tests/box). Sourced by lib.sh and dev-ctl.sh; needs E2E (this folder), PY (a
# python3, with pyobjc's Quartz on macOS) and APP_PID (when a function runs).
#
#   keys SPEC...       keys.py's specs: macOS posts them to the app's process (keys.py),
#                      Linux types them on the box's display (x11input.py spec, XTest)
#   click X Y          Linux: a left click at window pt X, Y on the box's display. macOS refuses:
#                      the app takes no mouse event posted to its process
#   drag X0 Y0 X1 Y1   Linux: a drag with the left button, as click. macOS refuses, as click
#   wheel X0:X1 Y DY   one real wheel step up at row Y. macOS: DY pt at the first point of
#                      X0..X1 no other window covers (it moves your pointer for a moment,
#                      so flows run it only with E2E_WHEEL=1). Linux: one notch at X0 on the
#                      box's own pointer (DY is ignored: X11 wheels have notches, not pixels)
#   resize W H         the app's window to W x H pt. macOS: System Events does it, which the
#                      person has to allow (or it fails). Linux: on the box's display
#   PK                 the modifier the app's own keys use here, as a keys.py modifier:
#                      macOS's ⌘ (cmd), Ctrl elsewhere (ctrl)
OS=$(uname -s)
if [ "$OS" = Darwin ]; then
  PK=cmd
  keys() { "$PY" "$E2E/keys.py" "$APP_PID" "$@"; }
  click() { echo "click: the app takes no synthetic mouse events on macOS; use the test box (tests/box)" >&2; return 2; }
  drag() { click; }
  wheel() { "$PY" "$E2E/wheel.py" "$APP_PID" "$@"; }
  resize() { osascript -e "tell application \"System Events\" to tell (first process whose unix id is $APP_PID) to set size of window 1 to {$1, $2}" >/dev/null 2>&1; }
else
  PK=ctrl
  keys() { python3 "$E2E/x11input.py" spec "$@"; }
  click() { python3 "$E2E/x11input.py" click "$1" "$2"; }
  drag() { python3 "$E2E/x11input.py" drag "$@"; }
  wheel() { python3 "$E2E/x11input.py" scroll "${1%%:*}" "$2" 1; }
  resize() { python3 "$E2E/x11input.py" resize "$1" "$2"; }
fi
