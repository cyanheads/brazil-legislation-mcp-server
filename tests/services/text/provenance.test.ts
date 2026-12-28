/** @fileoverview Verifies sparse publication provenance on both MCP result surfaces. */
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, expect, it, vi } from 'vitest';
import { getText } from '@/mcp-server/tools/definitions/get-text.tool.js';

const officialUrl = 'https://www.in.gov.br/diario/edicao';
const html =
  '<html><body><html xmlns:o="urn:schemas-microsoft-com:office:office"><body><p>Art. 1º Texto.</p></body></html></body></html>';
let now = performance.now();

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function fakePublications(
  id: string,
  kind: string,
  description: string,
  updatedAt?: string,
  otherRelations: object[] = [],
  type = 'LEI-n',
) {
  vi.spyOn(performance, 'now').mockImplementation(() => (now += 250));
  const htmlUrl = `https://legis.senado.leg.br/norma/${id}/publicacao/25`;
  vi.stubGlobal(
    'fetch',
    vi.fn((input: URL) => {
      if (input.href === htmlUrl) return new Response(html);
      if (input.href !== `https://legis.senado.leg.br/dadosabertos/legislacao/${id}.json`) {
        return new Response('Unexpected fixture request', { status: 418 });
      }
      return Response.json({
        DetalheDocumento: {
          documentos: {
            documento: {
              id,
              identificacao: {
                tipo: type,
                descricao: 'Lei Numerada',
                numero: '13709',
                norma: 'LEI-13709-2018-08-14',
                normaNome: 'Lei nº 13.709 de 14/08/2018',
                dataassinatura: '14/08/2018',
              },
              publicacoes: {
                publicacao: [
                  {
                    id: '24',
                    idBinario: '25',
                    tipo: kind,
                    dispositivo: description,
                    temTexto: 'S',
                    data: '14/08/2020',
                    urlPubOficial: officialUrl,
                    ...(updatedAt && { dataAtualizacao: updatedAt }),
                  },
                  { id: '26', tipo: 'RET', dispositivo: 'Retificação', temTexto: 'N' },
                ],
              },
              vides: {
                vide: [
                  {
                    codnormaposterior: '27',
                    nomeNormaPosterior: 'Lei nº 27 de 01/02/2020',
                    datAssinatura: '01/02/2020',
                    comentario: 'Declaração de Alteração Permanente',
                    itens: { item: { dispositivo: 'Art. 2º', comentario: 'Revogação' } },
                  },
                  ...otherRelations,
                ],
              },
            },
          },
        },
      });
    }),
  );
  return htmlUrl;
}

async function getBothSurfaces(input: Parameters<typeof getText.handler>[0]) {
  const result = await runToolContract(getText, input);
  expect(result.isError).not.toBe(true);
  const [block] = result.content;
  if (block?.type !== 'text') throw new Error('Expected text content.');
  const structured = result.structuredContent;
  expect(JSON.parse(block.text)).toEqual(JSON.parse(JSON.stringify(structured)));
  return getText.output.parse(structured);
}

const rejection = {
  codnormaposterior: '35498094',
  nomeNormaPosterior: 'Ato Declaratório nº 3 de 16/02/2022',
  datAssinatura: '16/02/2022',
  datapub: '17/02/2022',
  comentario: 'Declaração de Rejeição',
  itens: null,
};

it('keeps rejection relations on non-measures out of text evidence', async () => {
  const norm = '1500006';
  fakePublications(norm, 'PUB', 'Publicação Original', undefined, [rejection]);
  const result = await getBothSurfaces({ norm, version: 'as_published', articles: ['Art. 1º'] });
  expect(result).not.toHaveProperty('measure_outcome');
  expect(result.truncated).toBe(false);
  expect(result).toMatchObject({
    acts_after_source: { status: 'known', acts: [] },
    selections: [{ status: 'found', markdown: 'Art. 1º Texto.', later_changes: [] }],
  });
});

