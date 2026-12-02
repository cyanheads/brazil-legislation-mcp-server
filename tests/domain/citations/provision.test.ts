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

it('keeps a bare Roman numeral distinct from an explicit alínea', () => {
  expect(parseProvision('Art. 4º, c')?.key).toBe('/article:4/inciso:100');
  expect(parseProvision('Art. 4º, d')?.key).toBe('/article:4/inciso:500');
  expect(parseProvision('Art. 4º, m')?.key).toBe('/article:4/inciso:1000');
  expect(parseProvision('Art. 4º, c)')?.key).toBe('/article:4/alinea:c');
  expect(parseProvision('Art. 4º, II, c')?.key).toBe('/article:4/inciso:2/alinea:c');
});

it.each(['Art. 11, § 4, apenas o Caput', 'Art. 11, § 4, caput'])(
  'normalizes the terminal paragraph caput in %s',
  (label) => expect(parseProvision(label)?.address).toBe('Art. 11, § 4º, caput'),
);

it('rejects descendants after an explicitly caput-only qualifier', () => {
  expect(parseProvision('Art. 11, § 4, apenas o Caput, II')).toBeUndefined();
});

it('keeps numeric incisos and items distinct after formatting', () => {
  const inciso = parseProvision('Art. 4º, Inciso 4000-A, alínea a');
  expect(inciso).toMatchObject({
    address: 'Art. 4º, Inciso 4000-A, alínea a',
    key: '/article:4/inciso:4000-A/alinea:a',
  });
  expect(parseProvision(inciso?.address ?? '')).toEqual(inciso);
  expect(parseProvision('Art. 4º, item 4000')).toMatchObject({
    address: 'Art. 4º, item 4000',
    key: '/article:4/item:4000',
  });
  expect(parseProvision('Art. 4º, Inciso 0')?.address).toBe('Art. 4º, Inciso 0');
  expect(parseProvision('Art. 4º, Inciso 4000-A and 4001')).toBeUndefined();
});

it.each([
  ['Art. 4º, II, b', 'Art. 4º, II, alínea b', '/article:4/inciso:2/alinea:b'],
  [
    'Art. 62, § 1º, I, d',
    'Art. 62, § 1º, I, alínea d',
    '/article:62/paragraph:1/inciso:1/alinea:d',
  ],
  ['Art. 102, I, l', 'Art. 102, I, alínea l', '/article:102/inciso:1/alinea:l'],
  ['Art. 482, alínea c', 'Art. 482, alínea c', '/article:482/alinea:c'],
  [
    'Art. 12, § 3º, I, a, 1',
    'Art. 12, § 3º, I, alínea a, item 1',
    '/article:12/paragraph:3/inciso:1/alinea:a/item:1',
  ],
  ['Art. 5º, i', 'Art. 5º, I', '/article:5/inciso:1'],
])('reads the bare alínea letter in %s', (input, address, key) =>
  expect(parseProvision(input)).toMatchObject({ address, key }),
);

it.each(['Disposições gerais da lei', 'Art. 26, IIX', 'Art. 26, II, § 1º', 'Art. 26, II e III'])(
  'does not accept an incomplete or noncanonical address %s',
  (address) => expect(parseProvision(address)).toBeUndefined(),
);

it.each([
  ['Art. 1.052.', 'Art. 1052', '/article:1052'],
  ['Art. 1.052-A, § 1º, II', 'Art. 1052-A, § 1º, II', '/article:1052-A/paragraph:1/inciso:2'],
  ['Article 1.052.001', 'Art. 1052001', '/article:1052001'],
])('normalizes the grouped article in %s', (input, address, key) =>
  expect(parseProvision(input)).toMatchObject({ address, key }),
);

it.each(['Art. 1.05', 'Art. 1.0522', 'Art. 1052.123', 'Art. 1..052', 'Art. 1.052.02'])(
  'rejects malformed grouped articles in %s',
  (input) => expect(parseProvision(input)).toBeUndefined(),
);
