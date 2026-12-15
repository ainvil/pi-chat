// Devin cites files in its replies as <ref_file file="..." /> and <ref_snippet file="..." lines="..." />: shown as
// Markdown links, so the chat doesn't draw the raw tag. The angle brackets keep a path with spaces in one piece.
// A reply streams in chunks, and a chunk may end inside a tag: that part is held until the tag closes (or the
// block ends, when it shows as it came).
import type { TextFilter } from "../acp/mapper.ts";

const REF_TAG = /<ref_(?:file|snippet)\s+([^>]*?)\/?>/g;

function rewrite(text: string): string {
  return text.replace(REF_TAG, (tag, attrs: string) => {
    const file = /file="([^"]*)"/.exec(attrs)?.[1];
    if (!file) return tag;
    const lines = /lines="([^"]*)"/.exec(attrs)?.[1];
    return `[${file.slice(file.lastIndexOf("/") + 1)}${lines ? `:${lines}` : ""}](<${file}>)`;
  });
}

/** Where a ref tag the text ends in the middle of begins (`…<ref_file file="/a`, `…<ref_`), or -1. */
function openTag(text: string): number {
  const i = text.lastIndexOf("<");
  if (i < 0) return -1;
  const tail = text.slice(i);
  if (tail.includes(">")) return -1;
  return /^<ref_(?:file|snippet)\b/.test(tail) || "<ref_file".startsWith(tail) || "<ref_snippet".startsWith(tail) ? i : -1;
}

/** One reply's filter: what can show now, holding back a tag cut by the chunk's end. */
export function refLinks(): TextFilter {
  let held = "";
  return {
    push(chunk) {
      const text = held + chunk;
      const at = openTag(text);
      held = at < 0 ? "" : text.slice(at);
      return rewrite(at < 0 ? text : text.slice(0, at));
    },
    flush() {
      const rest = held;
      held = "";
      return rest;
    },
  };
}
