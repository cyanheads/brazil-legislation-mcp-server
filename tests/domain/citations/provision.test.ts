/** @fileoverview Canonical matching for printed and Senado provision addresses. */
import { expect, it } from 'vitest';
import { parseProvision } from '@/domain/citations/provision.js';

it('canonicalizes printed and Senado inciso dialects', () => {
  const expected = { address: 'Art. 26, § 1º, II', key: '/article:26/paragraph:1/inciso:2' };
  expect(parseProvision('Art. 26, § 1, Inciso 2')).toMatchObject(expected);
  expect(parseProvision('Art. 26, § 1º, II')).toMatchObject(expected);
});

it('keeps inserted suffixes and each component of an annex-scoped address', () => {
  expect(parseProvision('Anexo II, Art. 05º-A, § 02º-B, Inciso 4-A, alínea c, item 12')).toEqual({
    scope: 'ANEXO II',
    address: 'ANEXO II, Art. 5º-A, § 2º-B, IV-A, alínea c, item 12',
    key: 'ANEXO II/article:5-A/paragraph:2-B/inciso:4-A/alinea:c/item:12',
    components: [
      { kind: 'article', value: '5-A' },
      { kind: 'paragraph', value: '2-B' },
      { kind: 'inciso', value: '4-A' },
      { kind: 'alinea', value: 'c' },
      { kind: 'item', value: '12' },
    ],
  });
});

it('separates ADCT from main text and distinguishes caput from parágrafo único', () => {
  expect(parseProvision('Art. 1º, caput do ADCT')?.key).toBe('ADCT/article:1/caput:');
  expect(parseProvision('Art. 1º, caput')?.key).toBe('/article:1/caput:');
  expect(parseProvision('Art. 1º, parágrafo único')?.key).toBe('/article:1/paragraph:unique');
});

it.each(['Disposições gerais da lei', 'Art. 26, IIX', 'Art. 26, II, § 1º', 'Art. 26, II e III'])(
  'does not accept an incomplete or noncanonical address %s',
  (address) => expect(parseProvision(address)).toBeUndefined(),
);