it('reports a rejected MP independently of the served text and the later acts page', async () => {
  const norm = '1500007';
  fakePublications(norm, 'PUB', 'Publicação Original', undefined, [rejection], 'MPV-ss');
  const result = await getBothSurfaces({ norm, version: 'as_published', articles: ['Art. 1º'] });
  const act = {
    id: '35498094',
    name: rejection.nomeNormaPosterior,
    date: '2022-02-17',
    date_basis: 'publication',
  };
  const outcome = { ...act, kind: rejection.comentario, outcome: 'rejected' };
  expect(result).toMatchObject({
    measure_outcome: outcome,
    notices: expect.arrayContaining([expect.stringContaining(act.name)]),
    acts_after_source: { status: 'known', total: 1, acts: [{ ...act, provisions: [] }] },
    selections: [{ status: 'found', markdown: 'Art. 1º Texto.', later_changes: [] }],
  });
  expect(await getBothSurfaces({ norm, publication_id: '26' })).toMatchObject({
    kind: 'unavailable',
    measure_outcome: outcome,
  });
  expect(await getBothSurfaces({ norm, version: 'as_published', acts_offset: 1 })).toMatchObject({
    measure_outcome: outcome,
    acts_after_source: { total: 1, acts: [] },
  });
});

it('points to the conversion law even when the compilation postdates it', async () => {
  const norm = '1500008';
  const name = 'Lei nº 14.460 de 25/10/2022';
  fakePublications(
    norm,
    'ATMVA',
    'Compilação Monovigente',
    '2024-01-01T00:00:00Z',
    [
      {
        codnormaposterior: '36512455',
        nomeNormaPosterior: name,
        datAssinatura: '25/10/2022',
        comentario: 'Declaração de Conversão em Lei sem Alteração',
        itens: null,
      },
    ],
    'MPV-ss',
  );
  const result = await getBothSurfaces({ norm });
  expect(result).toMatchObject({
    measure_outcome: { outcome: 'converted', date: '2022-10-25', date_basis: 'signature', name },
    acts_after_source: { total: 0, acts: [] },
  });
  expect(result.notices?.join()).toContain(name);
  expect(result.notices?.join()).toContain('Read that law');
});

it('matches before paging and keeps relation notes apart from item notes and source labels', async () => {
  const norm = '1500009';
  const edge = {
    codnormaposterior: '41',
    nomeNormaPosterior: 'Lei nº 41',
    datAssinatura: '14/08/2020',
    datapub: '17/08/2020',
    comentario: 'Declaração de Alteração Permanente',
    nota: 'Vigência.',
  };
  const item = { dispositivo: 'Art. 1, Inciso 2  ', comentario: 'Alteração', nota: 'Texto.' };
  const unplaced = { dispositivo: 'Dispositivo sem endereço', comentario: 'Alteração' };
  const sibling = { dispositivo: 'Art. 3', comentario: 'Alteração' };
  fakePublications(norm, 'PUB', 'Publicação Original', undefined, [
    { ...edge, itens: { item: [item, sibling, unplaced] } },
    { ...edge, codnormaposterior: '42', itens: { item: sibling } },
    { ...edge, codnormaposterior: '43', itens: { item } },
  ]);
  const input = { norm, version: 'as_published' as const, articles: ['Art. 1º', 'Art. 1º, II'] };
  const result = await getBothSurfaces(input);
  expect(result.acts_after_source).toMatchObject({
    total: 1,
    other_act_count: 1,
    acts: [
      { id: '41', relation_note: edge.nota, provisions: [{ dispositivo: unplaced.dispositivo }] },
    ],
  });
  expect(result.notices?.join()).toContain(`brlaw_get_changes with norm "${norm}"`);
  expect(result.notices?.join()).not.toContain('date_from');
  for (const selection of result.selections ?? []) {
    expect(selection.later_changes).toMatchObject([
      {
        id: '41',
        date: '2020-08-17',
        date_basis: 'publication',
        dispositivo: item.dispositivo,
        address: 'Art. 1º, II',
        note: 'Texto.',
        relation_note: edge.nota,
      },
      { id: '43', note: 'Texto.' },
    ]);
  }
  const past = await getBothSurfaces({ ...input, acts_offset: 1 });
  expect(past.selections).toEqual(result.selections);
  expect(past.acts_after_source).toEqual({
    status: 'known',
    total: 1,
    other_act_count: 1,
    acts: [],
  });
  const mixed = await getBothSurfaces({ ...input, articles: ['Art. 1º', 'invalid'] });
  expect(mixed.acts_after_source).toMatchObject({
    total: 3,
    acts: [{ id: '41' }, { id: '42' }, { id: '43' }],
  });
  expect(mixed.acts_after_source).not.toHaveProperty('other_act_count');
  expect(mixed.notices?.join()).not.toContain('brlaw_get_changes');
});

