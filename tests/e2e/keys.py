"""Press keys in one process only: `keys.py PID SPEC...`. A SPEC is a key name
(`enter`, `esc`, `shift`, `backslash`, `up`, `down`, `tab`…) or one character,
either optionally with `:cmd,shift,ctrl,alt`, or `text:<text>`. A character is
the one the key gives on the Mac's current layout, as Herdr reads it: `a:cmd`
is ⌘A on a French layout too, where A sits where a US layout has Q. Text is
typed with the layout's keys; a character no key gives is sent as itself.
The events go to that process (CGEventPostToPid), not to the focused app, so
the person's own window never receives them and the pointer never moves.
Needs pyobjc (Quartz)."""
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
# Keys that give no character, by their macOS virtual keycode: the same on every layout.
NAMES = {"enter": 36, "esc": 53, "tab": 48, "backspace": 51, "shift": 56,
         "up": 126, "down": 125, "left": 123, "right": 124}
CHARS = {"backslash": "\\", "slash": "/", "space": " "}
# UCKeyTranslate's modifier bits: 1 command, 2 shift, 8 option.
CMD, SHIFT, OPTION = 1, 2, 8


def translator():
    """A function from a keycode and UCKeyTranslate's modifier bits to the character that the
    key gives on the Mac's current layout ("" for none, or for a dead key, such as ^ on some
    layouts, which gives nothing alone)."""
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

    def char(code, state):
        dead, length, chars = u32(), size(), (u16 * 4)()
        carbon.UCKeyTranslate(layout, code, 0, state, keyboard, 0, dead, 4, length, chars)
        return chr(chars[0]) if length.value == 1 and not dead.value else ""
    return char


def table(char, states):
    """Each character the keys give with one of `states` (UCKeyTranslate's bits, and keys.py's
    modifiers to press for them), as a spec; the first state and the lowest keycode win."""
    keys = {}
    for state, mods in states:
        for code in range(51):  # the keys that give characters: keypad and named keys come later
            c = char(code, state)
            if c:
                keys.setdefault(c, f"{code}:{mods}")
    return keys


class Layout:
    """The Mac's current layout, read once, at the first spec that needs it."""

    def __init__(self):
        self.char = self._text = self._plain = self._cmd = None

    def read(self):
        if self.char is None:
            try:
                self.char = translator()
            except (OSError, AttributeError, ValueError) as e:
                print(f"keys.py: can't read the keyboard layout, so text is sent as characters: {e}", file=sys.stderr)
                self.char = lambda code, state: ""
        return self.char

    def text(self):
        """The key, and Shift or Option, that types each character."""
        if self._text is None:
            self._text = table(self.read(), ((0, ""), (SHIFT, "shift"), (OPTION, "alt"), (SHIFT | OPTION, "shift,alt")))
        return self._text

    def shortcut(self, ch, cmd):
        """The keycode of the key that Herdr reads as `ch` in a shortcut. With ⌘ held, it reads
        the character a key gives with ⌘ (on a Dvorak - QWERTY ⌘ layout, ⌘ moves the
        letters). Without ⌘, it reads the key's own character, and the ⌘ one on a layout
        whose keys give no Latin letters, such as a Russian one."""
        char = self.read()
        if self._plain is None:
            self._plain, self._cmd = table(char, ((0, ""),)), table(char, ((CMD, ""),))
        spec = (self._cmd.get(ch) if cmd else None) or self._plain.get(ch) or self._cmd.get(ch)
        if spec is None:
            sys.exit(f"keys.py: no key gives {ch!r} on this keyboard layout")
        return int(spec.split(":")[0])


def key_event(code, down, flags=0, text=None):
    event = Quartz.CGEventCreateKeyboardEvent(None, code, down)
    Quartz.CGEventSetFlags(event, flags)
    if text is not None:
        # A character no key gives: the event carries it, and Herdr types the event's text.
        Quartz.CGEventKeyboardSetUnicodeString(event, len(text.encode("utf-16-le")) // 2, text)
    return event


def presses(argv, layout):
    """Each spec as a press: (keycode, modifiers, text or None)."""
    for spec in argv:
        if spec.startswith("text:"):
            for ch in spec[5:]:
                if ch in layout.text():
                    code, _, mods = layout.text()[ch].partition(":")
                    yield int(code), mods, None
                else:
                    yield 0, "", ch
            continue
        name, _, mods = spec.partition(":")
        name = CHARS.get(name, name)
        if name == "shift":  # a Shift press has Shift held, as the flows prime the app's bindings with it
            yield NAMES[name], "shift", None
        elif name in NAMES:
            yield NAMES[name], mods, None
        elif len(name) == 1:
            yield layout.shortcut(name, "cmd" in mods.split(",")), mods, None
        else:
            sys.exit(f"keys.py: unknown key {name!r} (a key name, one character, or text:…)")


pid = int(sys.argv[1])
for code, mods, text in presses(sys.argv[2:], Layout()):
    flags = 0
    for mod in filter(None, mods.split(",")):
        flags |= FLAGS[mod]
    for down in (True, False):
        Quartz.CGEventPostToPid(pid, key_event(code, down, flags, text))
        time.sleep(0.03)
    time.sleep(0.12)
