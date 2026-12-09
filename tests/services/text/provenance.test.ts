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
                tipo: 'LEI-n',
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
  return structured;
}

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
