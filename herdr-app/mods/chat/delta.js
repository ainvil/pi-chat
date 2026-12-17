// A streaming item as a delta (protocol.md "Deltas"): what changed since the item the store holds.
// The host's copy is host/delta.ts (applyDelta): keep the two the same.
export function applyDelta(old, d) {
  const { d: _d, textAppend, blocksFrom, blockAppend, unset, blocks, ...rest } = d;
  const it = { ...old, ...rest };
  if (textAppend !== undefined) it.text = (old.text ?? "") + textAppend;
  if (blocksFrom !== undefined) {
    const kept = (old.blocks ?? []).slice(0, blocksFrom);
    if (blockAppend !== undefined) kept.push({ type: "markdown", text: old.blocks[blocksFrom].text + blockAppend });
    it.blocks = kept.concat(blocks ?? []);
  } else if (blocks !== undefined) it.blocks = blocks; // the client had no blocks to keep
  for (const k of unset ?? []) delete it[k];
  return it;
}
