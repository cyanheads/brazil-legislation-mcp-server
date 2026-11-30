/** @fileoverview Normalizes text and literal search terms with the same index rules. */

/** Fold diacritics, casing, and whitespace for the legislation index. */
export function foldSearchText(value: string): string {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim().replace(/\s+/gu, ' ');
}
