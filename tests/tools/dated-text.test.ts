/** tests/tools/dated-text.test.ts — Version selection and evidence on both MCP result surfaces. */
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, expect, it, vi } from 'vitest';
import { getText } from '@/mcp-server/tools/definitions/get-text.tool.js';
import { textRequestSchema } from '@/services/text/text-service.js';
import { cpuPerCallMicros, expectLinearGrowth, fill } from '../helpers/cpu-timing.js';

const norm = '552282';
const urn = 'urn:lex:br:federal:lei:2002-01-10;10406';
const publication = 'https://legis.senado.leg.br/norma/552282/publicacao/34620807';
const note =
  'As alterações produzem efeitos em 30/8/2024, com exceção ao acréscimo do § 2º ao art. 406, que produz efeitos em 1/7/2024.';
const detail = {
  id: norm,
  identificacao: {
    tipo: 'LEI-n',
    descricao: 'Lei Numerada',
    numero: '10406',
    norma: 'LEI-10406-2002-01-10',
    normaNome: 'Lei nº 10.406 de 10/01/2002',
    dataassinatura: '10/01/2002',
    urlDocumento: `https://normas.leg.br/?urn=${urn}`,
  },
  publicacoes: {
    publicacao: {
      id: '34609989',
      idBinario: '34620807',
      tipo: 'ATMVACD',
      dispositivo: 'Compilação',
      temTexto: 'S',
      dataAtualizacao: '2024-06-28T12:00:00Z',
    },
  },
  vides: {
    vide: {
      codnormaposterior: '38672088',
      nomeNormaPosterior: 'Lei nº 14.905 de 28/06/2024',
      datAssinatura: '28/06/2024',
      datapub: '01/07/2024',
      comentario: 'Declaração de Alteração Permanente',
      nota: note,
      itens: { item: { dispositivo: 'Art. 406, caput', comentario: 'Alteração' } },
    },
  },
};

