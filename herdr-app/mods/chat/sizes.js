// The chat's text size, line height and column width: the person's, from this
// computer's settings.json (README "Configuration"), one set for every chat.
//
// The code writes its sizes as they are with 14 px text on a 22 px line:
// textPx() scales a font size (or an icon, or a width estimated from text),
// boxPx() the height of a box that holds text, to a whole px, and space.js the
// gaps. They are read as a view draws, so a change reaches every size.

const DRAWN_FOR = { text: 14, line: 22 };
const DEFAULT_TEXT = 15, DEFAULT_COLUMN = 720;
const LINE_PER_TEXT = 1.6; // the line height without a setting of its own: 24 px at 15 px

/**
 * The sizes that settings.json asks for, and the keys in it that can't be used (`ignored`):
 * a value that isn't a number, or is out of range, leaves the default.
 */
export function parseSizes(settings) {
  const ignored = [];
  const pick = (key, min, max, fallback) => {
    const v = settings?.[key];
    if (v === undefined) return fallback;
    if (typeof v === "number" && v >= min && v <= max) return v;
    ignored.push(`${key} (a number from ${min} to ${max})`);
    return fallback;
  };
  const textSize = pick("textSize", 10, 24, DEFAULT_TEXT);
  const lineHeight = Math.round(pick("lineHeight", textSize, 3 * textSize, LINE_PER_TEXT * textSize));
  return { sizes: { textSize, lineHeight, columnWidth: pick("columnWidth", 400, 2000, DEFAULT_COLUMN) }, ignored };
}

let current = parseSizes({}).sizes;

/** The sizes now. Another object once they changed. */
export const sizes = () => current;

export function setSizes(next) {
  if (Object.keys(next).some((k) => next[k] !== current[k])) current = next;
}

export const textPx = (n) => (n * current.textSize) / DRAWN_FOR.text;
export const boxPx = (n) => Math.round(textPx(n));
export const gapPx = (n) => Math.round((n * current.lineHeight) / DRAWN_FOR.line);

/** A line of code, and of a tool's output. The selection finds the line under the pointer by them (selection.js). */
export const codeLineH = () => boxPx(19);
export const outLineH = () => boxPx(18);
