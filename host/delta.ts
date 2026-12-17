// Streaming items as deltas (protocol.md "Deltas"): a client that said `deltas: true` in its hello gets,
// for an assistant or thinking item it already has and that is still streaming, only what changed,
// instead of the whole item (text and blocks, highlighted lines included) on every flush.
// The mod applies them with its own copy of applyDelta (herdr-app/mods/chat/delta.js): keep the two the same.

export type Delta = {
  id: string;
  kind: string;
  d: 1;
  /** `text` grew: what was appended. */
  textAppend?: string;
  /** `blocks` kept its first `blocksFrom` entries; `blocks` here is the rest. */
  blocksFrom?: number;
  /** The markdown block at `blocksFrom` grew: what was appended to its text (`blocks` then starts after it). */
  blockAppend?: string;
  /** Fields that changed (new value), `text` and `blocks` only when not covered above. */
  [key: string]: unknown;
  unset?: string[];
};

/** Items worth sending as deltas: the ones whose text grows. */
export const deltaKind = (it: { kind: string; streaming?: boolean }): boolean =>
  (it.kind === "assistant" || it.kind === "thinking") && it.streaming === true;

const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);

/** What turns `prev` (as the client has it) into `next`. */
export function makeDelta(prev: Record<string, any>, next: Record<string, any>): Delta {
  const d: Delta = { id: next.id, kind: next.kind, d: 1 };
  for (const k of Object.keys(next)) {
    if (k === "id" || k === "kind") continue;
    const a = prev[k], b = next[k];
    if (k === "text" && typeof a === "string" && typeof b === "string" && a.length > 0 && b.startsWith(a)) {
      if (b.length > a.length) d.textAppend = b.slice(a.length);
    } else if (k === "blocks" && Array.isArray(a) && Array.isArray(b)) {
      let i = 0;
      while (i < a.length && i < b.length && same(a[i], b[i])) i++;
      if (i < a.length || i < b.length) {
        d.blocksFrom = i;
        // The open prose at the end grows with the answer (only fences split it): send what it gained.
        const x = a[i], y = b[i];
        if (i === a.length - 1 && x?.type === "markdown" && y?.type === "markdown" && Object.keys(x).length === 2 && Object.keys(y).length === 2
          && typeof x.text === "string" && typeof y.text === "string" && y.text.startsWith(x.text)) {
          d.blockAppend = y.text.slice(x.text.length);
          d.blocks = b.slice(i + 1);
        } else d.blocks = b.slice(i);
      }
    } else if (!same(a, b)) d[k] = b;
  }
  const gone = Object.keys(prev).filter((k) => !(k in next));
  if (gone.length) d.unset = gone;
  return d;
}

/** The item a client holds after `d`. */
export function applyDelta(old: Record<string, any>, d: Record<string, any>): Record<string, any> {
  const { d: _d, textAppend, blocksFrom, blockAppend, unset, blocks, ...rest } = d;
  const it: Record<string, any> = { ...old, ...rest };
  if (textAppend !== undefined) it.text = (old.text ?? "") + textAppend;
  if (blocksFrom !== undefined) {
    const kept = (old.blocks ?? []).slice(0, blocksFrom);
    if (blockAppend !== undefined) kept.push({ type: "markdown", text: old.blocks[blocksFrom].text + blockAppend });
    it.blocks = kept.concat(blocks ?? []);
  } else if (blocks !== undefined) it.blocks = blocks; // the client had no blocks to keep
  for (const k of unset ?? []) delete it[k];
  return it;
}