it('pages the full list on whole and section reads, including the default, cap and past-end', async () => {
  const norm = '1500010';
  const input = { norm, version: 'as_published' as const };
  const relations = Array.from({ length: 405 }, (_, i) => ({
    codnormaposterior: String(1000 + i),
    nomeNormaPosterior: `Lei nº ${1000 + i}`,
    datAssinatura: i === 404 ? '01/01/2024' : '01/01/2023',
    comentario: 'Declaração de Alteração Permanente',
    itens: { item: { dispositivo: 'Art. 1º', comentario: 'Alteração' } },
  }));
  fakePublications(norm, 'PUB', 'Publicação Original', undefined, relations);
  const first = await getBothSurfaces(input);
  expect(first.truncated).toBe(true);
  expect(first.acts_after_source).toMatchObject({ total: 405, next_offset: 25 });
  expect(first.acts_after_source?.acts).toHaveLength(25);
  expect(first.acts_after_source?.acts?.[0]?.id).toBe('1404');
  const ids: string[] = [];
  for (const offset of [0, 200, 400, 405]) {
    const result = await getBothSurfaces({
      ...input,
      sections: ['stale-id'],
      acts_limit: 201,
      acts_offset: offset,
    });
    expect(result.notices?.join()).toContain('maximum acts_limit');
    expect(result.acts_after_source?.total).toBe(405);
    expect(result.truncated).toBe(offset < 400);
    expect(result.acts_after_source?.next_offset).toBe(offset < 400 ? offset + 200 : undefined);
    expect(result.acts_after_source?.acts).toHaveLength(Math.min(200, 405 - offset));
    for (const act of result.acts_after_source?.acts ?? []) ids.push(act.id);
  }
  expect(new Set(ids).size).toBe(405);
  const selected = await getBothSurfaces({ ...input, articles: ['Art. 1º'], acts_limit: 1 });
  expect(selected.selections?.[0]?.later_changes).toHaveLength(405);
  expect(selected.acts_after_source).toEqual({
    status: 'known',
    total: 0,
    other_act_count: 0,
    acts: [],
  });
  expect(selected.notices?.join()).not.toContain('brlaw_get_changes');
  expect(selected.truncated).toBe(false);
  const overflow = await getBothSurfaces({ ...input, articles: Array(11).fill('Art. 2º') });
  expect(overflow).toMatchObject({ truncated: true, remaining_articles: ['Art. 2º'] });
  expect(overflow.acts_after_source?.next_offset).toBeUndefined();
});

it.each([{ acts_limit: 0 }, { acts_offset: -1 }, { acts_limit: 1.5 }])(
  'rejects invalid act paging %j',
  async (page) => {
    const result = await runToolContract(getText, { norm: '1500011', ...page });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ error: { code: -32602 } });
    expect(result.content[0]).toMatchObject({
      text: expect.stringContaining(Object.keys(page)[0] ?? ''),
    });
  },
);

