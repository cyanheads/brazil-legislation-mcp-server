/** @fileoverview Canonical matching for printed and Senado provision addresses. */
import { expect, it } from 'vitest';
import { parseProvision } from '@/domain/citations/provision.js';
import { parseRequest } from '@/domain/citations/resolve.js';
import { cpuPerCallMicros, expectLinearGrowth, fill } from '../../helpers/cpu-timing.js';

it('keeps standalone annexes and rejects intervening prose', () => {
  expect(parseProvision('Anexo 1 ')?.key).toBe('/annex:1');
  expect(parseProvision('Anexo 1, Art. 337, § 3')?.key).toBe('ANEXO 1/article:337/paragraph:3');
  expect(parseProvision('Anexo 1 texto Art. 337')).toBeUndefined();
  expect(parseProvision('Anexo 1Art. 337')).toBeUndefined();
  expect(parseProvision('CF Art. 337')).toBeUndefined();
});

it.each([
  ['art. 5º CF/1988', 'CF/1988', 'Art. 5º'],
  ['CF, art. 5º, CC', 'CF', 'Art. 5º, CC'],
  ['ADCT, art. 5º, CC', 'ADCT', 'Art. 5º, CC'],
  ['LGPD, § 2º do art. 7º', 'LGPD', 'Art. 7º, § 2º'],
  ['art. 5º, inc. X, CF', 'CF', 'Art. 5º, X'],
  ['art. 5º, alínea “c”, LGPD', 'LGPD', 'Art. 5º, alínea c'],
  ['Anexo II, Art. 2, LGPD', 'LGPD', 'ANEXO II, Art. 2º'],
])('separates the nickname and complete address of %s', (input, nickname, address) => {
  expect(parseRequest(input, false)).toMatchObject({
    parsed: { kind: 'nickname', nickname },
    provisionAddress: { address },
  });
});

it.each([
  'alínea “b” do inc. II do art. 4º',
  'Art. 4º, inc. II, alínea “b”',
  'Art. 4º, inc. II, alínea ‘b’',
  "Art. 4º, inc. II, alínea 'b'",
  'Art. 4º, inc. II, alínea "b"',
])('reads %s as a complete address', (input) => {
  expect(parseProvision(input)?.address).toBe('Art. 4º, II, alínea b');
});

it.each([
  'alínea "b” do inciso II do art. 4º',
  'alínea b inciso II do art. 4º',
  '§ 2º do inciso I',
  'caput do § 2º',
])('rejects %s', (input) => {
  expect(parseProvision(input)).toBeUndefined();
});

it.each([
  ['Anexo 1 Art. 337, § 3 ', 'ANEXO 1, Art. 337, § 3º'],
  ['Anexo 1 Art. 644, Parágrafo Único ', 'ANEXO 1, Art. 644, Parágrafo único'],
  ['Anexo 1 Art. 645, § 1, apenas o Caput  ', 'ANEXO 1, Art. 645, § 1º, caput'],
  ['Anexo 1 Art. 645, § 1, Inciso 2 ', 'ANEXO 1, Art. 645, § 1º, II'],
  ['Anexo 1 Art. 46, caput ', 'ANEXO 1, Art. 46, caput'],
  ['Anexo 2 Art. 2 ', 'ANEXO 2, Art. 2º'],
  ['Anexo  II\nArtigo 5-A', 'ANEXO II, Art. 5º-A'],
  ['Annex A Article 4', 'ANEXO A, Art. 4º'],
  ['Anexo Art. 4', 'ANEXO, Art. 4º'],
])('round-trips the scoped key of %s', (label, address) => {
  const parsed = parseProvision(label);
  expect(parsed?.address).toBe(address);
  expect(parsed?.key).toBe(parseProvision(address)?.key);
});

it('canonicalizes printed and Senado inciso dialects', () => {
  const expected = { address: 'Art. 26, § 1º, II', key: '/article:26/paragraph:1/inciso:2' };
  expect(parseProvision('Art. 26, § 1, Inciso 2')).toMatchObject(expected);
  expect(parseProvision('Art. 26, § 1º, II')).toMatchObject(expected);
});

