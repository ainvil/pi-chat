"""Press keys in one process only: `keys.py PID SPEC...`, SPEC = macOS virtual
keycode, optionally `:cmd,shift,ctrl,alt`, or a key name (`enter`, `esc`,
`backslash`, `up`, `down`, `tab`), or `text:<text>`, typed with the keys of
the Mac's keyboard layout. The events go to that process (CGEventPostToPid),
not to the focused app, so the person's own window never receives them and the
pointer never moves. Needs pyobjc (Quartz)."""
import ctypes
import sys
import time

import Quartz

FLAGS = {
    "cmd": Quartz.kCGEventFlagMaskCommand,
    "shift": Quartz.kCGEventFlagMaskShift,
    "ctrl": Quartz.kCGEventFlagMaskControl,
    "alt": Quartz.kCGEventFlagMaskAlternate,
}

# The US layout's keys, for a character that layout_keys() doesn't have.
LETTERS = dict(zip("asdfhgzxcv bqweryt123465=97-80]ou[ip lj'k;\\,/nm.", range(51)))
LETTERS[" "] = 49
LETTERS["`"] = 50
SHIFTED = {"~": "`", "?": "/", "_": "-", ":": ";", "!": "1", "@": "2", "#": "3", "$": "4", "%": "5", "^": "6",
           "&": "7", "*": "8", "(": "9", ")": "0", "+": "=", "{": "[", "}": "]", "|": "\\", '"': "'", "<": ",", ">": "."}
NAMES = {"enter": 36, "esc": 53, "backslash": 42, "tab": 48, "backspace": 51,
         "up": 126, "down": 125, "left": 123, "right": 124, "slash": 44, "space": 49}


def layout_keys():
    """The key that types each character on the Mac's current layout, as a spec: on a Swiss German
    one "/" is "26:shift", and y and z swap. Herdr reads a key by the same layout."""
    ptr, u16, u32, size = ctypes.c_void_p, ctypes.c_uint16, ctypes.c_uint32, ctypes.c_ulong
    carbon = ctypes.CDLL("/System/Library/Frameworks/Carbon.framework/Carbon")
    foundation = ctypes.CDLL("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation")
    carbon.TISCopyCurrentKeyboardLayoutInputSource.restype = ptr
    carbon.TISGetInputSourceProperty.argtypes, carbon.TISGetInputSourceProperty.restype = [ptr, ptr], ptr
    carbon.LMGetKbdType.restype = ctypes.c_uint8
    carbon.UCKeyTranslate.argtypes = [ptr, u16, u16, u32, u32, u32, ctypes.POINTER(u32), size, ctypes.POINTER(size), ctypes.POINTER(u16)]
    foundation.CFDataGetBytePtr.argtypes, foundation.CFDataGetBytePtr.restype = [ptr], ptr
    data = carbon.TISGetInputSourceProperty(carbon.TISCopyCurrentKeyboardLayoutInputSource(), ptr.in_dll(carbon, "kTISPropertyUnicodeKeyLayoutData"))
    if not data:
        raise OSError("macOS gives no data for this layout")
    layout, keyboard = foundation.CFDataGetBytePtr(data), carbon.LMGetKbdType()
    keys = {}
    for state, mods in (0, ""), (2, "shift"), (8, "alt"), (10, "shift,alt"):  # UCKeyTranslate's bits: 2 shift, 8 option
        for code in range(51):
            dead, length, chars = u32(), size(), (u16 * 4)()
            carbon.UCKeyTranslate(layout, code, 0, state, keyboard, 0, dead, 4, length, chars)
            if length.value == 1 and not dead.value:  # (a dead key, such as ^ on some layouts, types nothing alone)
                keys.setdefault(chr(chars[0]), f"{code}:{mods}")
    return keys


def specs(argv):
    keys = {}
    if any(spec.startswith("text:") for spec in argv):
        try:
            keys = layout_keys()
        except (OSError, AttributeError, ValueError) as e:
            print(f"keys.py: can't read the keyboard layout, so this types as on a US one: {e}", file=sys.stderr)
    for spec in argv:
        if spec.startswith("text:"):
            for ch in spec[5:]:
                if ch in keys:
                    yield keys[ch]
                elif ch in SHIFTED:
                    yield f"{LETTERS[SHIFTED[ch]]}:shift"
                elif ch.isupper():
                    yield f"{LETTERS[ch.lower()]}:shift"
                else:
                    yield str(LETTERS[ch])
        elif spec.split(":")[0] in NAMES:
            name, _, mods = spec.partition(":")
            yield f"{NAMES[name]}:{mods}"
        else:
            yield spec


pid = int(sys.argv[1])
for spec in specs(sys.argv[2:]):
    code, _, mods = spec.partition(":")
    flags = 0
    for mod in filter(None, mods.split(",")):
        flags |= FLAGS[mod]
    for down in (True, False):
        event = Quartz.CGEventCreateKeyboardEvent(None, int(code), down)
        Quartz.CGEventSetFlags(event, flags)
        Quartz.CGEventPostToPid(pid, event)
        time.sleep(0.03)
    time.sleep(0.12)
