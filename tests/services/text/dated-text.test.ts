/** tests/services/text/dated-text.test.ts — Replay Normas.leg.br trees at the fetch boundary. */
import { afterEach, expect, it, vi } from 'vitest';
import type { NormRecord } from '@/services/senado/types.js';
import { readText } from '@/services/text/text-service.js';

const urn = 'urn:lex:br:federal:lei:2018-08-14;13709';
const signed = '2018-08-14';
const record: NormRecord = {
  id: '27457334',
  urn,
  type: 'LEI-n',
  number: '13709',
  date_signed: signed,
  name: 'Lei nº 13.709 de 14/08/2018',
  type_name: 'Lei Numerada',
  nicknames: [],
  stf_ruling: false,
  catalogo: [],
  classes: [],
  indexacao: [],
  publications: [],
  provision_references: [],
  relations: [],
  observed_at: '2026-12-27T00:00:00Z',
};
const document = {
  legislationIdentifier: urn,
  legislationDate: signed,
  inLanguage: 'pt',
  license: 'https://creativecommons.org/licenses/by/4.0/',
};
const signal = new AbortController().signal;

function part(type: string, workExample: object, hasPart?: object) {
  return {
    legislationType: {
      '@id': `https://normas.leg.br/tipo-de-dispositivo/?urn=urn:lex:br:federal:tipo.dispositivo:${type}`,
    },
    workExample,
    hasPart,
  };
}
function version(legislationDate: string, text?: string, name?: string, end?: string) {
  return {
    legislationDate,
    text,
    name,
    ...(end && { temporalCoverage: `${legislationDate}/${end}` }),
  };
}
function article(name: string, children: object, date = signed) {
  return part('artigo', version(date, undefined, name), children);
}
function serve(hasPart: object) {
  vi.stubGlobal('fetch', () => Response.json({ ...document, hasPart }));
}
function read(as_of: string, ...articles: string[]) {
  return readText(record, { as_of, articles }, signal);
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const mp = '2018-12-27';
const conversion = '2019-07-08';
const art = 'Art. 55-A.';
const suppression = {
  ...version(conversion, '(Suprimido)'),
  legislationType: 'Suppression_Version',
  publisherNote: 'Suprimido pela conversão',
};
const first = article(
  art,
  part('caput', [version(mp, 'Fica criada.', undefined, '2019-07-07'), suppression]),
  mp,
);
const replacement = article(
  art,
  [
    part('caput', [
      version(conversion, 'Lei.', undefined, '2022-06-12'),
      {
        ...version('2022-06-13', 'Autarquia de natureza especial.', undefined, '2022-10-24'),
        legislationConsolidates: { name: 'Medida Provisória nº 1.124 de 13/06/2022' },
      },
      version('2022-10-25', 'Nova redação.'),
    ]),
    part('paragrafo', version(conversion, 'Primeiro.', '§ 1º')),
    part('paragrafo', version('2022-10-25', 'Segundo.', '§ 2º')),
  ],
  conversion,
);

it.each([
  [first, replacement],
  [replacement, first],
])('pools conversion instances in either order', async (a, b) => {
  serve(part('articulacao', version(signed), part('capitulo', version(signed), [a, b])));
  expect(await read('2018-12-26', art)).toMatchObject({ selections: [{ status: 'not_found' }] });
  expect(await read('2019-07-07', art)).toMatchObject({
    selections: [
      {
        status: 'found',
        valid_from: mp,
        valid_to: '2019-07-07',
        markdown: 'Art. 55-A. Fica criada.',
      },
    ],
  });
  expect(await read(conversion, art)).toMatchObject({
    selections: [
      { status: 'found', valid_from: conversion, markdown: 'Art. 55-A. Lei.\n\n§ 1º Primeiro.' },
    ],
  });
  expect(await read('2022-08-01', art, 'Art. 55-A, caput', 'Art. 55-A, § 2º')).toMatchObject({
    selections: [
      {
        status: 'found',
        valid_from: '2022-06-13',
        valid_to: '2022-10-24',
        amended_by: { name: 'Medida Provisória nº 1.124 de 13/06/2022' },
        descendants: [{ address: 'Art. 55-A, § 1º', valid_from: conversion }],
        markdown: 'Art. 55-A. Autarquia de natureza especial.\n\n§ 1º Primeiro.',
      },
      { status: 'found', markdown: 'Art. 55-A. Autarquia de natureza especial.' },
      { status: 'not_found' },
    ],
  });
});

it('keeps the suppression interval and publisher note without treating suppression as wording', async () => {
  serve(first);
  expect(await read(conversion, art)).toMatchObject({
    selections: [{ status: 'not_found', note: 'Suprimido pela conversão', valid_from: conversion }],
  });
});

it('selects a restored inciso and the last same-day version with independent nested labels', async () => {
  const restored = '2020-09-17';
  const child = part(
    'inciso',
    [
      version(mp, 'Antes.', 'II –', '2020-09-16'),
      version(restored, 'Primeira versão.', 'II –', restored),
      {
        ...version(restored, '24 meses.', 'II –'),
        publisherNote: 'Redação restaurada pela perda de eficácia',
      },
    ],
    part(
      'alinea',
      version(restored, 'Participação.', 'a)'),
      part('item', version('2021-01-01', 'Item.', '1.')),
    ),
  );
  serve(article('Art. 65.', part('caput', version(signed, 'Vigência.'), child)));
  expect(await read(restored, 'Art. 65, inciso 2')).toMatchObject({
    selections: [
      {
        valid_from: restored,
        note: 'Redação restaurada pela perda de eficácia',
        markdown: 'II – 24 meses.\n\na) Participação.',
      },
    ],
  });
  expect(await read('2021-01-01', 'Art. 65, II, a), item 1', 'Art. 65, caput')).toMatchObject({
    selections: [{ status: 'found', markdown: '1. Item.' }, { markdown: 'Art. 65. Vigência.' }],
  });
});

it('resolves renamed and reinserted paragraphs by their dated labels', async () => {
  const paragraph = part('paragrafo', [
    version(signed, 'Antes.', 'Parágrafo único.', '2019-07-07'),
    version(conversion, 'Renumerado.', '§ 1º', '2020-01-01'),
    { ...version('2020-01-02', 'Restabelecido.'), legislationType: 'Reinsertion_Version' },
  ]);
  serve(article('Art. 1º', [part('caput', version(signed, 'Caput.')), paragraph]));
  const addresses = ['Art. 1, Parágrafo único', 'Art. 1, § 1'];
  expect(await read(signed, ...addresses)).toMatchObject({
    selections: [{ status: 'found' }, { status: 'not_found' }],
  });
  expect(await read('2020-01-02', ...addresses)).toMatchObject({
    selections: [{ status: 'not_found' }, { status: 'found', markdown: '§ 1º Restabelecido.' }],
  });
});

it('keeps article quotations inside the amending article, apart from the host law and ADCT', async () => {
  const quoted = article('Art. 7º', part('caput', version(signed, 'Alterado.')));
  const text =
    'Altera a <span xlink:href="urn:lex:br:federal:lei:2014-04-23;12965">Lei nº 12.965</span>.';
  serve([
    article('Art. 7º', part('caput', version(signed, 'Original.'))),
    article(
      'Art. 60.',
      part('caput', version(signed, text), part('bloco.de.alteracao', version(signed), quoted)),
    ),
  ]);
  expect(await read(signed, 'Art. 7', 'Art. 60', 'ADCT, Art. 7')).toMatchObject({
    selections: [
      { markdown: 'Art. 7º Original.' },
      {
        markdown:
          'Art. 60. Altera a [Lei nº 12.965](<https://normas.leg.br/?urn=urn%3Alex%3Abr%3Afederal%3Alei%3A2014-04-23%3B12965>).\n\n> Art. 7º\n\n> Alterado.',
      },
      { status: 'not_found' },
    ],
  });
});

it.each([
  { legislationIdentifier: `${urn}0` },
  { legislationDate: '2018-08-13' },
  { inLanguage: 'en' },
  {
    hasPart: {
      ...article(art, part('caput', version(signed, 'Bad.'))),
      legislationIdentifier: `${urn}0!art55-1`,
    },
  },
  {
    hasPart: article(
      art,
      part('caput', {
        ...version(signed, 'Bad.'),
        legislationIdentifier: `${urn}@2019-01-01!art55-1_cpt`,
      }),
    ),
  },
  {
    hasPart: article(
      art,
      part('caput', { ...version(signed, 'Bad.'), legislationConsolidates: { '@id': 'invalid' } }),
    ),
  },
  { license: 'unknown' },
  {
    hasPart: article(
      art,
      part('caput', { ...version(signed, 'Bad.'), temporalCoverage: '2018-08-14/2018-02-29' }),
    ),
  },
  {
    hasPart: article(
      art,
      part('caput', { ...version(signed, 'Bad.'), temporalCoverage: '2018-08-14/2018-08-13' }),
    ),
  },
  {
    hasPart: article(
      art,
      part('caput', { ...version(signed, 'Bad.'), temporalCoverage: '2018-08-15/2018-08-16' }),
    ),
  },
  {
    hasPart: article(
      art,
      part('caput', {
        ...version(signed, 'Bad.'),
        legislationConsolidates: { '@id': 'https://example.com/' },
      }),
    ),
  },
])('rejects a mismatched or malformed record %j', async (overrides) => {
  vi.stubGlobal('fetch', () => Response.json({ ...document, ...overrides }));
  await expect(read(signed, art)).rejects.toMatchObject({
    data: { reason: 'upstream_response_invalid', source: 'normas_leg' },
  });
});

it('skips the request without a Senado URN', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const { urn: _, ...withoutUrn } = record;
  expect(await readText(withoutUrn, { as_of: signed, articles: [art] }, signal)).toMatchObject({
    kind: 'unavailable',
    notices: expect.arrayContaining([expect.stringContaining('URN')]),
  });
  expect(fetch).not.toHaveBeenCalled();
});

