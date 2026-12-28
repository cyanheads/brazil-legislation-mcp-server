/** @fileoverview Compiles the public Portuguese-search grammar to a bound FTS5 expression. */
import { invalidParams } from '@cyanheads/mcp-ts-core/errors';
import { foldSearchText } from './fold-search-text.js';
import { portugueseNumberVariant } from './portuguese-number-variant.js';

/** Compile tokens and operators without exposing raw FTS5 syntax. */
export function compileSearchQuery(query: string, numberVariants = true) {
  const wordCharacters = /[\p{L}\p{N}\p{Co}]+/gu;
  const normalized = query.replace(/[“”„‟«»]/gu, '"').replace(/(?<!\S)[‐‑‒–—―−﹣－](?=\S)/gu, '-');
  const tokens = normalized.matchAll(/-?"[^"]*"|[^\s"]+|"/gu);
  const alternatives: string[] = [];
  const expansions = new Set<string>();
  let included: string[] = [];
  let excluded: string[] = [];
  let previousEnd = 0;
  let pending: 'AND' | 'NOT' | undefined;
  let usedNot = false;
  // Older tokens without an expression can continue only when tokenization is unchanged.
  let reinterpreted = normalized !== query;
  const invalid = () =>
    invalidParams('Invalid legislation search query.', { reason: 'invalid_query' });
  const finishAlternative = () => {
    if (included.length === 0) throw invalid();
    const positive = included.join(' AND ');
    alternatives.push(
      excluded.length > 0 ? `(${positive}) NOT (${excluded.join(' OR ')})` : positive,
    );
    included = [];
    excluded = [];
  };

  for (const match of tokens) {
    const [token] = match;
    if (match.index !== 0 && match.index === previousEnd) throw invalid();
    previousEnd = match.index + token.length;
    if (token === 'OR') {
      if (pending) throw invalid();
      finishAlternative();
      continue;
    }
    if (token === 'AND' || token === 'NOT') {
      if (
        pending === 'NOT' ||
        (token === 'AND' && (pending || (!included.length && !excluded.length)))
      )
        throw invalid();
      pending = token;
      reinterpreted = true;
      if (token === 'NOT') usedNot = true;
      continue;
    }
    const words = foldSearchText(token).match(wordCharacters) ?? [];
    const negate = pending === 'NOT';
    if ((negate && token.startsWith('-')) || (pending && !words.length)) throw invalid();
    pending = undefined;
    if (token.startsWith('"') || token.startsWith('-"')) {
      if (!words.length) throw invalid();
      const phrase = `"${words.join(' ')}"`;
      if (negate || token.startsWith('-')) excluded.push(phrase);
      else included.push(phrase);
    } else if (negate || (token.startsWith('-') && words.length > 0)) {
      if (!/^-?[\p{L}\p{N}\p{M}\p{Co}]+$/u.test(token) || words.length !== 1) throw invalid();
      excluded.push(`"${words[0]}"`);
    } else if (token.includes('*')) {
      if (!/^[\p{L}\p{N}\p{M}\p{Co}]+\*$/u.test(token) || words.length !== 1) throw invalid();
      included.push(`"${words[0]}"*`);
    } else {
      for (const word of words) {
        const variant = numberVariants ? portugueseNumberVariant(word) : undefined;
        if (variant) {
          // Stable term order across either form keeps FTS relevance and snippets consistent.
          const pair = [word, variant].sort();
          expansions.add(pair.join(' / '));
          included.push(`(${pair.map((term) => `"${term}"`).join(' OR ')})`);
        } else included.push(`"${word}"`);
      }
    }
  }
  if (pending) throw invalid();
  const noWords = alternatives.length === 0 && included.length === 0 && excluded.length === 0;
  if (!noWords) finishAlternative();
  return {
    match: noWords ? '""' : alternatives.join(' OR '),
    expansions: [...expansions],
    usedNot,
    noWords,
    reinterpreted,
  };
}
