/** @fileoverview Resolves history filter spellings without changing source labels. */
import type { VocabularyEntry } from '../../services/senado/reference.js';

function fold(label: string) {
  return label.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

/** Prefer an exact label, then require a unique match across vocabulary and recorded spellings. */
export function resolveChangeLabels(
  requested: string[],
  vocabulary: VocabularyEntry[],
  observed: Iterable<string>,
) {
  const exact = new Set([...vocabulary.map((entry) => entry.label), ...observed]);
  const folded = Map.groupBy(exact, fold);
  const resolved: string[] = [];
  for (const label of requested) {
    if (exact.has(label)) {
      resolved.push(label);
      continue;
    }
    const trimmed = label.trim();
    if (exact.has(trimmed)) {
      resolved.push(trimmed);
      continue;
    }
    const candidates = folded.get(fold(trimmed)) ?? [];
    const [match] = candidates;
    if (candidates.length !== 1 || match === undefined)
      return { valid: false as const, label, candidates };
    resolved.push(match);
  }
  return { valid: true as const, labels: resolved };
}