it('checks every redirect before following it', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.redirect('https://normas.leg.br/new'))
    .mockResolvedValueOnce(Response.redirect('https://example.com/'));
  vi.stubGlobal('fetch', fetch);
  await expect(read(signed, art)).rejects.toMatchObject({
    data: { reason: 'upstream_redirect_rejected' },
  });
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('propagates caller cancellation to the active request', async () => {
  const controller = new AbortController();
  const started = Promise.withResolvers<void>();
  const fetch = vi.fn(
    (_url: URL, init: RequestInit) =>
      new Promise<Response>((_, reject) => {
        init.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
        started.resolve();
      }),
  );
  vi.stubGlobal('fetch', fetch);
  const pending = readText(record, { as_of: signed, articles: [art] }, controller.signal);
  await started.promise;
  controller.abort();
  await expect(pending).rejects.toBe(controller.signal.reason);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('reads through the end of a multi-megabyte record', async () => {
  const hasPart = [
    part('ementa', version(signed, 'x'.repeat(6_000_000))),
    article(art, part('caput', version(signed, 'Final.'))),
  ];
  serve(hasPart);
  expect(await read(signed, art)).toMatchObject({
    selections: [{ markdown: 'Art. 55-A. Final.' }],
  });
});

it('uses Brasília civil time at the midnight boundary', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2024-01-02T02:59:59Z'));
  serve(first);
  await expect(read('2024-01-02', art)).rejects.toMatchObject({
    data: { reason: 'invalid_as_of' },
  });
  vi.setSystemTime(new Date('2024-01-02T03:00:00Z'));
  expect(await read('2024-01-02', art)).toMatchObject({ kind: 'selected' });
});

it('shares a total timeout across transient failures and the final body read', async () => {
  const abort = new AbortController();
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) =>
    ms === 20_000 ? abort.signal : signal,
  );
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(new Response(null, { status: 502 }))
    .mockImplementationOnce(
      () =>
        new Response(
          new ReadableStream({
            pull(controller) {
              abort.abort(new DOMException('Read timed out', 'TimeoutError'));
              controller.error(abort.signal.reason);
            },
          }),
        ),
    );
  vi.stubGlobal('fetch', fetch);
  await expect(read(signed, art)).rejects.toMatchObject({
    data: { reason: 'upstream_timeout', attempts: 3, source: 'normas_leg' },
  });
  expect(fetch).toHaveBeenCalledTimes(3);
});

vi.mock('node:timers/promises', () => ({ setTimeout: async () => {} }));