let clockMs = performance.now();
function serve(version: () => Response, record: object = detail) {
  vi.spyOn(performance, 'now').mockImplementation(() => (clockMs += 250));
  const fetch = vi.fn((url: URL) => {
    if (
      url.href === `https://legis.senado.leg.br/dadosabertos/legislacao/${norm}.json` ||
      url.href === 'https://legis.senado.leg.br/dadosabertos/legislacao/LEI/10406/2002.json'
    )
      return Response.json(
        { DetalheDocumento: { documentos: { documento: record } } },
        { headers: { 'Cache-Control': 'no-store' } },
      );
    if (url.href === publication)
      return new Response(
        '<html><body><html xmlns:o="urn:schemas-microsoft-com:office:office"><body><p>Art. 406. Texto consolidado.</p></body></html></body></html>',
      );
    if (url.host === 'normas.leg.br') return version();
    return new Response(null, { status: 418 });
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function both(input: Parameters<typeof getText.handler>[0]) {
  const result = await runToolContract(getText, input);
  expect(result.isError).not.toBe(true);
  const [block] = result.content;
  if (block?.type !== 'text') throw new Error('Expected text content.');
  expect(JSON.parse(block.text)).toEqual(JSON.parse(JSON.stringify(result.structuredContent)));
  return result.structuredContent;
}

it('uses the Câmara record date and publication-first comparison for ordinary reads', async () => {
  const fetch = serve(() => new Response(null, { status: 418 }));
  expect(await both({ norm, articles: ['Art. 406'] })).toMatchObject({
    source: 'camara_compilation',
    source_date: '2024-06-28',
    selections: [
      {
        status: 'found',
        markdown: 'Art. 406. Texto consolidado.',
        later_changes: [{ id: '38672088', date: '2024-07-01' }],
      },
    ],
  });
  expect(fetch.mock.calls.map(([url]) => url.host)).not.toContain('normas.leg.br');
});

const as_of = '2024-06-28';
const amendedBy = {
  name: 'Lei nº 14.905 de 28/06/2024',
  '@id':
    'https://normas.leg.br/?urn=urn:lex:br:federal:lei:2024-06-28;14905@2024-06-28!art2_cpt_alt1_art406_cpt',
};
const document = {
  legislationIdentifier: urn,
  inLanguage: 'pt',
  legislationDate: '2002-01-10',
  license: 'https://creativecommons.org/licenses/by/4.0/',
  hasPart: {
    legislationType: 'Artigo',
    workExample: { name: 'Art. 406.', legislationDate: '2002-01-10' },
    hasPart: {
      legislationType: 'Caput',
      workExample: [
        {
          legislationDate: '2002-01-10',
          temporalCoverage: '2002-01-10/2024-06-27',
          text: 'Quando os juros moratórios não forem convencionados.',
        },
        {
          legislationDate: as_of,
          legislationConsolidates: amendedBy,
          text: 'Quando não forem convencionados.',
        },
      ],
    },
  },
};

it('preserves distinct article and caput publisher notes on a reinstated provision', async () => {
  const legislationDate = '2020-11-26';
  const articleNote = 'Reincluído com nova redação por Ato do Presidente do Congresso Nacional.';
  const caputNote =
    'Reincluído (indiretamente) pela reinclusão de dispositivo hierarquicamente superior';
  serve(() =>
    Response.json({
      ...document,
      hasPart: {
        legislationType: 'Artigo',
        workExample: { name: 'Art. 1.463.', legislationDate, publisherNote: articleNote },
        hasPart: {
          legislationType: 'Caput',
          workExample: { legislationDate, publisherNote: caputNote, text: 'Não se fará o penhor.' },
        },
      },
    }),
  );
  expect(
    await both({ norm, as_of: legislationDate, articles: ['Art. 1463, caput'] }),
  ).toMatchObject({
    selections: [{ status: 'found', note: `${articleNote}\n\n${caputNote}` }],
  });
});

it('compares by signature on the date of the amendment and carries its commencement exception', async () => {
  const fetch = serve(() => Response.json(document));
  const result = await both({ norm, articles: ['Art. 406'], as_of });
  expect(result).toMatchObject({
    source: 'normas_leg',
    source_date: as_of,
    source_date_basis: 'as_of',
    requested_version: 'as_of',
    served_version: 'as_of',
    served_language: 'pt',
    acts_after_source: { status: 'known', acts: [] },
    selections: [
      {
        status: 'found',
        valid_from: as_of,
        markdown: 'Art. 406. Quando não forem convencionados.',
        amended_by: { name: amendedBy.name, url: amendedBy['@id'] },
        relation_notes: [note],
        later_changes: [],
      },
    ],
  });
  expect(result).toMatchObject({
    notices: expect.arrayContaining([expect.stringContaining('CC BY 4.0')]),
  });
  expect(fetch.mock.calls.map(([url]) => url.href)).not.toContain(publication);
});

it('selects the inclusive last day using an inline provision and dates the later act by signature', async () => {
  serve(() => Response.json(document));
  expect(
    await both({ norm: 'Art. 406 da Lei 10.406/2002', as_of: '2024-06-27', language: 'pt' }),
  ).toMatchObject({
    source: 'normas_leg',
    selections: [
      {
        status: 'found',
        markdown: 'Art. 406. Quando os juros moratórios não forem convencionados.',
        valid_from: '2002-01-10',
        valid_to: '2024-06-27',
        later_changes: [
          { id: '38672088', date: '2024-06-28', date_basis: 'signature', relation_note: note },
        ],
      },
    ],
    acts_after_source: { status: 'known', total: 0, other_act_count: 0 },
  });
});

it('uses a single record per call and retains selection order and overflow', async () => {
  const fetch = serve(() => Response.json(document));
  const articles = ['Art. 7', 'Art. 406, caput', '???', ...Array<string>(7).fill('Art. 406')];
  const result = getText.output.parse(
    await both({
      norm,
      as_of,
      articles: [...articles, 'Art. 2', 'Art. 3'],
      acts_limit: 201,
      acts_offset: 99,
    }),
  );
  expect(result.selections?.map((row) => row.input)).toEqual(articles);
  expect(result.selections?.map((row) => row.status)).toEqual([
    'not_found',
    'found',
    'not_found',
    ...Array<string>(7).fill('found'),
  ]);
  expect(result.remaining_articles).toEqual(['Art. 2', 'Art. 3']);
  expect(result.acts_after_source).toMatchObject({ total: 0, acts: [] });
  expect(result.notices).toContainEqual(expect.stringContaining('200'));
  const calls = fetch.mock.calls.filter(([url]) => url.origin === 'https://normas.leg.br');
  expect(calls).toHaveLength(1);
  expect(calls[0]?.[0].pathname).toBe('/api/public/normas');
  expect(calls[0]?.[0].searchParams.get('urn')).toBe(urn);
  expect(calls[0]?.[0].searchParams.get('tipo_documento')).toBe('maior-detalhe');
});

it.each(['', '  '])('ignores a blank as_of %j', async (blank) => {
  serve(() => new Response(null, { status: 418 }));
  expect(await both({ norm, as_of: blank, articles: ['Art. 406'] })).toMatchObject({
    source: 'camara_compilation',
  });
});

it.each([
  { version: 'consolidated' },
  { version: 'as_published' },
  { publication_id: '34609989' },
  { sections: ['id'], articles: undefined },
  { include_superseded: true },
  { include_superseded: false },
  { language: 'en' },
  { language: 'fr' },
  { articles: undefined },
  { as_of: '2002-01-09' },
  { as_of: '9999-12-31' },
] as const)('rejects incompatible dated selections %j', async (options) => {
  const fetch = serve(() => Response.json(document));
  const extras: Record<string, unknown> = options;
  const result = await runToolContract(getText, { norm, articles: ['Art. 406'], as_of, ...extras });
  expect(result.isError).toBe(true);
  expect(result.structuredContent).toMatchObject({
    error: { code: JsonRpcErrorCode.InvalidParams, data: { reason: 'invalid_as_of' } },
  });
  expect(result.content).toContainEqual(
    expect.objectContaining({ text: expect.stringContaining('Use as_of') }),
  );
  expect(fetch.mock.calls.map(([url]) => url.host)).not.toContain('normas.leg.br');
});

it.each(['2024-02-30', '2024-06', '2024-06-28T00:00:00Z'])(
  'requires an ISO calendar date for %s',
  async (value) => {
    const fetch = serve(() => Response.json(document));
    expect(
      (await runToolContract(getText, { norm, articles: ['Art. 406'], as_of: value })).isError,
    ).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
  },
);

it.each([200, 404])(
  'never substitutes another edition for missing history (HTTP %i)',
  async (status) => {
    const fetch = serve(() => Response.json({ ...document, hasPart: undefined }, { status }));
    const result = await both({ norm, articles: ['Art. 406'], as_of });
    expect(result).toMatchObject({
      kind: 'unavailable',
      requested_version: 'as_of',
      reason: 'version_history_unavailable',
      alternatives: [{ publication_id: '34609989' }],
      notices: expect.arrayContaining([expect.stringContaining('include_superseded')]),
    });
    expect(fetch.mock.calls.map(([url]) => url.href)).not.toContain(publication);
  },
);

it('returns rate-limit recovery for a throttled version request', async () => {
  serve(() => new Response(null, { status: 429, headers: { 'retry-after': '90' } }));
  const result = await runToolContract(getText, { norm, as_of, articles: ['Art. 406'] });
  expect(result.isError).toBe(true);
  expect(result.structuredContent).toMatchObject({
    error: {
      code: JsonRpcErrorCode.RateLimited,
      data: { reason: 'upstream_rate_limited', source: 'normas_leg' },
    },
  });
  expect(result.content).toContainEqual(
    expect.objectContaining({ text: expect.stringContaining('rate-limiting') }),
  );
});

it('pages dated acts by signature with publication fallback and preserves child evidence', async () => {
  const { datAssinatura: _, ...undated } = detail.vides.vide;
  const earlier = {
    ...undated,
    codnormaposterior: '10',
    datAssinatura: '20/06/2024',
    datapub: '04/07/2024',
  };
  const later = { ...undated, codnormaposterior: '11', datapub: '02/07/2024' };
  const child = {
    legislationType: 'Parágrafo',
    workExample: {
      name: '§ 2º',
      legislationDate: as_of,
      text: 'Metodologia.',
      legislationConsolidates: amendedBy,
      publisherNote: 'Incluído.',
    },
  };
  const record = { ...detail, vides: { vide: [earlier, detail.vides.vide, later] } };
  const history = {
    ...document,
    hasPart: { ...document.hasPart, hasPart: [document.hasPart.hasPart, child] },
  };
  serve(() => Response.json(history), record);
  for (const [offset, id] of ['11', '38672088', '10', undefined].entries()) {
    const result = getText.output.parse(
      await both({
        norm,
        as_of: '2024-06-10',
        articles: ['Art. 406', '???'],
        acts_limit: 1,
        acts_offset: offset,
      }),
    );
    expect(result.acts_after_source?.total).toBe(3);
    expect(result.acts_after_source?.acts?.map((row) => row.id)).toEqual(id ? [id] : []);
    expect(result.acts_after_source?.next_offset).toEqual(offset < 2 ? offset + 1 : undefined);
    expect(result.selections?.[0]?.later_changes?.map((row) => row.date_basis)).toEqual([
      'publication',
      'signature',
      'signature',
    ]);
    expect(result.selections?.[0]?.descendants).toBeUndefined();
  }
  expect(await both({ norm, as_of, articles: ['Art. 406'] })).toMatchObject({
    selections: [
      {
        descendants: [
          {
            address: 'Art. 406, § 2º',
            valid_from: as_of,
            note: 'Incluído.',
            relation_notes: [note],
          },
        ],
      },
    ],
  });
});

it('bounds as_of preprocessing and validation CPU for large form inputs', { timeout: 0 }, () => {
  const schema = textRequestSchema.shape.as_of;
  for (const shape of [
    (n: number) => `${'9'.repeat(n)}\ny`,
    (n: number) => fill('  \r\n', n),
    (n: number) => `${' '.repeat(n)}2024-06-28`,
  ]) {
    expectLinearGrowth((size) => {
      const text = shape(size);
      return cpuPerCallMicros(() => schema.safeParse(text));
    }, 5000);
  }
});
