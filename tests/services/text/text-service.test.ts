/** @fileoverview Text normalization and fallback through the official source boundaries. */
import { load } from 'cheerio';
import { afterEach, expect, it, vi } from 'vitest';
import type { NormRecord } from '@/services/senado/types.js';
import { parseSenadoText, parseText } from '@/services/text/parse-text.js';
import { readPlanalto } from '@/services/text/planalto.js';
import { readText } from '@/services/text/text-service.js';

const signal = new AbortController().signal;
const portal = 'https://legis.senado.leg.br/norma/27457334/publicacao/27459580';
const office = `<!doctype html><html><body><p>Portal de legislação</p>
<div class="alert">Este texto não substitui o publicado no Diário Oficial da União.</div>
<html xmlns:o="urn:schemas-microsoft-com:office:office"><head><style>p { color: red }</style></head><body>
<p class="Epigrafeparagrafo">Lei nº 13.709, de 14 de agosto de 2018</p>
<p class="RotulodeAgrupadorparagrafo">CAPÍTULO IV</p><p class="NomedeAgrupadorparagrafo">Do Tratamento de Dados</p>
<p>Art. 26. Regulamentação do uso de dados.</p><p>§ 1º. Transferência de dados.</p>
<p>I - Primeira hipótese.</p><p>II - Segunda hipótese.</p><p>a) Caso específico.</p><p>1. Elemento.</p>
<table><tr><td><a href="/norma/13709">Referência</a></td><td>Observação</td></tr></table>
<script>ignored()</script><p>Art. 27. Outra matéria.</p>
</body></html><footer>Rodapé do portal</footer></body></html>`;

