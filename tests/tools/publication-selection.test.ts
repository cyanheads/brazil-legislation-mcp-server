/** tests/tools/publication-selection.test.ts — Numbering restarts and historical source preference. */
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

let getText: typeof import('@/mcp-server/tools/definitions/get-text.tool.js').getText;
beforeEach(async () => {
  vi.resetModules();
  ({ getText } = await import('@/mcp-server/tools/definitions/get-text.tool.js'));
});

const norm = '27457334';
const planalto = 'https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2018/lei/l13709.htm';
const epigraph = '<p>LEI Nº 13.709, DE 14 DE AGOSTO DE 2018</p>';
const document = `<h2>Decreto</h2>
<p><s>Art. 1º Início antigo.</s></p><p>Art. 1º Aprovação.</p><p>§ 1º Primeiro.</p>
<p>Art. 2º Vigência.</p><p>Art. 2º Complemento.</p>
<h2>Regulamento</h2>
<p><s>Art. 1º Regra antiga.</s></p><p>Art. 1º Regra atual.</p><p>§ 1º Segundo.</p><p>§ 2º Único.</p>
<p>Art. 3º Fim.</p>`;

function sources(page: () => Response) {
  const fetch = vi.fn((url: URL) => {
    if (url.href === planalto) return page();
    if (url.pathname === `/dadosabertos/legislacao/${norm}.json`)
      return Response.json({
        DetalheDocumento: {
          documentos: {
            documento: {
              id: norm,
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
                    id: '10',
                    idBinario: '11',
                    tipo: 'ATMVACD',
                    dispositivo: 'Compilação',
                    temTexto: 'S',
                    dataAtualizacao: '2024-06-01T00:00:00Z',
                  },
                  {
                    id: '20',
                    idBinario: '21',
                    tipo: 'PUB',
                    dispositivo: 'Original',
                    temTexto: 'S',
                    data: '15/08/2018',
                  },
                ],
              },
            },
          },
        },
      });
    if (
      url.pathname === `/norma/${norm}/publicacao/11` ||
      url.pathname === `/norma/${norm}/publicacao/21`
    )
      return new Response(
        `<html xmlns:o="urn:schemas-microsoft-com:office:office"><body>${document}</body></html>`,
      );
    return new Response(null, { status: 404 });
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

afterEach(() => vi.unstubAllGlobals());

async function read(input: Omit<Parameters<typeof getText.handler>[0], 'norm'>) {
  const result = await runToolContract(getText, { norm, ...input });
  const [block] = result.content;
  if (block?.type !== 'text') throw new Error('Missing MCP text');
  expect(result.isError, block.text).not.toBe(true);
  expect(JSON.parse(block.text)).toEqual(JSON.parse(JSON.stringify(result.structuredContent)));
  return getText.output.parse(result.structuredContent);
}

it('retains adjacent repeats, single child matches and explicit source choices', async () => {
  const fetch = sources(() => new Response(null, { status: 404 }));
  expect(await read({ articles: ['Art. 2º', 'Art. 1º, § 2º'] })).toMatchObject({
    source: 'camara_compilation',
    selections: [
      { markdown: 'Art. 2º Vigência.\n\nArt. 2º Complemento.' },
      { markdown: '§ 2º Único.' },
    ],
  });
  for (const input of [{ publication_id: '20' }, { version: 'as_published' }] as const)
    expect(await read({ ...input, include_superseded: true })).toMatchObject({
      source: 'as_published',
    });
  await read({ language: 'en', include_superseded: true });
  expect(fetch.mock.calls.some(([url]) => url.href === planalto)).toBe(false);
});

it('separates article and child matches by numbering run and resolves their section IDs', async () => {
  sources(() => new Response(null, { status: 404 }));
  const result = await read({ articles: ['Art. 1º', 'Art. 1º, § 1º'] });
  expect(result.notices).toContainEqual(expect.stringMatching(/numbered texts/));
  const [first, child] = result.selections ?? [];
  expect(first).not.toHaveProperty('markdown');
  expect(first).toMatchObject({
    status: 'found',
    later_changes: [],
    separate_texts: [
      { heading: 'Decreto', markdown: expect.stringContaining('Aprovação.') },
      { heading: 'Regulamento', markdown: expect.stringContaining('Regra atual.') },
    ],
  });
  expect(child).toMatchObject({
    separate_texts: [{ markdown: '§ 1º Primeiro.' }, { markdown: '§ 1º Segundo.' }],
  });
  const sections = first?.separate_texts?.map((x) => x.section_id);
  expect(await read({ sections })).toMatchObject({
    selections: [
      { status: 'found', markdown: expect.stringContaining('Decreto') },
      { status: 'found', markdown: expect.stringContaining('Regulamento') },
    ],
  });
});

it('prefers annotated Planalto text and keeps strikes in their own numbered text', async () => {
  const fetch = sources(
    () =>
      new Response(epigraph + document, {
        headers: { 'content-type': 'text/html; charset=utf-8' },
      }),
  );
  const result = await read({ articles: ['Art. 1º'], include_superseded: true });
  expect(result.source).toBe('planalto');
  expect(fetch.mock.calls.map(([url]) => url.href)).toEqual([
    `https://legis.senado.leg.br/dadosabertos/legislacao/${norm}.json`,
    planalto,
  ]);
  const [first, second] = result.selections?.[0]?.separate_texts ?? [];
  expect(first?.markdown).toContain('<del>Art. 1º Início antigo.</del>');
  expect(first?.markdown).not.toContain('Regra antiga');
  expect(second?.markdown).toContain('<del>Art. 1º Regra antiga.</del>');
  expect(second?.markdown).not.toContain('Início antigo');
});

it('follows an annotated outline section back to the same edition', async () => {
  const html = `${epigraph}${document}<p>${'Palavras. '.repeat(2500)}</p>`;
  sources(() => new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } }));
  const options = { include_superseded: true };
  const outline = await read(options);
  expect(outline.kind).toBe('outline');
  const section = outline.sections?.find((row) => row.heading === 'Regulamento');
  if (!section) throw new Error('Missing regulation heading.');
  expect(await read({ ...options, sections: [section.id] })).toMatchObject({
    source: 'planalto',
    selections: [
      { status: 'found', markdown: expect.stringContaining('<del>Art. 1º Regra antiga.</del>') },
    ],
  });
});

it.each([404, 504])(
  'tries Planalto once and falls back to Câmara after HTTP %i',
  async (status) => {
    const fetch = sources(() => new Response(null, { status, headers: { 'Retry-After': '60' } }));
    const result = await read({ include_superseded: true });
    expect(result.source).toBe('camara_compilation');
    expect(result.notices).toContain('Superseded markup is supported for Planalto pages.');
    expect(fetch.mock.calls.filter(([url]) => url.href === planalto)).toHaveLength(1);
  },
);