it.each([
  ['1500001', 'ATMVA', 'Compilação Monovigente', 'pt', 'senado_compilation'],
  ['1500002', 'ATMVATRA', 'Compilação Monovigente Traduzida [Inglês]', 'en', 'translation'],
] as const)(
  'keeps comparison unknown when %s has only a publication date',
  async (id, kind, description, language, source) => {
    fakePublications(id, kind, description);
    const result = await getBothSurfaces({ norm: id, language, articles: ['Art. 2º', 'Art. 1º'] });
    expect(result).toMatchObject({
      kind: 'selected',
      source,
      acts_after_source: { status: 'unknown', reason: expect.any(String) },
      selections: [
        { input: 'Art. 2º', status: 'not_found' },
        { input: 'Art. 1º', status: 'found' },
      ],
    });
    expect(result).not.toHaveProperty('selections.0.later_changes');
    expect(result).not.toHaveProperty('selections.1.later_changes');
    expect(result).not.toHaveProperty('source_date');
    expect(result).not.toHaveProperty('source_date_basis');
  },
);

it('uses the recorded compilation timestamp as the comparison basis when available', async () => {
  const id = '1500004';
  fakePublications(id, 'ATMVA', 'Compilação Monovigente', '2021-01-01T00:00:00Z');
  const result = await getBothSurfaces({ norm: id, articles: ['Art. 2º'] });
  expect(result).toMatchObject({
    kind: 'selected',
    source_date: '2021-01-01',
    source_date_basis: 'senado_publication_record',
    acts_after_source: { status: 'known', acts: [] },
    selections: [
      { input: 'Art. 2º', status: 'revoked', revoking_act: { id: '27' }, later_changes: [] },
    ],
  });
});

it('reports an undated revocation in full without dating it or revoking a missing provision', async () => {
  const id = '1500005';
  const kind = 'Declaração de Revogação Permanente da Norma no Todo';
  fakePublications(id, 'ATMVA', 'Compilação Monovigente', '2021-01-01T00:00:00Z', [
    { codnormaposterior: '28', nomeNormaPosterior: 'Lei nº 28', comentario: kind, itens: null },
  ]);
  const revocation = { id: '28', name: 'Lei nº 28', date_basis: 'unknown', kind };
  const result = await getBothSurfaces({ norm: id, articles: ['Art. 2º', 'Art. 3º', 'Art. 1º'] });
  expect(result).toMatchObject({
    kind: 'selected',
    source_date: '2021-01-01',
    acts_after_source: { status: 'known', acts: [] },
    selections: [
      { input: 'Art. 2º', status: 'revoked', revoking_act: { id: '27' } },
      { input: 'Art. 3º', status: 'not_found' },
      { input: 'Art. 1º', status: 'found' },
    ],
  });
  expect(result).toHaveProperty('norm_revocation', revocation);
  /** The norm-level record survives an edition that cannot be served. */
  const unavailable = await getBothSurfaces({ norm: id, publication_id: '26' });
  expect(unavailable).not.toHaveProperty('truncated');
  expect(unavailable).toMatchObject({ kind: 'unavailable', norm_revocation: revocation });
});

it('returns official and HTML links only for alternatives that have them', async () => {
  const id = '1500003';
  const htmlUrl = fakePublications(id, 'PUB', 'Publicação Original');
  const result = await getBothSurfaces({ norm: id, publication_id: '26' });
  expect(result).toMatchObject({
    kind: 'unavailable',
    reason: 'requested_text_unavailable',
    alternatives: [
      {
        publication_id: '24',
        kind: 'PUB',
        language: 'pt',
        has_text: true,
        official_url: officialUrl,
        html_url: htmlUrl,
      },
      { publication_id: '26', kind: 'RET', language: 'pt', has_text: false },
    ],
  });
  expect(result).not.toHaveProperty('alternatives.1.official_url');
  expect(result).not.toHaveProperty('alternatives.1.html_url');
});
