/** @fileoverview Conservative, reversible Portuguese plural rules for folded search keys. */

/**
 * The suffix order and exceptions derive from the plural step of Orengo and Huyck's RSLP
 * ("A Stemming Algorithm for the Portuguese Language", 2001), as configured in Apache Lucene:
 * https://github.com/apache/lucene/blob/main/lucene/analysis/common/src/resources/org/apache/lucene/analysis/pt/portuguese.rslp
 * Apache Lucene, Copyright 2001-2025 The Apache Software Foundation, Apache-2.0.
 * This product includes software developed at The Apache Software Foundation (https://www.apache.org/).
 * These adapted rules abstain on folded collisions and suffixes with uncertain reverse inflections.
 */
const rules = [
  { plural: 'ns', singular: 'm', minimumStem: 2 },
  { plural: 'oes', singular: 'ao', minimumStem: 1, stemEnding: /[cs]$/u },
  { plural: 'ais', singular: 'al', minimumStem: 1 },
  { plural: 'eis', singular: 'el', minimumStem: 2 },
  { plural: 'ois', singular: 'ol', minimumStem: 2 },
  { plural: 'is', singular: 'il', minimumStem: 2 },
  { plural: 'res', singular: 'r', minimumStem: 3 },
  { plural: 's', singular: '', minimumStem: 3, stemEnding: /(?:[ae]|[^a]o)$/u },
] as const;

/** Veto the folded keys in both directions, including keys that erase accents from exceptions. */
const exceptions = new Set([
  'alias',
  'pires',
  'lapis',
  'cais',
  'mais',
  'mas',
  'menos',
  'ferias',
  'fezes',
  'pesames',
  'crucis',
  'gas',
  'atras',
  'moises',
  'atraves',
  'conves',
  'es',
  'pais',
  'paises',
  'apos',
  'ambas',
  'ambos',
  'messias',
  'depois',
  'pois',
  'dois',
  'leis',
  'biquinis',
  'arvores',
  'maes',
  'bem',
  'bens',
  'com',
  'sem',
]);

type Rule = (typeof rules)[number];

function replaceSuffix(word: string, from: string, to: string, rule: Rule) {
  if (!word.endsWith(from)) return;
  const stem = word.slice(0, word.length - from.length);
  if (stem.length < rule.minimumStem || ('stemEnding' in rule && !rule.stemEnding.test(stem)))
    return;
  const candidate = stem + to;
  return exceptions.has(candidate) ? undefined : candidate;
}

function singularOf(word: string) {
  for (const rule of rules) {
    const candidate = replaceSuffix(word, rule.plural, rule.singular, rule);
    if (candidate) return candidate;
  }
  return;
}

/** Return a single supported number counterpart, leaving uncertain or ambiguous forms literal. */
export function portugueseNumberVariant(word: string) {
  if (!/^[a-z]+$/u.test(word) || exceptions.has(word)) return;
  const isPlural = word.endsWith('s');
  const base = isPlural ? singularOf(word) : word;
  if (!base) return;
  let plural: string | undefined;
  for (const rule of rules) {
    const candidate = replaceSuffix(base, rule.singular, rule.plural, rule);
    if (!candidate || singularOf(candidate) !== base) continue;
    if (plural !== undefined && plural !== candidate) return;
    plural = candidate;
  }
  if (isPlural) return plural === word ? base : undefined;
  return plural;
}