it('keeps inserted suffixes and each component of an annex-scoped address', () => {
  expect(parseProvision('Anexo II, Art. 05º-A, § 02º-B, Inciso 4-A, alínea c, item 12')).toEqual({
    scope: 'ANEXO II',
    address: 'ANEXO II, Art. 5º-A, § 2º-B, IV-A, alínea c, item 12',
    key: 'ANEXO 2/article:5-A/paragraph:2-B/inciso:4-A/alinea:c/item:12',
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
  expect(parseProvision('Art. 12, § 4, Inciso 2, apenas o Caput, Alínea a')).toBeUndefined();
});

/** Senado caput-only labels below an inciso or alínea (CF/1988 and CTB detail). */
it.each([
  [
    'Art. 12, § 4, Inciso 2, apenas o Caput  ',
    'Art. 12, § 4º, II, caput',
    '/article:12/paragraph:4/inciso:2/caput:',
  ],
  [
    'Art. 212-A, caput, Inciso 2, apenas o Caput  ',
    'Art. 212-A, II, caput',
    '/article:212-A/inciso:2/caput:',
  ],
  [
    'Art. 231, caput, Inciso 2, Alínea c, apenas o Caput  ',
    'Art. 231, II, alínea c, caput',
    '/article:231/inciso:2/alinea:c/caput:',
  ],
])('keeps the caput-only qualifier below an inciso or alínea in %s', (label, address, key) => {
  expect(parseProvision(label)).toMatchObject({ address, key, caputOnly: true });
  const reparsed = parseProvision(address);
  expect(reparsed?.key).toBe(key);
  expect(reparsed).not.toHaveProperty('caputOnly');
});

/** Senado penalty and infraction labels (Código Penal, ECA, CTB and Lei 7.716/1989 detail). */
it.each([
  ['Art. 180, Pena/Penalidade  ', 'Art. 180, pena', '/article:180/penalty:'],
  ['Art. 154-A, Pena  ', 'Art. 154-A, pena', '/article:154-A/penalty:'],
  ['Art. 146-A, caput, Pena/Penalidade  ', 'Art. 146-A, pena', '/article:146-A/penalty:'],
  ['Art. 2-A, caput, Pena  ', 'Art. 2º-A, pena', '/article:2-A/penalty:'],
  ['Art. 140, § 3, Pena  ', 'Art. 140, § 3º, pena', '/article:140/paragraph:3/penalty:'],
  [
    'Art. 121, § 2-D, Pena/Penalidade  ',
    'Art. 121, § 2º-D, pena',
    '/article:121/paragraph:2-D/penalty:',
  ],
  [
    'Art. 146-A, Parágrafo Único, Pena/Penalidade  ',
    'Art. 146-A, Parágrafo único, pena',
    '/article:146-A/paragraph:unique/penalty:',
  ],
  ['Art. 165-C, Penalidade', 'Art. 165-C, pena', '/article:165-C/penalty:'],
  ['Art. 165-C, Infração  ', 'Art. 165-C, infração', '/article:165-C/infraction:'],
])('places the penalty or infraction line %s under its owner', (label, address, key) => {
  const provision = parseProvision(label);
  expect(provision).toMatchObject({ address, key });
  expect(parseProvision(provision?.address ?? '')?.key).toBe(key);
});

/** Lei 14.599/2023 records `Infração`, `caput` and `Pena/Penalidade` of CTB Art. 165-C as three items. */
it('keeps penalty, infraction, caput and article keys distinct', () => {
  const keys = [
    'Art. 241-A',
    'Art. 241-A, caput ',
    'Art. 241-A, Pena/Penalidade  ',
    'Art. 165-C, Infração  ',
    'Art. 165-C, Pena/Penalidade  ',
  ].map((label) => parseProvision(label)?.key);
  expect(keys).toEqual([
    '/article:241-A',
    '/article:241-A/caput:',
    '/article:241-A/penalty:',
    '/article:165-C/infraction:',
    '/article:165-C/penalty:',
  ]);
});

it.each([
  'Art. 180, Pena, § 1',
  'Art. 180, Pena, Pena',
  'Art. 165-C, Infração, Pena',
  'Art. 180, apenas o Caput, Pena',
])('rejects a component after the closing line in %s', (label) =>
  expect(parseProvision(label)).toBeUndefined(),
);

it.each([
  ['Art. 5º - caput', '/article:5/caput:'],
  ['Art. 5º-caput', '/article:5/caput:'],
  ['Art. 5º – Caput', '/article:5/caput:'],
  ['Art. 180 - Pena', '/article:180/penalty:'],
  ['Art. 1º-A - caput', '/article:1-A/caput:'],
  ['Art. 165-C-Infração', '/article:165-C/infraction:'],
  ['Art. 129, § 9º - Pena', '/article:129/paragraph:9/penalty:'],
  ['Art. 5º, II - caput', '/article:5/inciso:2/caput:'],
  ['Art. 55-A, § 1º - Pena', '/article:55-A/paragraph:1/penalty:'],
  ['Art. 1-A, II - caput', '/article:1-A/inciso:2/caput:'],
  ['Art. 5º, II, a - caput', '/article:5/inciso:2/alinea:a/caput:'],
  ['Art. 5º, I, a - item 2', '/article:5/inciso:1/alinea:a/item:2'],
  ['Art. 121, § 2º, I, a - pena', '/article:121/paragraph:2/inciso:1/alinea:a/penalty:'],
  ['Art. 121, § 2º, I, a ‑ Infração', '/article:121/paragraph:2/inciso:1/alinea:a/infraction:'],
])('reads the component word after a hyphen in %s, never a suffix', (input, key) =>
  expect(parseProvision(input)?.key).toBe(key),
);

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

it.each([
  ['Art. 359-M', 'Art. 359-M', '/article:359-M'],
  ['Art. 359-MA', 'Art. 359-MA', '/article:359-MA'],
  ['Art. 55 - a', 'Art. 55-A', '/article:55-A'],
])('keeps the single-suffix article in %s', (input, address, key) =>
  expect(parseProvision(input)).toMatchObject({ address, key }),
);

/** Senado relation labels for the articles Lei nº 15.402/2026 inserted into the Código Penal. */
it.each([
  ['Art. 359-M-A, caput ', 'Art. 359-M-A, caput', '/article:359-M-A/caput:'],
  ['Art. 359-M-B, caput ', 'Art. 359-M-B, caput', '/article:359-M-B/caput:'],
  ['Art. 359-M-A', 'Art. 359-M-A', '/article:359-M-A'],
  ['art. 359-m-b', 'Art. 359-M-B', '/article:359-M-B'],
  ['Art. 359-M – A', 'Art. 359-M-A', '/article:359-M-A'],
  ['Art. 359-M-A, § 1º, II', 'Art. 359-M-A, § 1º, II', '/article:359-M-A/paragraph:1/inciso:2'],
  ['Art. 1º-A-B', 'Art. 1º-A-B', '/article:1-A-B'],
  ['Art. 1.052-A-B', 'Art. 1052-A-B', '/article:1052-A-B'],
])('keeps every suffix of the chained article in %s', (input, address, key) => {
  const provision = parseProvision(input);
  expect(provision).toMatchObject({ address, key });
  expect(parseProvision(provision?.address ?? '')?.key).toBe(key);
});

it('keeps a chained article distinct from its base article and its siblings', () => {
  const keys = ['Art. 359-M', 'Art. 359-M-A', 'Art. 359-M-B'].map(
    (label) => parseProvision(label)?.key,
  );
  expect(keys).toEqual(['/article:359-M', '/article:359-M-A', '/article:359-M-B']);
});

it.each([
  ['399211, ANEXO, Art. 337', { kind: 'id', id: '399211' }, 'ANEXO/article:337'],
  ['399211, Annex I Article 337', { kind: 'id', id: '399211' }, 'ANEXO 1/article:337'],
  [
    'Schedule A Art. 5 do Código Penal',
    { kind: 'nickname', nickname: 'Código Penal' },
    'ANEXO A/article:5',
  ],
  ['527942, Art. 359-M-A', { kind: 'id', id: '527942' }, '/article:359-M-A'],
  [
    'Decreto-Lei 2.848/1940, art. 359-m-b',
    { kind: 'citation', type: 'DEL', number: '2848', years: [1940] },
    '/article:359-M-B',
  ],
  [
    'Art. 359-M-A do Código Penal',
    { kind: 'nickname', nickname: 'Código Penal' },
    '/article:359-M-A',
  ],
])('separates the provision from the norm in %s', (selector, parsed, key) => {
  expect(parseRequest(selector, true)).toMatchObject({ parsed, provisionAddress: { key } });
});

/**
 * Caller-sized selectors that reach the article grammar, built to a requested length, each with the
 * base of its 64× growth span. Bun's regex engine drops to a slower linear mode once a suffix chain
 * passes about 55,000 links (110k characters of `-A`), so chain shapes span 1k to 64k and get an
 * absolute bound at 80k; the other shapes span 5k to 320k.
 */
const selectorShapes: [string, (characters: number) => string, number][] = [
  ['an annex number without a delimiter', (n) => `Anexo ${fill('1', n)}!\ny`, 5_000],
  ['an annex with whitespace before an article', (n) => `Anexo I${fill('  \r\n', n)}Art. 5`, 5_000],
  ['a long digit run', (n) => `Art. ${fill('1', n)}-A`, 5_000],
  ['a suffix chain that fails at its end', (n) => `Art. 1${fill('-A', n)}!`, 1_000],
  ['spaced chain links ending in a digit', (n) => `Art. 1${fill(' - a', n)}1`, 1_000],
  ['one suffix running into a digit', (n) => `Art. 1-${fill('a', n)}1`, 5_000],
  ['dashes without letters', (n) => `Art. 1${fill(' -', n)}`, 5_000],
  ['one long line ending in a break', (n) => `Art. 1-A${fill('§1 x', n)}\ny`, 5_000],
  ['line breaks throughout', (n) => `Art. 1${fill('  \r\n', n)}-A`, 5_000],
  ['a suffix chain ending in a component word', (n) => `Art. 1${fill('-A', n)} - pena`, 1_000],
  ['suffix links that begin like component words', (n) => `Art. 1${fill('-penax', n)}!`, 1_000],
  ['repeated hyphenated component words', (n) => `Art. 1${fill(' - caput', n)}`, 5_000],
  ['a penalty word before a long space run', (n) => `Art. 1, pena${fill(' ', n)}/x`, 5_000],
  ['a bare alínea before a long space run', (n) => `Art. 1, I, a${fill(' ', n)}- x`, 5_000],
];

it.each([
  ['repeated caputs', ', caput'],
  ['spaced suffix chain', ' - a'],
  ['opening quotes', '“'],
  ['line break at the end', '§1 x'],
  ['line breaks throughout', '  \r\n'],
  ['overlapping connectors', ' de '],
  ['unclosed ordinal date', '1'],
])('scans a leading address with %s in linear time', { timeout: 0 }, (_name, unit) => {
  expectLinear((characters) => {
    const input = `Art. 5º${fill(unit, characters)}!\ny`;
    return cpuPerCallMicros(() => parseRequest(input, false));
  }, 5_000);
});

/** Every shape is also held to 1 µs of CPU per character on an 80k-character selector. */
function expectLinear(time: (characters: number) => number, base: number) {
  expectLinearGrowth(time, base);
  expect(time(80_000), 'CPU µs per call at 80000 characters').toBeLessThan(80_000);
}

it.each(selectorShapes)(
  'parses a provision with %s in time linear in its length',
  { timeout: 0 },
  (_shape, build, base) =>
    expectLinear((characters) => {
      const input = build(characters);
      return cpuPerCallMicros(() => parseProvision(input));
    }, base),
);

it.each(selectorShapes)(
  'parses a citation whose provision has %s in time linear in its length',
  { timeout: 0 },
  (_shape, build, base) => {
    expectLinear((characters) => {
      const selector = `527942, ${build(characters)}`;
      return cpuPerCallMicros(() => parseRequest(selector, true));
    }, base);
  },
);