const record: NormRecord = {
  id: '27457334',
  type: 'LEI-n',
  type_name: 'Lei Numerada',
  number: '13709',
  date_signed: '2018-08-14',
  name: 'Lei nº 13.709 de 14/08/2018',
  nicknames: ['LGPD'],
  stf_ruling: false,
  indexacao: [],
  classes: [],
  catalogo: [],
  relations: [],
  provision_references: [],
  observed_at: '2026-11-30T00:00:00.000Z',
  publications: [
    {
      publication_id: '555',
      binary_id: '556',
      kind: 'ATMVA',
      description: 'Compilação',
      has_text: true,
    },
    {
      publication_id: '27459579',
      binary_id: '27459580',
      kind: 'PUB',
      description: 'Publicação Original',
      has_text: true,
      date: '2018-08-15',
    },
  ],
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('isolates the Office document and preserves legal grouping, scoped order, links, and tables', () => {
  const parsed = parseSenadoText(office, portal);
  const markdown = parsed?.blocks.map((block) => block.markdown).join('\n');
  expect(parsed?.notices).toEqual([
    'Este texto não substitui o publicado no Diário Oficial da União.',
  ]);
  expect(parsed?.blocks[1]?.heading).toMatchObject({
    label: 'CAPÍTULO IV — Do Tratamento de Dados',
  });
  expect(parsed?.blocks.flatMap((block) => block.provision?.key ?? [])).toEqual([
    '/article:26',
    '/article:26/paragraph:1',
    '/article:26/paragraph:1/inciso:1',
    '/article:26/paragraph:1/inciso:2',
    '/article:26/paragraph:1/inciso:2/alinea:a',
    '/article:26/paragraph:1/inciso:2/alinea:a/item:1',
    '/article:27',
  ]);
  expect(markdown).toContain('<table>');
  expect(markdown).toContain('href="https://legis.senado.leg.br/norma/13709"');
  expect(markdown).not.toMatch(/Portal de legislação|Rodapé do portal|ignored\(\)/);
  expect(
    parseSenadoText('<html><body><p>Art. 1. Portal fake</p></body></html>', portal),
  ).toBeUndefined();
});

it('accepts translated headings and preserves both main text and ADCT provision addresses', () => {
  const french = `<html xmlns:o="urn:schemas-microsoft-com:office:office"><body>
  <p>Titre I</p><p>Article 1. Disposition principale.</p>
  <p>Acte des dispositions constitutionnelles transitoires</p><p>Article 1. Disposition transitoire.</p>
  </body></html>`;
  const result = parseSenadoText(french, portal);
  expect(
    result?.blocks.map(({ heading, provision }) => heading?.label ?? provision?.address),
  ).toEqual([
    'Titre I',
    'Art. 1º',
    'Acte des dispositions constitutionnelles transitoires',
    'ADCT, Art. 1º',
  ]);
});

it('keeps active wording in mixed Planalto paragraphs and marks historical text explicitly', () => {
  const html = `<p>Art. 1º Texto ativo. <strike>Redação antiga.</strike> (Redação dada pela lei.)</p>
  <p style="text-decoration: line-through">Art. 2º Antiga.</p><p>Art. 2º Atual.</p>
  <p>Este texto não substitui o publicado no DOU.</p>`;
  const active = parseText(load(html), portal, false);
  expect(active.blocks[0]?.markdown).toBe('Art. 1º Texto ativo.  (Redação dada pela lei.)');
  expect(active.blocks.map(({ markdown }) => markdown).join(' ')).not.toContain('Antiga');
  expect(active.notices).toEqual(['Este texto não substitui o publicado no DOU.']);
  const historical = parseText(load(html), portal, true);
  expect(historical.blocks[0]?.markdown).toContain('<del>Redação antiga.</del>');
  expect(historical.blocks[1]).toMatchObject({
    markdown: '<del>Art. 2º Antiga.</del>',
    superseded: true,
    provision: { key: '/article:2' },
  });
  expect(historical.blocks[2]?.provision?.key).toBe('/article:2');
});

it('checks an older Planalto candidate epigraph, decodes legacy characters, and keeps valid freshness', async () => {
  const paths: string[] = [];
  const fetchUpstream = vi.fn<typeof fetch>(async (input) => {
    paths.push(new URL(String(input)).pathname);
    const normNumber = paths.length === 1 ? '9.605' : '9.604';
    const legacy = `<p>LEI Nº ${normNumber}, DE 12 DE FEVEREIRO DE 1998.</p><p>Art. 1º Disposição.</p>`;
    return new Response(
      Uint8Array.from(legacy, (char) => char.charCodeAt(0)),
      {
        headers: {
          'Content-Type': 'text/html; charset=windows-1252',
          'Last-Modified': 'Sat, 01 Jan 2022 12:00:00 GMT',
        },
      },
    );
  });
  vi.stubGlobal('fetch', fetchUpstream);
  const notes: string[] = [];
  const result = await readPlanalto(
    { ...record, number: '9604', date_signed: '1998-02-12' },
    false,
    notes,
    signal,
  );
  expect(paths).toEqual(['/ccivil_03/leis/1998/l9604compilada.htm', '/ccivil_03/leis/l9604.htm']);
  expect(notes).toEqual([
    'Planalto candidate /leis/1998/l9604compilada.htm did not attest the requested norm identity.',
  ]);
  expect(result?.date).toBe('2022-01-01');
  expect(result?.parsed.blocks[1]?.markdown).toBe('Art. 1º Disposição.');
});

it('serves the original after recognizable misses in the consolidated sources', async () => {
  let clockMs = performance.now();
  vi.spyOn(performance, 'now').mockImplementation(() => (clockMs += 250));
  const fetchUpstream = vi.fn<typeof fetch>(async (input) => {
    const url = new URL(String(input));
    if (url.hostname === 'www.planalto.gov.br') return new Response(null, { status: 404 });
    if (url.pathname.endsWith('/556'))
      return new Response('<html><title>404</title></html>', { status: 404 });
    if (url.href === portal) return new Response(office);
    throw new Error(`Unexpected fixture request: ${url.href}`);
  });
  vi.stubGlobal('fetch', fetchUpstream);
  const result = await readText(
    record,
    { articles: ['Art. 26, § 1, Inciso 2, alínea a, item 1', 'Art. 99'] },
    signal,
  );
  expect(result).toMatchObject({
    kind: 'selected',
    requested_version: 'consolidated',
    served_version: 'as_published',
    publication_id: '27459579',
    source_date: '2018-08-15',
    source_date_basis: 'official_publication',
    selections: [
      {
        status: 'found',
        address: 'Art. 26, § 1º, II, alínea a, item 1',
        markdown: expect.stringContaining('Elemento.'),
      },
      { status: 'not_found' },
    ],
  });
  expect(result.notices).toContain(
    'Consolidated text was unavailable. The original publication is served.',
  );
  expect(fetchUpstream.mock.calls.map(([input]) => String(input))).toEqual([
    'https://legis.senado.leg.br/norma/27457334/publicacao/556',
    'https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2018/lei/l13709.htm',
    portal,
  ]);
});
