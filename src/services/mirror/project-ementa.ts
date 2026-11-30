/** @fileoverview Projects source-faithful ementa excerpts for search result rows. */
import type { NormSummary } from '../senado/types.js';

/** Search row projection. Omission preserves ordinary ementas and abbreviates STF rulings. */
export type EmentaMode = 'full' | 'snippet';

/** Take a 32-word span of the original text around a folded FTS match, or its opening. */
export function projectEmenta(
  row: NormSummary,
  mode: EmentaMode | undefined,
  matchWord?: number,
): NormSummary {
  const original = row.ementa;
  if (mode === 'full' || (mode === undefined && !row.stf_ruling) || original === undefined)
    return row;
  const words = Array.from(original.matchAll(/\S+/gu));
  const length = 32;
  if (words.length <= length) return row;
  // Folding removes mark-only words, so only surviving original words advance the FTS position.
  const matched =
    matchWord === undefined ? undefined : words.filter(([word]) => /\P{M}/u.test(word))[matchWord];
  const matchIndex = matched ? words.indexOf(matched) : 0;
  const start = Math.min(Math.max(0, matchIndex - 12), words.length - length);
  const end = start + length;
  const span = original.slice(words[start]?.index, words[end]?.index).trimEnd();
  return {
    ...row,
    ementa: `${start ? '… ' : ''}${span}${end < words.length ? ' …' : ''}`,
  };
}
