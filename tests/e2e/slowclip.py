"""A slow clipboard image on X11 (the test box): owns CLIPBOARD with a PNG, as a large
screenshot does, and hands it to the chat's host (`xclip ... -o`, the XCLIP_OUT
property) only DELAY seconds after it asks. The app's own read on the paste key gets
it at once. Writes READY once it owns the clipboard; exits when another owner takes it.

    python3 slowclip.py PNG DELAY READY
"""
import select
import sys
import time

from Xlib import X, Xatom, display
from Xlib.protocol import event

png = open(sys.argv[1], "rb").read()
delay = float(sys.argv[2])
d = display.Display()
w = d.screen().root.create_window(0, 0, 1, 1, 0, X.CopyFromParent)
CLIP, TARGETS, PNG = (d.intern_atom(n) for n in ("CLIPBOARD", "TARGETS", "image/png"))
w.set_selection_owner(CLIP, X.CurrentTime)
d.flush()
open(sys.argv[3], "w").close()


def answer(r, ok=True):
    prop = (r.property or r.target) if ok else X.NONE
    if ok and r.target == TARGETS:
        r.requestor.change_property(prop, Xatom.ATOM, 32, [TARGETS, PNG])
    elif ok:
        r.requestor.change_property(prop, PNG, 8, png)
    r.requestor.send_event(event.SelectionNotify(time=r.time, requestor=r.requestor, selection=r.selection, target=r.target, property=prop))
    d.flush()


later = []  # [(when, request)]
while True:
    now = time.time()
    for item in [x for x in later if x[0] <= now]:
        later.remove(item)
        answer(item[1])
    if not d.pending_events():
        select.select([d], [], [], max(0, min([x[0] for x in later], default=now + 1) - now))
    while d.pending_events():
        e = d.next_event()
        if e.type == X.SelectionClear:
            sys.exit(0)
        if e.type != X.SelectionRequest:
            continue
        host = e.property and d.get_atom_name(e.property) == "XCLIP_OUT"
        if e.target == PNG and host:
            later.append((time.time() + delay, e))
        else:
            answer(e, e.target in (TARGETS, PNG))
