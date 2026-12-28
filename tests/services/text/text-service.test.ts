/** @fileoverview Text normalization and fallback through the official source boundaries. */
import { load } from 'cheerio';
import { afterEach, expect, it, vi } from 'vitest';
import { decodeDetail } from '@/services/senado/norm-record.js';
import type { NormRecord } from '@/services/senado/types.js';
import { parseSenadoText, parseText } from '@/services/text/parse-text.js';
import { readPlanalto } from '@/services/text/planalto.js';
import { readText } from '@/services/text/text-service.js';
import { cpuPerCallMicros, fill } from '../../helpers/cpu-timing.js';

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

const legacyMeta = '<meta http-equiv="Content-Type" content="text/html; charset=iso8859-1">';
const utf8Meta = '<meta charset="utf-8">';
const epigraph = '<p>LEI Nº 14.026, DE 15 DE JULHO DE 2020</p>';
const legalText = `${epigraph}<p>Art. 1º “Disposição.”</p>`;
const legacyBytes = (html: string) =>
  Uint8Array.from(html, (char) => {
    if (char === '“') return 0x93;
    if (char === '”') return 0x94;
    return char.charCodeAt(0);
  });

it.each([
  ['the observed Planalto legacy alias', legacyBytes(legacyMeta + legalText), 'text/html'],
  [
    'a BOM over stale transport and meta',
    `\uFEFF${legacyMeta}${legalText}`,
    'text/html; charset=latin1',
  ],
  ['recognized transport over stale meta', legacyMeta + legalText, 'text/html; charset=UTF-8'],
  ['meta over unmapped transport', utf8Meta + legalText, 'text/html; charset=unknown'],
  [
    'meta over a malformed HTTP label',
    utf8Meta + legalText,
    'text/html; charset="windows-1252,bad"',
  ],
  ['default Windows-1252', legacyBytes(legalText), 'text/html'],
])('decodes Planalto HTML using %s', async (_description, body, contentType) => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(body, { headers: { 'Content-Type': contentType } })),
  );
  const result = await readText(
    { ...record, number: '14026', date_signed: '2020-07-15', publications: [] },
    { articles: ['Art. 1º'] },
    signal,
  );
  expect(result).toMatchObject({
    source: 'planalto',
    served_version: 'consolidated',
    selections: [{ status: 'found', markdown: 'Art. 1º “Disposição.”' }],
  });
});

it('rejects a decoded Planalto error page that echoes the correct epigraph', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(`${utf8Meta}${epigraph}<p>Conteúdo indisponível.</p>`)),
  );
  const notes: string[] = [];
  const result = await readPlanalto(
    { ...record, number: '14026', date_signed: '2020-07-15' },
    false,
    notes,
    signal,
  );
  expect(result).toBeUndefined();
  expect(notes[0]).toContain('has no recognizable legal article structure');
});

it('keeps the grouped article and its subordinate provisions out of Article 1', async () => {
  const publication = office.replace(
    '<p>Art. 27. Outra matéria.</p>',
    '<p>Art. 1º Geral.</p><p>Art. 1.052. Limitada.</p><p>§ 1º. Unipessoal.</p><p>Art. 1.053-A. Outra.</p>',
  );
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(publication)),
  );
  const result = await readText(
    record,
    { version: 'as_published', articles: ['Art. 1º', 'Art. 1.052', 'Art. 1052', 'Art. 1.053-A'] },
    signal,
  );
  expect(result).toMatchObject({
    kind: 'selected',
    selections: [
      { status: 'found', address: 'Art. 1º', markdown: 'Art. 1º Geral.' },
      {
        status: 'found',
        address: 'Art. 1052',
        markdown: 'Art. 1.052. Limitada.\n\n§ 1º. Unipessoal.',
      },
      {
        status: 'found',
        address: 'Art. 1052',
        markdown: 'Art. 1.052. Limitada.\n\n§ 1º. Unipessoal.',
      },
      { status: 'found', address: 'Art. 1053-A', markdown: 'Art. 1.053-A. Outra.' },
    ],
  });
});

it('keeps nested quoted amendment paragraphs with the containing article and escapes by context', () => {
  const html = `<p>Art. 2º Altera "A &amp; B" e cita &amp;copy; e &lt;img&gt;.</p>
  <blockquote><div><p>Art. 55-A. "Primeira."</p>
  <blockquote><p>§ 1º. "Interna."</p><p>§ 2º. Segunda.</p></blockquote>
  <p>Art. 55-B. "Última."</p></div></blockquote>
  <p>§ 1º. Disposição própria.</p>
  <table><tr><td><a href="/ref?a=1&amp;b=2">A &amp; B</a></td></tr></table>`;
  const result = parseText(load(html), portal, false);
  expect(result.blocks.map(({ provision }) => provision?.key)).toEqual([
    '/article:2',
    undefined,
    '/article:2/paragraph:1',
    undefined,
  ]);
  expect(result.blocks[0]?.markdown).toBe(
    'Art. 2º Altera "A & B" e cita &amp;copy; e &lt;img&gt;.',
  );
  expect(result.blocks[1]?.markdown).toBe(
    '> Art. 55-A. "Primeira."\n>\n> > § 1º. "Interna."\n> >\n> > § 2º. Segunda.\n>\n> Art. 55-B. "Última."',
  );
  expect(result.blocks[3]?.markdown).toContain(
    '<a href="https://legis.senado.leg.br/ref?a=1&amp;b=2">A &amp; B</a>',
  );
});

it('recognizes a document article inside Planalto indentation without exposing quoted provisions', () => {
  const html = `<p>Art. 2º Altera a ementa.</p>
  <blockquote>
    <blockquote><p>“Nova ementa.”</p></blockquote>
    <p><a name="art3"></a>Art. 3º Altera a Lei.</p>
    <blockquote><p><a href="/lei.htm#art1">Art. 1º</a> Texto da outra lei.</p><p>§ 1º. Matéria.</p></blockquote>
  </blockquote>
  <p><a name="art4"></a>Art. 4º Fim.</p>`;
  const result = parseText(load(html), portal, false);
  expect(result.blocks.map(({ provision }) => provision?.key)).toEqual([
    '/article:2',
    undefined,
    '/article:3',
    undefined,
    '/article:4',
  ]);
  expect(result.blocks[1]?.markdown).toBe('> “Nova ementa.”');
  expect(result.blocks[3]?.markdown).toContain('> § 1º. Matéria.');
});

it('keeps a displayed closing formula and annex in the full document', () => {
  const result = parseText(
    load(`
    <p>Art. 1º Conteúdo.</p>
    <p>Brasília, 14 de agosto de 2018; 197º da Independência e 130º da República.</p>
    <p>Este texto não substitui o publicado no DOU.</p>
    <p>ANEXO I</p><p>Art. 1º Conteúdo do anexo.</p>`),
    portal,
    false,
  );
  expect(result.blocks.map(({ markdown }) => markdown)).toEqual([
    'Art. 1º Conteúdo.',
    'Brasília, 14 de agosto de 2018; 197º da Independência e 130º da República.',
    'Este texto não substitui o publicado no DOU.',
    'ANEXO I',
    'Art. 1º Conteúdo do anexo.',
  ]);
  expect(result.notices).toEqual(['Este texto não substitui o publicado no DOU.']);
});

it('separates CF and ADCT after an indented heading', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(`
    <meta charset="utf-8"><p>CONSTITUIÇÃO DA REPÚBLICA FEDERATIVA DO BRASIL DE 1988</p>
    <p>Art. 10. Redação constitucional.</p>
    <blockquote><p align="center"><b><a name="adct"></a>ATO DAS DISPOSIÇÕES CONSTITUCIONAIS TRANSITÓRIAS</b></p>
    <p>(Vide Emenda Constitucional nº 132)</p></blockquote>
    <div><p>Art. 10. Redação transitória.</p>
    <p><strike>Art. 76-A. Redação anterior.</strike></p>
    <p>Art. 76-A. Redação atual.</p></div>`),
    ),
  );
  const result = await readText(
    {
      ...record,
      id: '579494',
      type: 'CON',
      number: undefined,
      date_signed: '1988-10-05',
      publications: [],
    },
    { articles: ['Art. 10', 'CF, Art. 10', 'ADCT, Art. 10', 'ADCT, Art. 76-A'] },
    signal,
  );
  expect(result).toMatchObject({
    kind: 'selected',
    selections: [
      { status: 'ambiguous', candidates: ['CF, Art. 10', 'ADCT, Art. 10'] },
      { status: 'found', markdown: 'Art. 10. Redação constitucional.' },
      { status: 'found', markdown: 'Art. 10. Redação transitória.' },
      { status: 'found', markdown: 'Art. 76-A. Redação atual.' },
    ],
  });
});

it('recognizes indented grouping paragraphs and an anchorless article after a chapter heading', () => {
  const result = parseText(
    load(`
    <p>Art. 31. Texto.</p>
    <blockquote><p align="center"><b>TÍTULO V<br>DAS PENAS</b></p>
    <p align="center"><b>CAPÍTULO I<br>DAS ESPÉCIES DE PENA</b></p></blockquote>
    <p align="center">Do Contrato de Administração Fiduciária de Garantias</p>
    <blockquote><p class="texto2">Art. 853-A. Garantia.</p><p>§ 1º Obrigação.</p>
    <p>I - Hipótese.</p><p>a) Caso.</p></blockquote>
    <p>Art. 854. Outro.</p>`),
    portal,
    false,
  );
  expect(
    result.blocks.map(({ heading, provision }) => heading?.label ?? provision?.address),
  ).toEqual([
    'Art. 31',
    'TÍTULO V DAS PENAS',
    'CAPÍTULO I DAS ESPÉCIES DE PENA — Do Contrato de Administração Fiduciária de Garantias',
    'Art. 853-A',
    'Art. 853-A, § 1º',
    'Art. 853-A, § 1º, I',
    'Art. 853-A, § 1º, I, alínea a',
    'Art. 854',
  ]);
});

it('keeps surviving notes with the struck provision and stops at the enactment sign-off', async () => {
  const html = `<meta charset="utf-8"><p>LEI Nº 13.709, DE 14 DE AGOSTO DE 2018</p>
    <p>Art. 55. (VETADO).</p>
    <p><strike>Art. 55-A. Antigo.</strike></p>
    <p><strike>§ 1º. Antigo.</strike> <a href="/act.htm">(Revogado pela Lei X)</a></p>
    <p>Art. 55-A. Atual.</p>
    <p><strike>Art. 55-B. Antigo.</strike> <a href="/act.htm">(Revogado pela Lei X)</a></p>
    <p>Art. 65. Vigência.</p><p>I-A - Prazo atual.</p>
    <p><strike>I-A - Medida provisória.</strike> (Convertida na Lei Y)</p>
    <p>Brasília, 14 de agosto de 2018; 197º da Independência e 130º da República.</p>
    <p>Assinatura</p><p>Este texto não substitui o publicado no DOU.</p>
    <p>ANEXO I</p><p>Art. 1º Texto do anexo.</p>`;
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(html, {
          headers: { 'Last-Modified': 'Sat, 01 Jan 2022 12:00:00 GMT' },
        }),
    ),
  );
  const input = {
    articles: [
      'Art. 55',
      'Art. 55-A',
      'Art. 55-A, § 1º',
      'Art. 55-B',
      'Art. 65, I-A',
      'Art. 65',
      'Anexo I',
    ],
  };
  const norm = { ...record, publications: [] };
  const current = await readText(norm, input, signal);
  expect(current).toMatchObject({
    kind: 'selected',
    selections: [
      { status: 'found', markdown: 'Art. 55. (VETADO).' },
      { status: 'found', markdown: 'Art. 55-A. Atual.' },
      {
        status: 'found',
        address: 'Art. 55-A, § 1º',
        markdown: expect.stringContaining('Revogado pela Lei X'),
      },
      {
        status: 'found',
        address: 'Art. 55-B',
        markdown: 'Art. 55-B. [(Revogado pela Lei X)](<https://www.planalto.gov.br/act.htm>)',
      },
      { status: 'found', markdown: 'I-A - Prazo atual.' },
      { status: 'found', markdown: 'Art. 65. Vigência.\n\nI-A - Prazo atual.' },
      { status: 'found', markdown: 'ANEXO I\n\nArt. 1º Texto do anexo.' },
    ],
  });
  const history = await readText(norm, { ...input, include_superseded: true }, signal);
  expect(history).toMatchObject({
    kind: 'selected',
    selections: [
      { status: 'found', markdown: 'Art. 55. (VETADO).' },
      { status: 'found' },
      {
        status: 'found',
        address: 'Art. 55-A, § 1º',
        markdown: expect.stringContaining('<del>§ 1º. Antigo.</del>'),
      },
      { status: 'found', markdown: expect.stringContaining('<del>Art. 55-B. Antigo.</del>') },
      { status: 'found' },
      { status: 'found', markdown: expect.stringContaining('<del>I-A - Medida provisória.</del>') },
      { status: 'found' },
    ],
  });
  const whole = await readText(norm, {}, signal);
  expect(whole).toMatchObject({
    kind: 'whole',
    markdown: expect.stringContaining('Assinatura'),
    notices: expect.arrayContaining(['Este texto não substitui o publicado no DOU.']),
  });
});

it('ends Câmara article selections at the enactment formula', async () => {
  const html = office.replace(
    '<p>Art. 27. Outra matéria.</p>',
    '<p>Art. 922. Vigência.</p><p>Rio de Janeiro, 1º de maio de 1943; 122º da Independência e 55º da República.</p><p>GETÚLIO VARGAS</p>',
  );
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(html)),
  );
  const result = await readText(
    {
      ...record,
      publications: record.publications.map((item) =>
        item.kind === 'ATMVA' ? { ...item, kind: 'ATMVACD' } : item,
      ),
    },
    { articles: ['Art. 922'] },
    signal,
  );
  expect(result).toMatchObject({
    kind: 'selected',
    source: 'camara_compilation',
    selections: [{ status: 'found', markdown: 'Art. 922. Vigência.' }],
  });
});

it('keeps printed ordinals and ordinary article and paragraph boundaries', () => {
  const parsed = parseText(
    load(
      '<p>Art. 1º Atual.</p><p>§ 1º. Redação.</p><p>Art. 20 Outro.</p><p>§ 10 Outro.</p><p>Art. 2obra integrada.</p>',
    ),
    portal,
    false,
  );
  expect(parsed.blocks.map(({ provision }) => provision?.address)).toEqual([
    'Art. 1º',
    'Art. 1º, § 1º',
    'Art. 20',
    'Art. 20, § 10',
    undefined,
  ]);
});

it('indexes Planalto ordinals written with a superscript ASCII o', () => {
  const parsed = parseText(
    load(
      '<p>Art. 2<sup>o</sup> Vigência.</p><p>§ 1<sup>o</sup>. Base.</p><p>Art. 3 Outro.</p><p>§ 2obra integrada.</p>',
    ),
    portal,
    false,
  );
  expect(parsed.blocks.map(({ provision }) => provision?.address)).toEqual([
    'Art. 2º',
    'Art. 2º, § 1º',
    'Art. 3º',
    undefined,
  ]);
  expect(parsed.blocks[0]?.markdown).toBe('Art. 2<sup>o</sup> Vigência.');
});

it('keeps old descendants and fragments out of active selections and in the full document', async () => {
  const html = `<meta charset="utf-8"><p>LEI Nº 13.709, DE 14 DE AGOSTO DE 2018</p>
    <p><s>Art. 10. Original.</s> (Revogado)</p>
    <p>§ 1º. Old paragraph.</p><p>I - Old inciso.</p><p><s>Art. 10. Earlier.</s>A</p>
    <p>Art. 10. Current.</p><p>§ 1º. Current paragraph.</p><p>I - Current inciso.</p>
    <p>Art. 11. Following provision.</p>`;
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(html)),
  );
  const norm = { ...record, publications: [] };
  const request = { articles: ['Art. 10', 'Art. 10, § 1º', 'Art. 10, § 1º, I'] };
  const active = await readText(norm, request, signal);
  expect(active).toMatchObject({
    kind: 'selected',
    selections: [
      { markdown: 'Art. 10. Current.\n\n§ 1º. Current paragraph.\n\nI - Current inciso.' },
      { markdown: '§ 1º. Current paragraph.\n\nI - Current inciso.' },
      { markdown: 'I - Current inciso.' },
    ],
  });
  const historical = await readText(norm, { ...request, include_superseded: true }, signal);
  expect(historical).toMatchObject({
    kind: 'selected',
    selections: [
      { markdown: expect.stringContaining('<del>Art. 10. Earlier.</del>A') },
      { markdown: '§ 1º. Current paragraph.\n\nI - Current inciso.' },
      { markdown: 'I - Current inciso.' },
    ],
  });
  const whole = await readText(norm, {}, signal);
  expect(whole).toMatchObject({
    kind: 'whole',
    markdown: expect.stringContaining('I - Old inciso.\n\nA'),
  });
});

/** Decode a trimmed Senado detail record. */
function senadoDetail(documento: object): NormRecord {
  const [decoded] = decodeDetail(
    { DetalheDocumento: { documentos: { documento } } },
    '2026-12-09T00:00:00.000Z',
  );
  if (!decoded) throw new Error('The Senado fixture did not decode.');
  return decoded;
}

/** Decode a trimmed Senado detail record and serve its text from Planalto. */
function senadoRecord(documento: object): NormRecord {
  return { ...senadoDetail(documento), publications: [] };
}

function servePlanalto(html: string, lastModified: string) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(html, { headers: { 'Last-Modified': lastModified } })),
  );
}

const lei13853 = 'https://www.planalto.gov.br/ccivil_03/_Ato2019-2022/2019/Lei/L13853.htm#art2';
const lei14460 = 'https://www.planalto.gov.br/ccivil_03/_Ato2019-2022/2022/Lei/L14460.htm';

/** Paragraphs trimmed from Planalto's consolidated LGPD (l13709.htm, Last-Modified 2026-04-23). */
const lgpdPlanalto = `<meta charset="utf-8"><p>LEI Nº 13.709, DE 14 DE AGOSTO DE 2018</p>
<p>Art. 7º O tratamento de dados pessoais somente poderá ser realizado nas seguintes hipóteses:</p>
<p><strike>§ 1º Nos casos de aplicação do disposto nos incisos II e III do caput deste artigo e excetuadas as hipóteses previstas no art. 4º desta Lei, o titular será informado das hipóteses em que será admitido o tratamento de seus dados.</strike> <span style="text-decoration:line-through"><a href="../Mpv/mpv869.htm#art3">(Revogado pela Medida Provisória nº 869, de 2018)</a></span></p>
<p>§ 1º <a href="#art3">(Revogado)</a>. <a href="../../../_Ato2019-2022/2019/Lei/L13853.htm#art2">(Redação dada pela Lei nº 13.853, de 2019)</a></p>
<p><strike>§ 2º A forma de disponibilização das informações previstas no § 1º e no inciso I do caput do art. 23 desta Lei poderá ser especificada pela autoridade nacional.</strike> <span style="text-decoration:line-through"><a href="../Mpv/mpv869.htm#art3">(Revogado pela Medida Provisória nº 869, de 2018)</a></span></p>
<p>§ 2º <a href="#art3">(Revogado)</a>. <a href="../../../_Ato2019-2022/2019/Lei/L13853.htm#art2">(Redação dada pela Lei nº 13.853, de 2019)</a> <a href="#art65..">Vigência</a></p>
<p>§ 3º O tratamento de dados pessoais cujo acesso é público deve considerar a finalidade, a boa-fé e o interesse público que justificaram sua disponibilização.</p>
<p>Art. 26. O uso compartilhado de dados pessoais pelo Poder Público deve atender a finalidades específicas de execução de políticas públicas e atribuição legal pelos órgãos e pelas entidades públicas, respeitados os princípios de proteção de dados pessoais elencados no art. 6º desta Lei.</p>
<p>§ 1º É vedado ao Poder Público transferir a entidades privadas dados pessoais constantes de bases de dados a que tenha acesso, exceto:</p>
<p>V - na hipótese de a transferência dos dados objetivar exclusivamente a prevenção de fraudes e irregularidades, ou proteger e resguardar a segurança e a integridade do titular dos dados, desde que vedado o tratamento para outras finalidades. <a href="../../../_Ato2019-2022/2019/Lei/L13853.htm#art2">(Incluído pela Lei nº 13.853, de 2019)</a> <a href="#art65..">Vigência</a></p>
<p><span style="text-decoration:line-through">VI - nos casos em que os dados forem acessíveis publicamente, observadas as disposições desta Lei. <a href="../Mpv/mpv869.htm#art1">(Incluído pela Medida Provisória nº 869, de 2018)</a></span></p>
<p>§ 2º Os contratos e convênios de que trata o § 1º deste artigo deverão ser comunicados à autoridade nacional.</p>
<p><strike>Art. 55-B. É assegurada autonomia técnica à ANPD. <a href="../Mpv/mpv869.htm#art1">(Incluído pela Medida Provisória nº 869, de 2018)</a></strike></p>
<p><span style="text-decoration:line-through">Art. 55-A. Fica criada, sem aumento de despesa, a Autoridade Nacional de Proteção de Dados (ANPD), órgão da administração pública federal, integrante da Presidência da República. <a href="../../../_Ato2019-2022/2019/Lei/L13853.htm#art2">(Incluído pela Lei nº 13.853, de 2019)</a></span></p>
<p><span style="text-decoration:line-through">§ 1º A natureza jurídica da ANPD é transitória e poderá ser transformada pelo Poder Executivo em entidade da administração pública federal indireta, submetida a regime autárquico especial e vinculada à Presidência da República. <a href="../../../_Ato2019-2022/2019/Lei/L13853.htm#art2">(Incluído pela Lei nº 13.853, de 2019)</a></span> <strike><a href="../../../_Ato2019-2022/2022/Mpv/mpv1124.htm#art9">(Revogado pela Medida Provisória nº 1.124, de 2022)</a></strike> <a href="../../../_Ato2019-2022/2022/Lei/L14460.htm#art9">(Revogado pela Lei nº 14.460, de 2022)</a></p>
<p><span style="text-decoration:line-through">§ 2º A avaliação quanto à transformação de que dispõe o § 1º deste artigo deverá ocorrer em até 2 (dois) anos da data da entrada em vigor da estrutura regimental da ANPD. <a href="../../../_Ato2019-2022/2019/Lei/L13853.htm#art2">(Incluído pela Lei nº 13.853, de 2019)</a></span> <strike><a href="../../../_Ato2019-2022/2022/Mpv/mpv1124.htm#art9">(Revogado pela Medida Provisória nº 1.124, de 2022)</a></strike> <a href="../../../_Ato2019-2022/2022/Lei/L14460.htm#art9">(Revogado pela Lei nº 14.460, de 2022)</a></p>
<p><span style="text-decoration:line-through">§ 3º O provimento dos cargos e das funções necessários à criação e à atuação da ANPD está condicionado à expressa autorização física e financeira na lei orçamentária anual e à permissão na lei de diretrizes orçamentárias. <a href="../../../_Ato2019-2022/2019/Lei/L13853.htm#art2">(Incluído pela Lei nº 13.853, de 2019)</a></span> <strike><a href="../../../_Ato2019-2022/2022/Mpv/mpv1124.htm#art9">(Revogado pela Medida Provisória nº 1.124, de 2022)</a></strike> <a href="../../../_Ato2019-2022/2022/Lei/L14460.htm#art9">(Revogado pela Lei nº 14.460, de 2022)</a></p>
<p>Art. 55-A. Fica criada a Agência Nacional de Proteção de Dados (ANPD), autarquia de natureza especial vinculada ao Ministério da Justiça e Segurança Pública, dotada de autonomia funcional, técnica, decisória, administrativa e financeira, com patrimônio próprio e com sede e foro no Distrito Federal, nos termos da <a href="../../../_Ato2019-2022/2019/Lei/L13848.htm">Lei nº 13.848, de 25 de junho de 2019</a>. <a href="../../../_Ato2023-2026/2026/Lei/L15352.htm#art1">(Redação dada pela Lei nº 15.452, de 2026)</a></p>
<p><strike>Art. 55-B. É assegurada autonomia técnica e decisória à ANPD. <a href="../../../_Ato2019-2022/2019/Lei/L13853.htm#art2">(Incluído pela Lei nº 13.853, de 2019)</a></strike> <strike><a href="../../../_Ato2019-2022/2022/Mpv/mpv1124.htm#art9">(Revogado pela Medida Provisória nº 1.124, de 2022)</a></strike> <a href="../../../_Ato2019-2022/2022/Lei/L14460.htm#art9">(Revogado pela Lei nº 14.460, de 2022)</a></p>
<p>Art. 55-C. A ANPD é composta de: <a href="../../../_Ato2019-2022/2019/Lei/L13853.htm#art2">(Incluído pela Lei nº 13.853, de 2019)</a></p>
<p><span style="text-decoration:line-through">V - órgão de assessoramento jurídico próprio; e <a href="../../../_Ato2019-2022/2019/Lei/L13853.htm#art2">(Incluído pela Lei nº 13.853, de 2019)</a></span></p>
<p><strike>V - Procuradoria; e <a href="../../../_Ato2019-2022/2022/Mpv/mpv1124.htm#art7">(Redação dada pela Medida Provisória nº 1.124, de 2022)</a></strike></p>
<p>V - (revogado); <a href="../../../_Ato2019-2022/2022/Lei/L14460.htm#art7">(Redação dada pela Lei nº 14.460, de 2022)</a></p>
<p>V-A - Procuradoria; <a href="../../../_Ato2023-2026/2026/Lei/L15352.htm#art1">(Redação dada pela Lei nº 15.352, de 2026)</a></p>`;

/** The Senado record's changed-by relations for these provisions (record 27457334, trimmed). */
const lgpdRecord = senadoRecord({
  id: '27457334',
  identificacao: {
    tipo: 'LEI-n',
    descricao: 'Lei Numerada',
    numero: '13709',
    norma: 'LEI-13709-2018-08-14',
    normaNome: 'Lei nº 13.709 de 14/08/2018',
    dataassinatura: '14/08/2018',
  },
  vides: {
    vide: [
      {
        codnormaposterior: '30762959',
        nomeNormaPosterior: 'Medida Provisória nº 869 de 27/12/2018',
        datAssinatura: '27/12/2018',
        datapub: '28/12/2018',
        comentario: 'Declaração de Alteração Provisória',
        itens: {
          item: [
            { dispositivo: 'Art. 7, § 1 ', comentario: 'Revogação' },
            { dispositivo: 'Art. 7, § 2 ', comentario: 'Revogação' },
            { dispositivo: 'Art. 26, § 1 ', comentario: 'Alteração' },
            { dispositivo: 'Art. 55-B, caput ', comentario: 'Acréscimo' },
          ],
        },
      },
      {
        codnormaposterior: '31172769',
        nomeNormaPosterior: 'Lei nº 13.853 de 08/07/2019',
        datAssinatura: '08/07/2019',
        datapub: '09/07/2019',
        comentario: 'Declaração de Alteração Permanente',
        itens: {
          item: [
            { dispositivo: 'Art. 7, § 1 ', comentario: 'Revogação' },
            { dispositivo: 'Art. 7, § 2 ', comentario: 'Revogação' },
            { dispositivo: 'Art. 26, § 1, Inciso 5 ', comentario: 'Acréscimo' },
            { dispositivo: 'Art. 55-A, § 1 ', comentario: 'Acréscimo' },
            { dispositivo: 'Art. 55-A, § 2 ', comentario: 'Acréscimo' },
            { dispositivo: 'Art. 55-A, § 3 ', comentario: 'Acréscimo' },
            { dispositivo: 'Art. 55-B, caput ', comentario: 'Acréscimo' },
          ],
        },
      },
      {
        codnormaposterior: '36512455',
        nomeNormaPosterior: 'Lei nº 14.460 de 25/10/2022',
        datAssinatura: '25/10/2022',
        datapub: '26/10/2022',
        comentario: 'Declaração de Alteração Permanente',
        itens: {
          item: [
            { dispositivo: 'Art. 55-A, caput ', comentario: 'Alteração' },
            { dispositivo: 'Art. 55-A, § 1 ', comentario: 'Revogação' },
            { dispositivo: 'Art. 55-A, § 2 ', comentario: 'Revogação' },
            { dispositivo: 'Art. 55-A, § 3 ', comentario: 'Revogação' },
            { dispositivo: 'Art. 55-B, caput ', comentario: 'Revogação' },
            { dispositivo: 'Art. 55-C, caput, Inciso 5 ', comentario: 'Revogação' },
            { dispositivo: 'Art. 55-C, caput, Inciso 5-A ', comentario: 'Acréscimo' },
          ],
        },
      },
    ],
  },
});

const lgpdLastModified = 'Thu, 23 Apr 2026 23:33:33 GMT';
const revokedBy14460 = { id: '36512455', name: 'Lei nº 14.460 de 25/10/2022', date: '2022-10-26' };
const revokedBy13853 = { id: '31172769', name: 'Lei nº 13.853 de 08/07/2019', date: '2019-07-09' };

it('pins the default revoked outcome for struck LGPD provisions that keep a revocation note', async () => {
  servePlanalto(lgpdPlanalto, lgpdLastModified);
  const result = await readText(
    lgpdRecord,
    { articles: ['Art. 55-A, § 1º', 'Art. 55-B', 'Art. 55-A'] },
    signal,
  );
  expect(result).toMatchObject({
    kind: 'selected',
    source: 'planalto',
    source_date: '2026-04-23',
    selections: [
      {
        status: 'revoked',
        address: 'Art. 55-A, § 1º',
        revoking_act: revokedBy14460,
        markdown: `§ 1º. [(Revogado pela Lei nº 14.460, de 2022)](<${lei14460}#art9>)`,
      },
      {
        status: 'revoked',
        address: 'Art. 55-B',
        revoking_act: revokedBy14460,
        markdown: `Art. 55-B. [(Revogado pela Lei nº 14.460, de 2022)](<${lei14460}#art9>)`,
      },
      {
        status: 'found',
        address: 'Art. 55-A',
        markdown: expect.stringContaining('Agência Nacional'),
      },
    ],
  });
});

it.each([
  ['default', false],
  ['include_superseded', true],
] as const)('decides LGPD revocations from the current text in %s mode', async (_mode, include) => {
  servePlanalto(lgpdPlanalto, lgpdLastModified);
  const articles = [
    'Art. 55-A, § 1º',
    'Art. 55-A, § 2º',
    'Art. 55-A, § 3º',
    'Art. 55-B',
    'Art. 7º, § 1º',
    'Art. 7º, § 2º',
    'Art. 55-C, V',
    'Art. 55-A',
    'Art. 7º, § 3º',
  ];
  const result = await readText(lgpdRecord, { articles, include_superseded: include }, signal);
  if (result.kind !== 'selected') throw new Error(`Expected selections, got ${result.kind}`);
  const [p1, p2, p3, b, s1, s2, v, article, s3] = result.selections;
  for (const [selection, address, act] of [
    [p1, 'Art. 55-A, § 1º', revokedBy14460],
    [p2, 'Art. 55-A, § 2º', revokedBy14460],
    [p3, 'Art. 55-A, § 3º', revokedBy14460],
    [b, 'Art. 55-B', revokedBy14460],
    [s1, 'Art. 7º, § 1º', revokedBy13853],
    [s2, 'Art. 7º, § 2º', revokedBy13853],
    [v, 'Art. 55-C, V', revokedBy14460],
  ] as const)
    expect(selection).toMatchObject({
      status: 'revoked',
      address,
      revoking_act: act,
      reason: 'Senado records an explicit revocation before or on the source date.',
    });
  expect(v).toMatchObject({
    markdown: expect.stringContaining(
      `V - (revogado); [(Redação dada pela Lei nº 14.460, de 2022)](<${lei14460}#art7>)`,
    ),
  });
  expect(article).toMatchObject({ status: 'found', markdown: expect.stringContaining('Agência') });
  expect(article).not.toHaveProperty('markdown', expect.stringContaining('§ 1º'));
  expect(s3).toMatchObject({
    status: 'found',
    markdown: expect.stringMatching(/^§ 3º O tratamento/),
  });
  const notes = [p1, b, s1, v].map((selection) =>
    selection && 'markdown' in selection ? selection.markdown : undefined,
  );
  if (!include) {
    expect(notes).toEqual([
      `§ 1º. [(Revogado pela Lei nº 14.460, de 2022)](<${lei14460}#art9>)`,
      `Art. 55-B. [(Revogado pela Lei nº 14.460, de 2022)](<${lei14460}#art9>)`,
      `§ 1º [(Revogado)](<https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2018/lei/l13709.htm#art3>). [(Redação dada pela Lei nº 13.853, de 2019)](<${lei13853}>)`,
      `V - (revogado); [(Redação dada pela Lei nº 14.460, de 2022)](<${lei14460}#art7>)`,
    ]);
    return;
  }
  expect(notes[0]).toMatch(
    /^<del>§ 1º A natureza jurídica da ANPD[\s\S]*<\/del>[\s\S]*\[\(Revogado pela Lei nº 14\.460, de 2022\)\]/u,
  );
  /** Both struck wordings print before the note, including the MP 869 one printed far above it. */
  expect(notes[1]).toMatch(
    /^<del>Art\. 55-B\. É assegurada autonomia técnica à ANPD\.[\s\S]*Medida Provisória nº 869[\s\S]*<\/del>\n\n<del>Art\. 55-B\. É assegurada autonomia técnica e decisória[\s\S]*<\/del>[\s\S]*\[\(Revogado pela Lei nº 14\.460, de 2022\)\]/u,
  );
  expect(notes[2]).toMatch(
    /^<del>§ 1º Nos casos de aplicação[\s\S]*<\/del>[\s\S]*\n\n§ 1º \[\(Revogado\)\][\s\S]*Lei nº 13\.853/u,
  );
  expect(notes[3]).toMatch(
    /^<del>V - órgão de assessoramento[\s\S]*\n\n<del>V - Procuradoria; e[\s\S]*\n\nV - \(revogado\);/u,
  );
  expect(notes[3]).not.toContain('V-A');
});

it('keeps struck predecessors when the revocation note precedes them', async () => {
  const [caput, struck, note] = lgpdPlanalto
    .split('\n')
    .filter((line) => /^<p>Art\. 7º|§ 1º Nos casos|^<p>§ 1º <a/u.test(line));
  if (!caput || !struck || !note) throw new Error('The LGPD fixture lost Art. 7º, § 1º.');
  servePlanalto(
    `<meta charset="utf-8"><p>LEI Nº 13.709, DE 14 DE AGOSTO DE 2018</p>${caput}${note}${struck}`,
    lgpdLastModified,
  );
  for (const include of [false, true]) {
    const result = await readText(
      lgpdRecord,
      { articles: ['Art. 7º, § 1º'], include_superseded: include },
      signal,
    );
    expect(result).toMatchObject({
      selections: [{ status: 'revoked', revoking_act: revokedBy13853 }],
    });
    const [selection] = result.kind === 'selected' ? result.selections : [];
    const markdown = selection && 'markdown' in selection ? selection.markdown : '';
    expect(markdown).toMatch(/^§ 1º \[\(Revogado\)\]/u);
    expect(markdown.includes('<del>§ 1º Nos casos')).toBe(include);
  }
});

it('reports struck-only LGPD wording as missing from the current text in both modes', async () => {
  servePlanalto(lgpdPlanalto, lgpdLastModified);
  const articles = ['Art. 26, § 1º, VI'];
  const current = await readText(lgpdRecord, { articles }, signal);
  expect(current).toMatchObject({
    selections: [
      {
        status: 'not_found',
        reason: 'No matching provision appears in the served text.',
      },
    ],
  });
  expect(current.kind === 'selected' && current.selections[0]).not.toHaveProperty('markdown');
  const history = await readText(lgpdRecord, { articles, include_superseded: true }, signal);
  expect(history).toMatchObject({
    selections: [
      {
        status: 'not_found',
        reason: 'Only struck wording of this provision appears in the served text.',
        markdown: expect.stringMatching(
          /^<del>VI - nos casos em que os dados forem acessíveis publicamente[\s\S]*Medida Provisória nº 869, de 2018[\s\S]*<\/del>$/u,
        ),
      },
    ],
  });
});

/** Paragraphs trimmed from Planalto's consolidated Lei 8.112/1990 (l8112cons.htm, Last-Modified 2026-04-23). */
const servidoresPlanalto = `<meta charset="utf-8"><p>LEI Nº 8.112, DE 11 DE DEZEMBRO DE 1990</p>
<p><strike>Art. 19. O ocupante de cargo de provimento efetivo fica sujeito a 40 (quarenta) horas semanais de trabalho, salvo quando a lei estabelecer duração diversa.</strike></p>
<p><strike>Parágrafo único. Além do cumprimento do estabelecido neste artigo, o exercício de cargo em comissão exigirá de seu ocupante integral dedicação ao serviço, podendo o servidor ser convocado sempre que houver interesse da administração.</strike></p>
<p>Art. 19. Os servidores cumprirão jornada de trabalho fixada em razão das atribuições pertinentes aos respectivos cargos, respeitada a duração máxima do trabalho semanal de quarenta horas e observados os limites mínimo e máximo de seis horas e oito horas diárias, respectivamente. <a href="L8270.htm#art22">(Redação dada pela Lei nº 8.270, de 17.12.91)</a></p>
<p>§ 1<sup><u>o</u></sup> O ocupante de cargo em comissão ou função de confiança submete-se a regime de integral dedicação ao serviço, observado o disposto no art. 120, podendo ser convocado sempre que houver interesse da Administração. <a href="L9527.htm#art1">(Redação dada pela Lei nº 9.527, de 10.12.97)</a></p>
<p>Art. 40. Vencimento é a retribuição pecuniária pelo exercício de cargo público, com valor fixado em lei.</p>
<p><small><strike>Parágrafo único. Nenhum servidor receberá, a título de vencimento, importância inferior ao salário-mínimo.</strike> <a href="../_Ato2007-2010/2008/Mpv/431.htm#art174"><strike>(Revogado pela Medida Provisória nº 431, de 2008)</strike>.</a></small> <a href="../_Ato2007-2010/2008/Lei/L11784.htm#art176">(Revogado pela Lei nº 11.784, de 2008)</a></p>
<p>Art. 218. Ocorrendo habilitação de vários titulares à pensão, o seu valor será distribuído em partes iguais entre os beneficiários habilitados. <a href="../_Ato2015-2018/2015/Lei/L13135.htm#art3">(Redação dada pela Lei nº 13.135, de 2015)</a></p>
<p>§ 1<u><sup>o</sup></u> <a href="../_Ato2015-2018/2015/Lei/L13135.htm#art7ib">(Revogado)</a>. <a href="../_Ato2015-2018/2015/Lei/L13135.htm#art3">(Redação dada pela Lei nº 13.135, de 2015)</a></p>
<p><strike>Art. 233. Consideram-se como de necessidade temporária de excepcional interesse público as contratações que visem a: </strike> <small><a href="L8745cons.htm#18">(Revogado pela Lei nº 8.745, de 9.12.93)</a></small></p>
<p><strike>§ 3° O recrutamento será feito mediante processo seletivo simplificado, sujeito a ampla divulgação em jornal de grande circulação, exceto nas hipóteses dos incisos III e VI</strike><small>. <a href="L8745cons.htm#18">(Revogado pela Lei nº 8.745, de 9.12.93)</a></small></p>`;

/** The Senado record's changed-by relations for these provisions (record 549988, trimmed). */
const servidoresRecord = senadoRecord({
  id: '549988',
  identificacao: {
    tipo: 'LEI-n',
    descricao: 'Lei Numerada',
    numero: '8112',
    norma: 'LEI-8112-1990-12-11',
    normaNome: 'Lei nº 8.112 de 11/12/1990',
    dataassinatura: '11/12/1990',
  },
  vides: {
    vide: [
      {
        codnormaposterior: '550146',
        nomeNormaPosterior: 'Lei nº 8.270 de 17/12/1991',
        datAssinatura: '17/12/1991',
        datapub: '19/12/1991',
        comentario: 'Declaração de Alteração Permanente',
        itens: {
          item: [
            { dispositivo: 'Art. 19 ', comentario: 'Alteração' },
            { dispositivo: 'Art. 19, § 1 ', comentario: 'Acréscimo' },
            { dispositivo: 'Art. 19, Parágrafo Único ', comentario: 'Revogação' },
          ],
        },
      },
      {
        codnormaposterior: '582206',
        nomeNormaPosterior: 'Lei nº 11.784 de 22/09/2008',
        datAssinatura: '22/09/2008',
        datapub: '23/09/2008',
        comentario: 'Declaração de Alteração Permanente',
        itens: { item: { dispositivo: 'Art. 40, Parágrafo Único ', comentario: 'Alteração' } },
      },
      {
        codnormaposterior: '584947',
        nomeNormaPosterior: 'Lei nº 13.135 de 17/06/2015',
        datAssinatura: '17/06/2015',
        datapub: '18/06/2015',
        comentario: 'Declaração de Alteração Permanente',
        itens: { item: { dispositivo: 'Art. 218, § 1 ', comentario: 'Revogação' } },
      },
    ],
  },
});

it.each([
  ['default', false],
  ['include_superseded', true],
] as const)(
  'reads Lei 8.112 revocation notes and struck wording in %s mode',
  async (_mode, include) => {
    servePlanalto(servidoresPlanalto, 'Thu, 23 Apr 2026 23:00:45 GMT');
    const result = await readText(
      servidoresRecord,
      {
        articles: [
          'Art. 19, parágrafo único',
          'Art. 40, parágrafo único',
          'Art. 218, § 1º',
          'Art. 233, § 3º',
        ],
        include_superseded: include,
      },
      signal,
    );
    if (result.kind !== 'selected') throw new Error(`Expected selections, got ${result.kind}`);
    const [hours, salary, pension, hiring] = result.selections;
    expect(hours).toMatchObject({
      status: 'revoked',
      address: 'Art. 19, Parágrafo único',
      revoking_act: { id: '550146', date: '1991-12-19' },
    });
    expect(hours && 'markdown' in hours ? hours.markdown : undefined).toBe(
      include
        ? '<del>Parágrafo único. Além do cumprimento do estabelecido neste artigo, o exercício de cargo em comissão exigirá de seu ocupante integral dedicação ao serviço, podendo o servidor ser convocado sempre que houver interesse da administração.</del>'
        : undefined,
    );
    expect(salary).toMatchObject({
      status: 'found',
      address: 'Art. 40, Parágrafo único',
      markdown: include
        ? expect.stringMatching(
            /^<del>Parágrafo único\. Nenhum servidor[\s\S]*Lei nº 11\.784, de 2008/u,
          )
        : expect.stringMatching(
            /^Parágrafo único\. \[\.\]\([^)]+\)\s+\[\(Revogado pela Lei nº 11\.784/u,
          ),
    });
    expect(pension).toMatchObject({
      status: 'revoked',
      address: 'Art. 218, § 1º',
      revoking_act: { id: '584947', date: '2015-06-18' },
      markdown: expect.stringMatching(/^§ 1<u><sup>o<\/sup><\/u> \[\(Revogado\)\]/u),
    });
    expect(hiring).toMatchObject({
      status: 'found',
      address: 'Art. 233, § 3º',
      markdown: include
        ? expect.stringMatching(
            /^<del>§ 3° O recrutamento[\s\S]*<\/del>\. \[\(Revogado pela Lei nº 8\.745/u,
          )
        : expect.stringMatching(/^§ 3°\. \[\(Revogado pela Lei nº 8\.745, de 9\.12\.93\)\]/u),
    });
  },
);

it('renders each Planalto block of a selection once when struck notes are adjacent', async () => {
  servePlanalto(
    `<meta charset="utf-8"><p>LEI Nº 8.213, DE 24 DE JULHO DE 1991</p>
<p>Art. 24. Período de carência é o número mínimo de contribuições mensais indispensáveis para que o beneficiário faça jus ao benefício, consideradas a partir do transcurso do primeiro dia dos meses de suas competências.</p>
<p><strike>Parágrafo único. Havendo perda da qualidade de segurado, as contribuições anteriores a essa data só serão computadas para efeito de carência depois que o segurado contar, a partir da nova filiação à Previdência Social, com, no mínimo, 1/3 (um terço) do número de contribuições exigidas para o cumprimento da carência definida para o benefício a ser requerido. <a href="../_Ato2004-2006/2005/Mpv/242.htm#art3">(Vide Medida Provisória nº 242, de 2005)</a></strike> <strike><a href="../_Ato2015-2018/2016/Mpv/mpv739.htm#art11">(Revogado pela Medida Provisória nº 739, de 2016)</a></strike> <a href="../_Ato2015-2018/2016/Congresso/adc-058-mpv739.htm">(Vigência encerrada)</a></p>
<p><strike>Parágrafo único. Havendo perda da qualidade de segurado, as contribuições anteriores a essa data só serão computadas para efeito de carência depois que o segurado contar, a partir da nova filiação à Previdência Social, com, no mínimo, 1/3 (um terço) do número de contribuições exigidas para o cumprimento da carência definida para o benefício a ser requerido.</strike> <a href="../_Ato2004-2006/2005/Mpv/242.htm#art3">(Vide Medida Provisória nº 242, de 2005)</a> <a href="../_Ato2015-2018/2017/Mpv/mpv767.htm#art12">(Revogado pela Medida Provisória nº 767, de 2017)</a> <a href="../_Ato2015-2018/2017/Lei/L13457.htm#art13">(Revogado pela lei nº 13.457, de 2017)</a></p>
<p>Art. 25. A concessão das prestações pecuniárias do Regime Geral de Previdência Social depende dos seguintes períodos de carência, ressalvado o disposto no art. 26:</p>`,
    'Tue, 08 Sep 2026 14:20:44 GMT',
  );
  const norm = { ...record, number: '8213', date_signed: '1991-07-24', publications: [] };
  for (const include of [false, true]) {
    const result = await readText(
      norm,
      { articles: ['Art. 24, parágrafo único'], include_superseded: include },
      signal,
    );
    expect(result).toMatchObject({ selections: [{ status: 'found' }] });
    const [selection] = result.kind === 'selected' ? result.selections : [];
    const markdown = selection && 'markdown' in selection ? (selection.markdown ?? '') : '';
    expect(markdown.split('(Vigência encerrada)')).toHaveLength(2);
    expect(markdown.split('lei nº 13.457')).toHaveLength(2);
  }
});

/** CLT Art. 18 trimmed from Planalto's decreto-lei/del5452.htm: three struck versions, the last with its revocation note. */
const cltArt18 = {
  1940: `<p><strike>Art. 18. A prova da profissão será feita por meio de diploma da escola profissional oficial ou fiscalizada, por atestados passados pelos empregadores, pelos sindicatos reconhecidos, ou por duas pessoas portadoras de carteira profissional, que exerçam a profissão declarada.</strike></p>
<p><strike>§ 1º Em se tratando de profissão oficialmente regulamentada, será necessária a prova de habilitação profissional do declarante.</strike></p>`,
  1967: `<p><strike>Art. 18 Para a emissão da Carteira Profissional não é obrigatória a anotação da profissão a que se referem as <a href="#art16">itens 3 e 4 do art. 16</a>. Será feita, entretanto, se apresentado um dos seguintes documentos: <a href="Del0229.htm#art18">(Redação dada pelo Decreto-Lei nº 229, de 1967)</a></strike></p>
<p><strike>I - Diploma de escola oficial ou reconhecida; <a href="Del0229.htm#art18">(Incluído pelo Decreto-Lei nº 229, de 1967)</a></strike></p>`,
  1969: `<p><strike>Art. 18 - A anotação da profissão na Carteira de Trabalho e Previdência Social só será feita se o interessado apresentar um dos seguintes documento. <a href="1965-1988/Del0926.htm#art3">(Redação dada pelo Decreto-lei nº 926, de 10.10.1969)</a></strike><a href="Del0926.htm#art18">)</a><strike><a href="../MPV/1988-1989/089.htm#art11">(Revogado pela Medida provisória nº 89, de 1989)</a></strike> <a href="../LEIS/L7855.htm#art13">(Revogado pela Lei nº 7.855, de 1989)</a></p>
<p><strike>I - diploma de escola oficial ou reconhecida; <a href="1965-1988/Del0926.htm#art3">(Redação dada pelo Decreto-lei nº 926, de 10.10.1969)</a></strike></p>`,
};
const cltArt19 = `<p><strike>Art. 19 - Além do interessado, o empregador ou o sindicato poderão solicitar a emissão da Carteira de Trabalho e Previdência Social.</strike> <a href="../LEIS/L7855.htm#art13">(Revogado pela Lei nº 7.855, de 24.10.1989)</a></p>`;
const clt = { ...record, type: 'DEL', number: '5452', date_signed: '1943-05-01', publications: [] };

it.each([
  ['page', [cltArt18[1940], cltArt18[1967], cltArt18[1969]]],
  ['reversed', [cltArt18[1969], cltArt18[1967], cltArt18[1940]]],
])(
  'keeps every struck version of a note-only provision Senado does not revoke (%s order)',
  async (_order, versions) => {
    const page = `<meta charset="utf-8"><p>DECRETO-LEI Nº 5.452, DE 1º DE MAIO DE 1943</p>${versions.join('\n')}\n${cltArt19}`;
    servePlanalto(page, 'Fri, 09 Oct 2026 16:17:04 GMT');
    const wordings = [
      'Art. 18. A prova da profissão',
      '§ 1º Em se tratando de profissão',
      'Art. 18 Para a emissão da Carteira Profissional',
      'I - Diploma de escola oficial',
      'Art. 18 - A anotação da profissão',
      'I - diploma de escola oficial',
    ].toSorted((a, b) => page.indexOf(a) - page.indexOf(b));
    for (const include of [false, true]) {
      const result = await readText(
        clt,
        { articles: ['Art. 18'], include_superseded: include },
        signal,
      );
      expect(result).toMatchObject({ selections: [{ status: 'found', address: 'Art. 18' }] });
      const [selection] = result.kind === 'selected' ? result.selections : [];
      const markdown = selection && 'markdown' in selection ? (selection.markdown ?? '') : '';
      expect(markdown.split('(Revogado pela Lei nº 7.855, de 1989)')).toHaveLength(2);
      expect(markdown).not.toContain('Art. 19');
      if (!include) {
        expect(markdown).not.toContain('<del>');
        continue;
      }
      /** Each struck wording prints once, in page order. */
      for (const wording of wordings) expect(markdown.split(wording), wording).toHaveLength(2);
      const positions = wordings.map((wording) => markdown.indexOf(wording));
      expect(positions).toEqual(positions.toSorted((a, b) => a - b));
    }
  },
);

/** CF and ADCT both number an Art. 40 and an Art. 102 (trimmed from constituicao.htm). */
const constitutionScopes = `<meta charset="utf-8"><p>CONSTITUIÇÃO DA REPÚBLICA FEDERATIVA DO BRASIL DE 1988</p>
<p><strike>Art. 40. O servidor será aposentado:</strike></p>
<p><strike>II - compulsoriamente, aos setenta anos de idade, com proventos proporcionais ao tempo de serviço;</strike></p>
<p>Art. 40. O regime próprio de previdência social dos servidores titulares de cargos efetivos terá caráter contributivo e solidário. <a href="emendas/emc/emc103.htm#art1">(Redação dada pela Emenda Constitucional nº 103, de 2019)</a></p>
<p>Art. 102. Compete ao Supremo Tribunal Federal, precipuamente, a guarda da Constituição, cabendo-lhe:</p>
<p><strike>Parágrafo único. A argüição de descumprimento de preceito fundamental, decorrente desta Constituição, será apreciada pelo Supremo Tribunal Federal, na forma da lei.</strike></p>
<blockquote><p align="center"><b><a name="adct"></a>ATO DAS DISPOSIÇÕES CONSTITUCIONAIS TRANSITÓRIAS</b></p></blockquote>
<div><p>Art. 40. É mantida a Zona Franca de Manaus, com suas características de área livre de comércio, de exportação e importação, e de incentivos fiscais, pelo prazo de vinte e cinco anos, a partir da promulgação da Constituição.</p>
<p>Art. 102. Enquanto viger o regime especial previsto nesta Emenda Constitucional, pelo menos 50% (cinquenta por cento) dos recursos forem destinados ao pagamento dos precatórios em mora serão utilizados no pagamento segundo a ordem cronológica de apresentação.</p>
<p><strike>Parágrafo único. A aplicação dos recursos remanescentes, por opção a ser exercida por Estados, Distrito Federal e Municípios, poderá ser destinada ao pagamento mediante acordos diretos.</strike></p></div>`;
const constitution = {
  ...record,
  id: '579494',
  type: 'CON',
  number: undefined,
  date_signed: '1988-10-05',
  publications: [],
};

it('reads struck-only wording from the one scope that prints it and names a scope conflict', async () => {
  servePlanalto(constitutionScopes, 'Fri, 04 Dec 2026 12:00:00 GMT');
  const articles = ['Art. 40, II', 'Art. 102, parágrafo único', 'ADCT, Art. 102, parágrafo único'];
  const current = await readText(constitution, { articles }, signal);
  const missing = {
    status: 'not_found',
    reason: 'No matching provision appears in the served text.',
  };
  expect(current).toMatchObject({ selections: [missing, missing, missing] });
  if (current.kind !== 'selected') throw new Error('Expected selected text.');
  for (const selection of current.selections) expect(selection).not.toHaveProperty('markdown');
  const history = await readText(constitution, { articles, include_superseded: true }, signal);
  const struckOnly = 'Only struck wording of this provision appears in the served text.';
  expect(history).toMatchObject({
    selections: [
      {
        status: 'not_found',
        reason: struckOnly,
        markdown:
          '<del>II - compulsoriamente, aos setenta anos de idade, com proventos proporcionais ao tempo de serviço;</del>',
      },
      {
        status: 'not_found',
        reason:
          'Struck wording of this address appears in more than one scope. Qualify the address with its scope.',
      },
      {
        status: 'not_found',
        reason: struckOnly,
        markdown: expect.stringMatching(
          /^<del>Parágrafo único\. A aplicação dos recursos[^<]*<\/del>$/u,
        ),
      },
    ],
  });
  expect(history.kind === 'selected' && history.selections[1]).not.toHaveProperty('markdown');
});

/** Lines trimmed from captured Planalto consolidated pages, each under its enclosing caption. */
it.each([
  [
    'LGPD Art. 55-C, V: marker, semicolon, publisher note',
    '<p>Art. 55-C. A ANPD é composta de:</p><p>V - (revogado); <a href="L14460.htm#art7">(Redação dada pela Lei nº 14.460, de 2022)</a></p>',
    'Art. 55-C, V',
    true,
  ],
  [
    'LGPD Art. 7º, § 2º: marker, period, note, trailing Vigência',
    '<p>Art. 7º O tratamento de dados pessoais somente poderá ser realizado nas seguintes hipóteses:</p><p>§ 2º <a href="#art3">(Revogado)</a>. <a href="L13853.htm#art2">(Redação dada pela Lei nº 13.853, de 2019)</a> <a href="#art65..">Vigência</a></p>',
    'Art. 7º, § 2º',
    true,
  ],
  [
    'Código Civil Art. 757: marker and trailing Vigência',
    '<p>Art. 757. <a href="L15040.htm#art133">(Revogado pela Lei nº 15.040, de 2024)</a> <a href="L15040.htm#art134">Vigência</a></p>',
    'Art. 757',
    true,
  ],
  [
    'CPC Art. 1.042, I: spaced marker split across a link',
    '<p>Art. 1.042. Cabe agravo contra decisão do presidente ou do vice-presidente do tribunal recorrido que inadmitir recurso extraordinário ou recurso especial, salvo quando fundada na aplicação de entendimento firmado em regimes de repercussão geral, de relevância da questão de direito federal infraconstitucional ou de julgamento de recursos repetitivos. <a href="l15484.htm#art3">(Redação dada pela Lei nº 15.484, de 2026)</a> <a href="l15484.htm#art7">Vigência</a></p><p><span style="text-decoration:line-through"><a name="art1042i."></a></span> I &#8211; ( <a href="L13256.htm#art3">Revogado</a> ); <a href="L13256.htm#art2">(Redação dada pela Lei nº 13.256, de 2016)</a></p>',
    'Art. 1042, I',
    true,
  ],
  [
    'CTN Art. 93: marker and Produção de efeito',
    '<p>Art. 93. <a href="LCP/Lcp143.htm#art6">(Revogado pela Lei Complementar nº 143, de 2013)</a> <a href="LCP/Lcp143.htm#art7">(Produção de efeito)</a></p>',
    'Art. 93',
    true,
  ],
  [
    'CLT Art. 11, II: lowercase marker and two notes',
    '<p>Art. 11. A pretensão quanto a créditos resultantes das relações de trabalho prescreve em cinco anos para os trabalhadores urbanos e rurais, até o limite de dois anos após a extinção do contrato de trabalho. <a href="L13467.htm#art1">(Redação dada pela Lei nº 13.467, de 2017)</a> <a href="L13467.htm#art6">(Vigência)</a></p><p>II - (revogado). <a href="L13467.htm#art1">(Redação dada pela Lei nº 13.467, de 2017)</a> <a href="L13467.htm#art6">(Vigência)</a></p>',
    'Art. 11, II',
    true,
  ],
  [
    'Código Civil Art. 3º, I: spaced semicolon',
    '<p>Art. 3 <sup><u>o</u></sup> São absolutamente incapazes de exercer pessoalmente os atos da vida civil os menores de 16 (dezesseis) anos. <a href="L13146.htm#art114">(Redação dada pela Lei nº 13.146, de 2015)</a> <a href="L13146.htm#art127">(Vigência)</a></p><p>I - <a href="L13146.htm#art123"> (Revogado) </a> ; <a href="L13146.htm#art114"> (Redação dada pela Lei nº 13.146, de 2015) </a> <a href="L13146.htm#art127"> (Vigência) </a></p>',
    'Art. 3º, I',
    true,
  ],
  [
    'CLT Art. 235-D, I: bare marker',
    '<p>Art. 235-D. Nas viagens de longa distância com duração superior a 7 (sete) dias, o repouso semanal será de 24 (vinte e quatro) horas por semana ou fração trabalhada.</p><p>I - revogado; <a href="L13103.htm#art6">(Redação dada pela Lei nº 13.103, de 2015)</a> <a href="Del4657.htm#art1">(Vigência)</a></p>',
    'Art. 235-D, I',
    true,
  ],
  [
    'ADCT Art. 76, § 1º: bare Produção de efeitos',
    '<p>Art. 76. São desvinculados de órgão, fundo ou despesa, até 31 de dezembro de 2032, 30% (trinta por cento) da arrecadação da União relativa às contribuições sociais. <a href="emc135.htm#art2">(Redação dada pela Emenda Constitucional nº 135, de 2024)</a></p><p>§ 1º (Revogado). <a href="emc93.htm#art1"> (Redação dada pela Emenda constitucional nº 93, de 2016) </a> <a href="emc93.htm#art3"> Produção de efeitos </a></p>',
    'Art. 76, § 1º',
    true,
  ],
  [
    'CPC Art. 100, parágrafo único: substantive wording that begins with Revogado',
    '<p>Art. 100. Deferido o pedido, a parte contrária poderá oferecer impugnação na contestação.</p><p>Parágrafo único. Revogado o benefício, a parte arcará com as despesas processuais que tiver deixado de adiantar e pagará, em caso de má-fé, até o décuplo de seu valor a título de multa, que será revertida em benefício da Fazenda Pública estadual ou federal e poderá ser inscrita em dívida ativa.</p>',
    'Art. 100, Parágrafo único',
    false,
  ],
  [
    'Código Penal Art. 88: substantive wording that begins with Revogado',
    '<p>Art. 88 - Revogado o livramento, não poderá ser novamente concedido, e, salvo quando a revogação resulta de condenação por outro crime anterior àquele benefício, não se desconta na pena o tempo em que esteve solto o condenado. <a href="L7209.htm#art88">(Redação dada pela Lei nº 7.209, de 11.7.1984)</a></p>',
    'Art. 88',
    false,
  ],
  [
    'a revocation mentioned after other wording',
    '<p>Art. 3º Mantém a regra (Revogado no dispositivo referido).</p>',
    'Art. 3º',
    false,
  ],
  [
    'Lei 8.112 Art. 233, § 3º: struck wording, period, revocation note',
    '<p><strike>Art. 233. Consideram-se como de necessidade temporária de excepcional interesse público as contratações que visem a: </strike> <a href="L8745cons.htm#18">(Revogado pela Lei nº 8.745, de 9.12.93)</a></p><p><strike>§ 3° O recrutamento será feito mediante processo seletivo simplificado, sujeito a ampla divulgação em jornal de grande circulação, exceto nas hipóteses dos incisos III e VI</strike><small>. <a href="L8745cons.htm#18">(Revogado pela Lei nº 8.745, de 9.12.93)</a></small></p>',
    'Art. 233, § 3º',
    true,
  ],
  [
    'CLT Art. 47-A: struck wording, revocation note, Vigência encerrada',
    '<p><strike>Art. 47-A. Fica sujeito à aplicação da multa prevista no <a href="#art634a">inciso II do caput do art. 634-A</a> o empregador que não informar os dados a que se refere o parágrafo único do <a href="#art41">art. 41</a>. <a href="mpv905.htm#art28">(Redação dada pela Medida Provisória nº 905, de 2019)</a></strike> <a href="mpv955.htm">(Revogado pela Medida Provisória n. 955, de 2020)</a> <a href="adc-113-mpv955.htm">Vigência encerrada</a></p>',
    'Art. 47-A',
    true,
  ],
  [
    'Marco Civil Art. 8º-A: struck wording and a rejection note',
    '<p><strike>Art. 8º-A Aos usuários, nas relações com os provedores de redes sociais, são assegurados os seguintes direitos, sem prejuízo do disposto na Seção I deste Capítulo: <a href="mpv1068.htm#art1">(Incluído pela Medida Provisória nº 1.068, de 2021)</a></strike> <a href="adc-58-mpv1068.htm"> (Rejeitada)</a></p>',
    'Art. 8º-A',
    true,
  ],
  [
    'CLT Art. 47: struck wording with only Vigência encerrada left',
    '<p><strike>Art. 47. Fica sujeito à aplicação da multa prevista no <a href="#art634a">inciso II do caput do art. 634-A</a>, acrescida de igual valor em cada reincidência, o empregador que mantiver empregado não registrado nos termos do disposto no <a href="#art41">art. 41</a>. <a href="mpv905.htm#art28">(Redação dada pela Medida Provisória nº 905, de 2019)</a></strike> <strike><a href="mpv955.htm">(Revogado pela Medida Provisória n. 955, de 2020)</a></strike> <a href="adc-113-mpv955.htm">Vigência encerrada</a></p>',
    'Art. 47',
    false,
  ],
] as const)('classifies %s', (_line, html, address, noteOnly) => {
  for (const historical of [false, true]) {
    const block = parseText(load(html), portal, historical).blocks.findLast(
      ({ provision }) => provision?.address === address,
    );
    expect(block, `${address} in ${historical ? 'historical' : 'default'} mode`).toBeDefined();
    expect(block?.noteOnly === true, historical ? 'historical' : 'default').toBe(noteOnly);
  }
});

/** Least CPU per parse across two batches of at least 20 ms. */
const parseMicros = (html: string) =>
  cpuPerCallMicros(() => parseText(load(html), portal, false), 2);

/** At most 2 µs of CPU per character for any single parse. */
const cpuMicrosPerCharacter = 2;

/**
 * Double from `base` to 64× `base`, re-timing the baseline beside each size and keeping the least
 * growth of two pairs. The bound allows 4× linear (256 at the full span) and stops a quadratic at
 * 8×, before the larger sizes run.
 */
function expectLinearParse(build: (characters: number) => string, base: number) {
  for (let size = base * 2; size <= base * 64; size *= 2) {
    const pairs = [0, 1].map(() => {
      const large = parseMicros(build(size));
      expect(large, `${size} characters`).toBeLessThan(size * cpuMicrosPerCharacter);
      return large / parseMicros(build(base));
    });
    expect(Math.min(...pairs), `${size} vs ${base} characters`).toBeLessThan(
      Math.max(32, (4 * size) / base),
    );
  }
}

/** Runs of characters the note grammar scans in one step; Bun's regex engine keeps them in its fast mode. */
it.each([
  [
    'a revocation marker left open over a digit run',
    (n: number) => `<p>Art. 1º (Revogado ${fill('1', n)}</p>`,
  ],
  ['repeated openers after an article label', (n: number) => `<p>Art. 1º ${fill('(', n)}x</p>`],
  [
    'repeated openers after struck wording',
    (n: number) => `<p><s>Art. 1º Texto.</s> ${fill('(', n)}x</p>`,
  ],
  [
    'a note left open after struck wording',
    (n: number) => `<p><s>Art. 1º Texto.</s> (${fill('a', n)}</p>`,
  ],
  [
    'one long line ending in a break',
    (n: number) => `<p>Art. 1º (Revogado ${fill('§1 x', n)}\ny</p>`,
  ],
  ['line breaks throughout', (n: number) => `<p>Art. 1º (Revogado${fill(' a \r\n', n)}</p>`],
])(
  'classifies %s in linear time from 5k to 320k characters',
  (_shape, build) => {
    expectLinearParse(build, 5_000);
  },
  0,
);

/**
 * One loop step per note token: past about 5,000 tokens Bun's regex engine drops to a slower linear
 * mode, so the growth span stays under it and the 80k line gets an absolute bound only.
 */
it.each([
  [
    'notes that fail at the end of the line',
    (n: number) => `<p>Art. 1º (Revogado)${fill(' (x)', n)} !</p>`,
  ],
  [
    'Vigência links that fail at the end',
    (n: number) => `<p>Art. 1º (Revogado)${fill(' Vigência', n)} !</p>`,
  ],
  [
    'Produção de efeito links that fail at the end',
    (n: number) => `<p>Art. 1º (Revogado)${fill(' Produção de efeito', n)} !</p>`,
  ],
  [
    'struck wording before notes that fail at the end',
    (n: number) => `<p><s>Art. 1º Texto.</s> (x)${fill(' (y)', n)} !</p>`,
  ],
  [
    'nested notes left open after struck wording',
    (n: number) => `<p><s>Art. 1º Texto.</s> (${fill('a(b)', n)}</p>`,
  ],
])(
  'classifies %s in linear time, and an 80k-character line within its CPU bound',
  (_shape, build) => {
    expectLinearParse(build, 256);
    expect(parseMicros(build(80_000))).toBeLessThan(80_000 * cpuMicrosPerCharacter);
  },
  0,
);

it('keeps surviving publisher notes as the printed boundary of a struck provision', () => {
  const html =
    '<p><strike>Art. 8º-A Aos usuários, nas relações com os provedores de redes sociais, são assegurados os seguintes direitos, sem prejuízo do disposto na Seção I deste Capítulo: <a href="mpv1068.htm#art1">(Incluído pela Medida Provisória nº 1.068, de 2021)</a></strike> <a href="adc-58-mpv1068.htm"> (Rejeitada)</a></p>';
  const [block] = parseText(load(html), portal, false).blocks;
  expect(block).toMatchObject({
    noteOnly: true,
    superseded: true,
    markdown:
      'Art. 8º-A. [ (Rejeitada)](<https://legis.senado.leg.br/norma/27457334/publicacao/adc-58-mpv1068.htm>)',
  });
});

/** A fake clock that never runs behind the real one, so source pacing never waits on an earlier interval. */
let captureClockMs = 0;

/** Serve captured bodies by URL; any other request is a 404, as for an absent Planalto candidate. */
function serveCaptures(routes: Record<string, { html: string; lastModified?: string }>) {
  captureClockMs = Math.max(captureClockMs, performance.now());
  vi.spyOn(performance, 'now').mockImplementation(() => (captureClockMs += 250));
  const fetchUpstream = vi.fn(async (input: URL) => {
    const route = routes[input.href];
    if (!route) return new Response('<html><title>404</title></html>', { status: 404 });
    return new Response(
      route.html,
      route.lastModified ? { headers: { 'Last-Modified': route.lastModified } } : {},
    );
  });
  vi.stubGlobal('fetch', fetchUpstream);
  return fetchUpstream;
}

const officeAlert =
  '<div class="alert alert-danger" role="alert" style="text-align:center;">Este texto não substitui o original publicado no Diário Oficial.</div>';
const wholeRevocation = 'Declaração de Revogação Permanente da Norma no Todo';

/** Lei 7.802/1989 (Senado 549678, trimmed): its Câmara compilation and whole-norm relations. */
const agrotoxicos = {
  id: '549678',
  identificacao: {
    tipo: 'LEI-n',
    descricao: 'Lei Numerada',
    numero: '7802',
    norma: 'LEI-7802-1989-07-11',
    normaNome: 'Lei nº 7.802 de 11/07/1989',
    dataassinatura: '11/07/1989',
  },
  publicacoes: {
    publicacao: {
      id: '34609069',
      tipo: 'ATMVACD',
      dispositivo: 'Compilação Monovigente na CD  ',
      idBinario: '34619887',
      mime: 'application/msword',
      temTexto: 'S',
      dataAtualizacao: '2021-09-30T13:59:05Z',
    },
  },
  vides: {
    vide: [
      {
        codnormaposterior: '36695472',
        nomeNormaPosterior: 'Lei nº 14.515 de 29/12/2022',
        datAssinatura: '29/12/2022',
        datapub: '30/12/2022',
        comentario: 'Declaração de Ressalva Permanente da Norma no todo',
        itens: null,
      },
      {
        codnormaposterior: '38039732',
        nomeNormaPosterior: 'Lei nº 14.785 de 27/12/2023',
        datAssinatura: '27/12/2023',
        datapub: '28/12/2023',
        comentario: 'Declaração de Convalidação',
        nota: 'São convalidados os atos praticados com fundamento na Lei nº 7.802/1989.',
        itens: null,
      },
      {
        codnormaposterior: '38039732',
        nomeNormaPosterior: 'Lei nº 14.785 de 27/12/2023',
        datAssinatura: '27/12/2023',
        datapub: '28/12/2023',
        comentario: wholeRevocation,
        itens: null,
      },
    ],
  },
};
const revokedBy14785 = { id: '38039732', name: 'Lei nº 14.785 de 27/12/2023', date: '2023-12-28' };
const agrotoxicosRevocation = {
  ...revokedBy14785,
  date_basis: 'publication',
  kind: wholeRevocation,
};

/** Paragraphs trimmed from the Câmara compilation Senado serves (publicacao/34619887). */
const agrotoxicosCamara = `${officeAlert}<html xmlns:o="urn:schemas-microsoft-com:office:office"><head><meta http-equiv="Content-Type" content="text/html; charset=utf-8" /></head><body><div>
<p class="Header" style="text-align:center; font-size:1.4em"><span style="font-weight:bold">LEI Nº 7.802, DE 11 DE JULHO DE 1989</span></p>
<p class="Header" style="margin-left:226.8pt; text-align:justify; font-size:1.2em"><span>Dispõe sobre a pesquisa, a experimentação, a produção, a embalagem e rotulagem, o transporte, o armazenamento, a comercialização, a propaganda comercial, a utilização, a importação, a exportação, destino final dos resíduos e embalagens, o registro, a classificação, o controle, a inspeção e a fiscalização de agrotóxicos, seus componentes e afins, e dá outras providências.</span></p>
<p class="Header" style="text-indent:56.7pt; text-align:justify; font-size:1.2em"><span>Art. 1º A pesquisa, a experimentação, a produção, a embalagem e rotulagem, o transporte, o armazenamento, a comercialização, a propaganda comercial, a utilização, a importação, a exportação, o destino final dos resíduos e embalagens, o registro, a classificação, o controle, a inspeção e a fiscalização de agrotóxicos, seus componentes e afins, serão regidos por esta Lei. </span></p>
<p class="Header" style="text-indent:56.7pt; text-align:justify; font-size:1.2em"><span>Art. 2º Para os efeitos desta Lei, consideram-se: </span></p>
<p class="Header" style="text-indent:56.7pt; text-align:justify; font-size:1.2em"><span>I - agrotóxicos e afins: </span></p>
<p class="Header" style="text-indent:56.7pt; text-align:justify; font-size:1.2em"><span>Art. 3º Os agrotóxicos, seus componentes e afins, de acordo com definição do art. 2º desta Lei, só poderão ser produzidos, exportados, importados, comercializados e utilizados, se previamente registrados em órgão federal, de acordo com as diretrizes e exigências dos órgãos federais responsáveis pelos setores da saúde, do meio ambiente e da agricultura. </span></p>
<p class="Header" style="text-indent:56.7pt; text-align:justify; font-size:1.2em"><span>§ 1º Fica criado o registro especial temporário para agrotóxicos, seus componentes e afins, quando se destinarem à pesquisa e à experimentação. </span></p>
<p class="Header" style="text-indent:56.7pt; text-align:justify; font-size:1.2em"><span>Art. 4º As pessoas físicas e jurídicas que sejam prestadoras de serviços na aplicação de agrotóxicos, seus componentes e afins, ou que os produzam, importem, exportem ou comercializem, ficam obrigadas a promover os seus registros nos órgãos competentes, do Estado ou do Município, atendidas as diretrizes e exigências dos órgãos federais responsáveis que atuam nas áreas da saúde, do meio ambiente e da agricultura. </span></p>
</div></body></html>`;

/** Paragraphs trimmed from Planalto's leis/l7802.htm (Last-Modified 2026-04-23), every article struck. */
const agrotoxicosPlanalto = `<meta charset="utf-8"><p ALIGN="CENTER"><a
href="http://legislacao.planalto.gov.br/legisla/legislacao.nsf/Viw_Identificacao/lei%207.802-1989?OpenDocument"><font
face="Arial" color="#000080"><small><strong>LEI Nº 7.802, DE 11 DE JULHO DE 1989.</strong></small></font></a></p>
<p><font face="Arial" style="font-size: smaller" color="#0000FF">
<a href="../_Ato2023-2026/2023/Lei/L14785.htm#art65">Revogado pela Lei nº 
14.785, de 2023</a></font></p>
<p style="text-align: justify; text-indent:35px"><strike><font face="Arial">
<a name="art1"></a>Art. 1º A pesquisa, a experimentação, a
produção, a embalagem e rotulagem, o transporte, o armazenamento, a comercialização, a
propaganda comercial, a utilização, a importação, a exportação, o destino final dos
resíduos e embalagens, o registro, a classificação, o controle, a inspeção e a
fiscalização de agrotóxicos, seus componentes e afins, serão regidos por esta Lei.</font></strike></p>
<p style="text-align: justify; text-indent:35px"><strike><font face="Arial">
<a name="art2"></a>Art. 2º Para os efeitos desta Lei,
consideram-se:</font></strike></p>
<p style="text-align: justify; text-indent:35px"><strike><font face="Arial">
I - agrotóxicos e afins:</font></strike></p>
<p style="text-align: justify; text-indent:35px"><strike><font face="Arial">
<a name="art3"></a>Art. 3º Os agrotóxicos, seus componentes e
afins, de acordo com definição do art. 2º desta Lei, só poderão ser produzidos,
exportados, importados, comercializados e utilizados, se previamente registrados em
órgão federal, de acordo com as diretrizes e exigências dos órgãos federais
responsáveis pelos setores da saúde, do meio ambiente e da agricultura.</font></strike></p>
<p style="text-align: justify; text-indent:35px"><strike><font face="Arial">
§ 1º Fica criado o registro especial
temporário para agrotóxicos, seus componentes e afins, quando se destinarem à pesquisa
e à experimentação.</font></strike></p>
<p style="text-align: justify; text-indent:35px"><strike><font face="Arial">
<a name="art4"></a>Art. 4º As pessoas físicas e jurídicas que
sejam prestadoras de serviços na aplicação de agrotóxicos, seus componentes e afins,
ou que os produzam, importem, exportem ou comercializem, ficam obrigadas a promover os
seus registros nos órgãos competentes, do Estado ou do Município, atendidas as
diretrizes e exigências dos órgãos federais responsáveis que atuam nas áreas da
saúde, do meio ambiente e da agricultura.</font></strike></p>`;

it('lists a revocation in full after the date of a compilation that still prints the provision', async () => {
  const fetchUpstream = serveCaptures({
    'https://legis.senado.leg.br/norma/549678/publicacao/34619887': { html: agrotoxicosCamara },
  });
  const result = await readText(
    senadoDetail(agrotoxicos),
    { articles: ['Art. 3º', 'Art. 1º'] },
    signal,
  );
  expect(result).toMatchObject({
    kind: 'selected',
    source: 'camara_compilation',
    source_date: '2021-09-30',
    selections: [
      {
        status: 'found',
        address: 'Art. 3º',
        markdown: expect.stringMatching(/^Art\. 3º Os agrotóxicos[\s\S]*\n\n§ 1º Fica criado/u),
        later_changes: [],
      },
      { status: 'found', address: 'Art. 1º', later_changes: [] },
    ],
  });
  expect(result).toHaveProperty('norm_revocation', agrotoxicosRevocation);
  expect(result).toHaveProperty('acts_after_source', {
    status: 'known',
    total: 1,
    other_act_count: 0,
    acts: [{ ...revokedBy14785, date_basis: 'publication', provisions: [] }],
  });
  expect(fetchUpstream).toHaveBeenCalledTimes(1);
});

it('revokes struck provisions of a norm revoked in full on or before the source date', async () => {
  serveCaptures({
    'https://www.planalto.gov.br/ccivil_03/leis/l7802.htm': {
      html: agrotoxicosPlanalto,
      lastModified: 'Thu, 23 Apr 2026 23:00:44 GMT',
    },
  });
  const result = await readText(
    senadoRecord(agrotoxicos),
    { articles: ['Art. 3º', 'Art. 1º', 'Art. 99'], include_superseded: true },
    signal,
  );
  const wholeNorm = 'Senado records the whole norm revoked on or before the source date.';
  expect(result).toMatchObject({
    kind: 'selected',
    source: 'planalto',
    source_date: '2026-04-23',
    acts_after_source: { status: 'known', acts: [] },
    selections: [
      {
        status: 'revoked',
        address: 'Art. 3º',
        revoking_act: revokedBy14785,
        reason: wholeNorm,
        markdown: expect.stringMatching(/^<del>\s*Art\. 3º Os agrotóxicos[\s\S]*<\/del>$/u),
      },
      {
        status: 'revoked',
        address: 'Art. 1º',
        revoking_act: revokedBy14785,
        reason: wholeNorm,
        markdown: expect.stringMatching(/^<del>\s*Art\. 1º A pesquisa[\s\S]*<\/del>$/u),
      },
      /** Lei 7.802 has 23 articles: an address it never had is not revoked by the act in full. */
      {
        input: 'Art. 99',
        status: 'not_found',
        reason: 'No matching provision appears in the served text.',
      },
    ],
  });
  expect(result).toHaveProperty('norm_revocation', agrotoxicosRevocation);
  const absent = result.kind === 'selected' ? result.selections[2] : undefined;
  expect(absent).not.toHaveProperty('revoking_act');
  expect(absent).not.toHaveProperty('markdown');
});

/** Decreto 7.892/2013 (Senado 413050, trimmed): its original publication and dated relations. */
const registroPrecosVides = [
  {
    codnormaposterior: '592064',
    nomeNormaPosterior: 'Decreto nº 8.250 de 23/05/2014',
    datAssinatura: '23/05/2014',
    datapub: '26/05/2014',
    comentario: 'Declaração de Alteração Permanente',
    itens: {
      item: [
        { dispositivo: 'Art. 2, caput, Inciso 4 ', comentario: 'Alteração' },
        { dispositivo: 'Art. 4 ', comentario: 'Alteração' },
        { dispositivo: 'Art. 22, § 5 ', comentario: 'Revogação' },
      ],
    },
  },
  {
    codnormaposterior: '27465077',
    nomeNormaPosterior: 'Decreto nº 9.488 de 30/08/2018',
    datAssinatura: '30/08/2018',
    datapub: '31/08/2018',
    comentario: 'Declaração de Alteração Permanente',
    nota: 'Estas alterações entram em vigor em 01/10/2018.',
    itens: {
      item: [
        { dispositivo: 'Art. 4, § 1-A ', comentario: 'Acréscimo' },
        { dispositivo: 'Art. 22 ', comentario: 'Alteração' },
      ],
    },
  },
  {
    codnormaposterior: '36936810',
    nomeNormaPosterior: 'Decreto nº 11.462 de 31/03/2023',
    datAssinatura: '31/03/2023',
    datapub: '31/03/2023',
    comentario: wholeRevocation,
    nota: 'A revogação entra em vigor em 30/12/2023.',
    itens: null,
  },
];
const registroPrecos = (vide: typeof registroPrecosVides) => ({
  id: '413050',
  identificacao: {
    tipo: 'DEC-n',
    descricao: 'Decreto Numerado',
    numero: '7892',
    norma: 'DEC-7892-2013-01-23',
    normaNome: 'Decreto nº 7.892 de 23/01/2013',
    dataassinatura: '23/01/2013',
  },
  publicacoes: {
    publicacao: {
      id: '14370879',
      tipo: 'PUB',
      fonte: 'Diário Oficial da União  de 24/01/2013',
      data: '24/01/2013',
      dispositivo: 'Publicação Original   [Diário Oficial da União  de 24/01/2013] (p. 2, col. 2)',
      idBinario: '15777831',
      mime: 'application/rtf',
      temTexto: 'S',
      dataAtualizacao: '2024-07-23T18:41:40Z',
    },
  },
  vides: { vide },
});

/** Paragraphs trimmed from the original publication Senado serves (publicacao/15777831). */
const registroPrecosPub = `${officeAlert}<html xmlns:o="urn:schemas-microsoft-com:office:office"><head><meta http-equiv="Content-Type" content="text/html; charset=utf-8" /></head><body><div>
<p class="Epgrafe"><span>DECRETO Nº</span><span style="font-size:0.38em">- </span><span>7.892, DE 23 DE JANEIRO DE 2013</span></p>
<p class="Ementa" style="margin-top:12pt"><span>Regulamenta o Sistema de Registro de Preços previsto no art. 15 da Lei nº 8.666, de 21 de junho de 1993.</span></p>
<p class="Artigo" style="margin-top:6pt"><span>Art. 1º As contratações de serviços e a aquisição de bens, quando efetuadas pelo Sistema de Registro de Preços - SRP, no âmbito da administração pública federal direta, autárquica e fundacional, fundos especiais, empresas públicas, sociedades de economia mista e demais entidades controladas, direta ou indiretamente pela União, obedecerão ao disposto neste Decreto.</span></p>
<p class="Artigo" style="margin-top:6pt"><span>Art. 2º Para os efeitos deste Decreto, são adotadas as seguintes definições:</span></p>
<p class="Inciso" style="margin-top:6pt"><span>I - Sistema de Registro de Preços - conjunto de procedimentos para registro formal de preços relativos à prestação de serviços e aquisição de bens, para contratações futuras;</span></p>
</div></body></html>`;

it.each([
  ['recorded', registroPrecosVides],
  ['reversed', registroPrecosVides.toReversed()],
])(
  'lists a later revocation in full among the acts after an original publication (%s order)',
  async (_order, vides) => {
    serveCaptures({
      'https://legis.senado.leg.br/norma/413050/publicacao/15777831': { html: registroPrecosPub },
    });
    const result = await readText(
      senadoDetail(registroPrecos(vides)),
      { articles: ['Art. 1º'] },
      signal,
    );
    expect(result).toMatchObject({
      kind: 'selected',
      source: 'as_published',
      source_date: '2013-01-24',
      selections: [{ status: 'found', address: 'Art. 1º', later_changes: [] }],
    });
    expect(result).toHaveProperty('norm_revocation', {
      id: '36936810',
      name: 'Decreto nº 11.462 de 31/03/2023',
      date: '2023-03-31',
      date_basis: 'publication',
      kind: wholeRevocation,
      note: 'A revogação entra em vigor em 30/12/2023.',
    });
    if (result.kind !== 'selected' || result.acts_after_source.status !== 'known')
      throw new Error('Expected dated acts after the source.');
    expect(result.acts_after_source).toMatchObject({
      total: 1,
      other_act_count: 2,
      acts: [{ id: '36936810', relation_note: 'A revogação entra em vigor em 30/12/2023.' }],
    });
    const full = await readText(senadoDetail(registroPrecos(vides)), {}, signal);
    if (full.kind !== 'whole' || full.acts_after_source.status !== 'known')
      throw new Error('Expected the complete dated edition.');
    expect(
      full.acts_after_source.acts.map(({ id, date, provisions }) => [id, date, provisions.length]),
    ).toEqual([
      ['36936810', '2023-03-31', 0],
      ['27465077', '2018-08-31', 2],
      ['592064', '2014-05-26', 3],
    ]);
  },
);

/** Lei 8.666/1993 (Senado 550542, trimmed): a Câmara compilation dated after its revocation in full. */
const licitacoes = {
  id: '550542',
  identificacao: {
    tipo: 'LEI-n',
    descricao: 'Lei Numerada',
    numero: '8666',
    norma: 'LEI-8666-1993-06-21',
    normaNome: 'Lei nº 8.666 de 21/06/1993',
    dataassinatura: '21/06/1993',
  },
  publicacoes: {
    publicacao: {
      id: '34609187',
      tipo: 'ATMVACD',
      dispositivo: 'Compilação Monovigente na CD  ',
      idBinario: '34620005',
      mime: 'application/msword',
      temTexto: 'S',
      dataAtualizacao: '2024-01-04T20:27:18Z',
    },
  },
  vides: {
    vide: [
      {
        codnormaposterior: '26374512',
        nomeNormaPosterior: 'Decreto nº 9.310 de 15/03/2018',
        datAssinatura: '15/03/2018',
        datapub: '16/03/2018',
        comentario: 'Declaração de Ressalva Permanente da Norma no todo',
        itens: null,
      },
      {
        codnormaposterior: '27474502',
        nomeNormaPosterior: 'Medida Provisória nº 851 de 10/09/2018',
        datAssinatura: '10/09/2018',
        datapub: '11/09/2018',
        comentario: 'Declaração de Ressalva Provisória da Norma no Todo',
        itens: null,
      },
      {
        codnormaposterior: '33382036',
        nomeNormaPosterior: 'Lei nº 14.133 de 01/04/2021',
        datAssinatura: '01/04/2021',
        datapub: '01/04/2021',
        comentario: wholeRevocation,
        nota: 'A revogação entra em vigor em 30/12/2023.',
        itens: null,
      },
    ],
  },
};

/** Paragraphs trimmed from the Câmara compilation Senado serves (publicacao/34620005). */
const licitacoesCamara = `${officeAlert}<html xmlns:o="urn:schemas-microsoft-com:office:office"><head><meta http-equiv="Content-Type" content="text/html; charset=UTF-8" /></head><body><div>
<p class="Title" style="font-size:1.4em"><span>LEI Nº 8.666, DE 21 DE JUNHO DE 1993*</span></p>
<p class="BodyTextIndent" style="margin-left:0pt; text-align:center; font-size:1.2em"><a href="https://www2.camara.leg.br/legin/fed/lei/2021/lei-14133-1-abril-2021-791222-publicacaooriginal-162591-pl.html" style="text-decoration:none"><span class="Hyperlink" style="font-style:italic">(Revogada em 30/12/2023 pela Lei nº 14.133, de 1º/4/2021,</span></a><span style="font-style:italic"> </span><a href="https://www2.camara.leg.br/legin/fed/leicom/2023/leicomplementar-198-28-junho-2023-794386-publicacaooriginal-168282-pl.html" style="text-decoration:none"><span class="Hyperlink" style="font-style:italic">com redação dada pela Lei Complementar nº 198, de 28/6/2023)</span></a></p>
<p class="BodyTextIndent" style="font-size:1.2em"><span>Regulamenta o art. 37, inciso XXI, da Constituição Federal, institui normas para licitações e contratos da Administração Pública e dá outras providências. </span></p>
<p style="text-indent:56.7pt; text-align:justify; font-size:1.2em"><span>Art. 1º Esta Lei estabelece normas gerais sobre licitações e contratos administrativos pertinentes a obras, serviços, inclusive de publicidade, compras, alienações e locações no âmbito dos Poderes da União, dos Estados, do Distrito Federal e dos Municípios. </span></p>
<p style="text-indent:56.7pt; text-align:justify; font-size:1.2em"><span>Parágrafo único. Subordinam-se ao regime desta Lei, além dos órgãos da Administração direta, os fundos especiais, as autarquias, as fundações públicas, as empresas públicas, as sociedades de economia mista e demais entidades controladas direta ou indiretamente pela União, Estados, Distrito Federal e Municípios. </span></p>
<p style="text-indent:56.7pt; text-align:justify; font-size:1.2em"><span>Art. 2º As obras, serviços, inclusive de publicidade, compras, alienações, concessões, permissões e locações da Administração Pública, quando contratadas com terceiros, serão necessariamente precedidas de licitação, ressalvadas as hipóteses previstas nesta Lei. </span></p>
</div></body></html>`;

it('keeps printed text and later acts of a compilation dated after a revocation in full', async () => {
  serveCaptures({
    'https://legis.senado.leg.br/norma/550542/publicacao/34620005': { html: licitacoesCamara },
  });
  const result = await readText(senadoDetail(licitacoes), { articles: ['Art. 1º'] }, signal);
  expect(result).toMatchObject({
    kind: 'selected',
    source: 'camara_compilation',
    source_date: '2024-01-04',
    acts_after_source: { status: 'known', acts: [] },
    selections: [
      {
        status: 'found',
        address: 'Art. 1º',
        markdown: expect.stringMatching(
          /^Art\. 1º Esta Lei[\s\S]*\n\nParágrafo único\. Subordinam-se/u,
        ),
      },
    ],
  });
  expect(result).toHaveProperty('norm_revocation', {
    id: '33382036',
    name: 'Lei nº 14.133 de 01/04/2021',
    date: '2021-04-01',
    date_basis: 'publication',
    kind: wholeRevocation,
    note: 'A revogação entra em vigor em 30/12/2023.',
  });
});

it.each([
  ['recorded', licitacoes.vides.vide],
  ['reversed', licitacoes.vides.vide.toReversed()],
])(
  'keeps an address the text never prints not_found under a revocation in full (%s order)',
  async (_order, vide) => {
    serveCaptures({
      'https://legis.senado.leg.br/norma/550542/publicacao/34620005': { html: licitacoesCamara },
    });
    const result = await readText(
      senadoDetail({ ...licitacoes, vides: { vide } }),
      { articles: ['Art. 500', 'Art. 1º'] },
      signal,
    );
    expect(result).toMatchObject({
      kind: 'selected',
      source_date: '2024-01-04',
      norm_revocation: { id: '33382036', date: '2021-04-01' },
      selections: [
        {
          input: 'Art. 500',
          status: 'not_found',
          reason: 'No matching provision appears in the served text.',
        },
        { input: 'Art. 1º', status: 'found', address: 'Art. 1º' },
      ],
    });
    if (result.kind !== 'selected') throw new Error('Expected selected text.');
    for (const selection of result.selections) expect(selection).not.toHaveProperty('revoking_act');
  },
);

const lei14133 = 'Lei nº 14.133 de 01/04/2021';
const inForceCaveat = 'Printed provisions may not be in force.';
const withoutRevocation = licitacoes.vides.vide.filter(
  (vide) => vide.comentario !== wholeRevocation,
);
const revocationVide = licitacoes.vides.vide.find((vide) => vide.comentario === wholeRevocation);
if (!revocationVide) throw new Error('The Lei 8.666 fixture lost its revocation in full.');
const { datapub: _published, ...signedOnly } = revocationVide;
const { datAssinatura: _signed, ...undatedRevocation } = signedOnly;

it.each([
  [
    'publication',
    revocationVide,
    `Senado records ${lei14133}, published 2021-04-01, as revoking this norm in full. ${inForceCaveat}`,
  ],
  [
    'signature',
    signedOnly,
    `Senado records ${lei14133}, signed 2021-04-01, as revoking this norm in full. ${inForceCaveat}`,
  ],
  [
    'no',
    undatedRevocation,
    `Senado records ${lei14133}, with no recorded date, as revoking this norm in full. ${inForceCaveat}`,
  ],
])(
  'notes a revocation in full with its %s date beside printed text that stays found',
  async (_basis, revocation, notice) => {
    serveCaptures({
      'https://legis.senado.leg.br/norma/550542/publicacao/34620005': { html: licitacoesCamara },
    });
    const norm = senadoDetail({
      ...licitacoes,
      vides: { vide: [...withoutRevocation, revocation] },
    });
    const result = await readText(norm, { articles: ['Art. 1º'] }, signal);
    expect(result).toMatchObject({
      kind: 'selected',
      norm_revocation: { id: '33382036' },
      selections: [{ status: 'found', address: 'Art. 1º' }],
    });
    expect(result.kind === 'selected' && result.selections[0]).not.toHaveProperty('revoking_act');
    expect(result.notices.filter((line) => line.includes('revoking this norm'))).toEqual([notice]);
    const unavailable = await readText(norm, { version: 'as_published' }, signal);
    expect(unavailable).toMatchObject({
      kind: 'unavailable',
      notices: expect.arrayContaining([notice]),
    });
  },
);

it('adds no revocation notice when Senado records no revocation in full', async () => {
  serveCaptures({
    'https://legis.senado.leg.br/norma/550542/publicacao/34620005': { html: licitacoesCamara },
  });
  const result = await readText(
    senadoDetail({ ...licitacoes, vides: { vide: withoutRevocation } }),
    { articles: ['Art. 1º'] },
    signal,
  );
  expect(result).not.toHaveProperty('norm_revocation');
  expect(result.notices.some((line) => line.includes('revoking this norm'))).toBe(false);
});

/** Código Penal (Senado 527942, trimmed): its original publication and the acts recorded on Art. 180. */
const codigoPenal = {
  id: '527942',
  identificacao: {
    tipo: 'DEL',
    descricao: 'Decreto-Lei',
    numero: '2848',
    norma: 'DEL-2848-1940-12-07',
    normaNome: 'Decreto-Lei nº 2.848 de 07/12/1940',
    dataassinatura: '07/12/1940',
  },
  publicacoes: {
    publicacao: {
      id: '14225750',
      tipo: 'PUB',
      fonte: 'Diário Oficial da União  de 31/12/1940',
      siglaFonte: 'DOU-1940-12-31',
      data: '31/12/1940',
      dispositivo:
        'Publicação Original   [Diário Oficial da União  de 31/12/1940] (p. 23911, col. 2)',
      idBinario: '15636360',
      mime: 'application/rtf',
      temTexto: 'S',
      dataAtualizacao: '2017-02-18T19:45:29Z',
    },
  },
  vides: {
    vide: [
      {
        codnormaposterior: '43212112',
        datAssinatura: '30/04/2026',
        nomeNormaPosterior: 'Lei nº 15.397 de 30/04/2026',
        datapub: '04/05/2026',
        comentario: 'Declaração de Alteração Permanente',
        itens: {
          item: [
            { dispositivo: 'Art. 180, Pena/Penalidade  ', comentario: 'Alteração' },
            { dispositivo: 'Art. 180-A, Pena/Penalidade  ', comentario: 'Alteração' },
          ],
        },
      },
      {
        codnormaposterior: '42931693',
        datAssinatura: '24/03/2026',
        nomeNormaPosterior: 'Lei nº 15.358 de 24/03/2026',
        datapub: '25/03/2026',
        comentario: 'Declaração de Alteração Permanente',
        itens: {
          item: [
            { dispositivo: 'Art. 180, § 5 ', comentario: 'Revogação' },
            { dispositivo: 'Art. 180, § 8 ', comentario: 'Acréscimo' },
          ],
        },
      },
      {
        codnormaposterior: '551302',
        datAssinatura: '24/12/1996',
        nomeNormaPosterior: 'Lei nº 9.426 de 24/12/1996',
        datapub: '26/12/1996',
        comentario: 'Declaração de Alteração Permanente',
        itens: { item: { dispositivo: 'Art. 180 ', comentario: 'Alteração' } },
      },
    ],
  },
};

/** Paragraphs trimmed from the original Código Penal publication Senado serves (publicacao/15636360). */
const codigoPenalPublished = `${officeAlert}<html xmlns:o="urn:schemas-microsoft-com:office:office"><head><meta http-equiv="Content-Type" content="text/html; charset=utf-8" /></head><body><div>
<h1 style="margin-top:6pt; font-size:1.2em"><span>DECRETO-LEI N. 2.848, DE 7 DE DEZEMBRO DE 1940</span></h1><h2 style="margin-top:12pt; font-size:1.2em"><span>Código Penal</span></h2>
<p style="margin-top:6pt"><span style="font-weight:bold">Fraude à execução</span></p><p style="margin-top:6pt"><span style="font-weight:bold">Art.</span><span> 179. Fraudar execução, alienando, desviando, destruindo ou danificando bens, ou simulando dívidas:</span></p><p style="margin-top:6pt"><span>Pena - detenção, de seis meses a dois anos, ou multa, de quinhentos mil réis a cinco contos de réis.</span></p><p style="margin-top:6pt"><span>Parágrafo único. Sómente se procede mediante queixa.</span></p><h1 style="margin-top:6pt; font-size:1.2em"><span>CAPÍTULO VII</span></h1><h2 style="margin-top:12pt; font-size:1.2em"><span>DA RECEPTAÇÃO</span></h2><p style="margin-top:12pt"><span style="font-weight:bold">Receptação</span></p><p style="margin-top:6pt"><span style="font-weight:bold">Art</span><span>. 180. Adquirir, receber ou ocultar, em proveito próprio ou alheio, coisa que sabe ser produto de crime, ou influir para que terceiro de boa fé a adquira, receba ou oculte:</span></p><p style="margin-top:6pt"><span>Pena - reclusão, de dois a quatro anos, e multa, de quinhentos mil réis a dez contos de réis.</span></p><p style="margin-top:6pt"><span style="font-weight:bold">Receptação culposa</span></p><p style="margin-top:6pt"><span>§ 1° Adquirir ou receber coisa que por sua natureza ou pela desproporção entre o valor e o preço, ou pela condição de quem a oferece, deve presumi-se obtida por meio criminoso:</span></p><p style="margin-top:6pt"><span>Pena - detenção, de um mês a um ano, ou multa, de tresentos mil réis a dez contos de réis, ou ambas as penas.</span></p><p style="margin-top:6pt"><span>§ 2° A receptação é punível, ainda que desconhecido ou isento de pena o autor do crime de que proveio a coisa.</span></p><p style="margin-top:6pt"><span>§ 3° No caso do § 1°, se o criminoso é primário, o juiz pode, tendo em consideração as circunstancias, deixar de aplicar a pena.</span></p><h1 style="margin-top:6pt; font-size:1.2em"><span>CAPÍTULO VIII</span></h1><h2 style="margin-top:12pt; font-size:1.2em"><span>DISPOSIÇÕES GERAIS</span></h2><p style="margin-top:12pt"><span style="font-weight:bold">Art</span><span>. 181. É isento de pena quem comete qualquer dos crimes previstos neste título, em prejuizo:</span></p><p style="margin-top:6pt"><span>I - do cônjuge, na constância da sociedade conjugal;</span></p>
</div></body></html>`;

const penaltyBy15397 = {
  id: '43212112',
  name: 'Lei nº 15.397 de 30/04/2026',
  date: '2026-05-04',
  date_basis: 'publication',
  dispositivo: 'Art. 180, Pena/Penalidade  ',
  address: 'Art. 180, pena',
  action: 'Alteração',
};
const art180By9426 = {
  id: '551302',
  name: 'Lei nº 9.426 de 24/12/1996',
  date: '1996-12-26',
  date_basis: 'publication',
  dispositivo: 'Art. 180 ',
  address: 'Art. 180',
  action: 'Alteração',
};

it('lists a later penalty-line change under its article and caput, never a paragraph', async () => {
  serveCaptures({
    'https://legis.senado.leg.br/norma/527942/publicacao/15636360': {
      html: codigoPenalPublished,
    },
  });
  for (const vides of [codigoPenal.vides.vide, codigoPenal.vides.vide.toReversed()]) {
    const result = await readText(
      senadoDetail({ ...codigoPenal, vides: { vide: vides } }),
      {
        version: 'as_published',
        articles: ['Art. 180', 'Art. 180, caput', 'Art. 180, § 1º', 'Art. 180, Pena'],
      },
      signal,
    );
    expect(result).toMatchObject({
      kind: 'selected',
      served_version: 'as_published',
      source_date: '1940-12-31',
    });
    if (result.kind !== 'selected') throw new Error('Expected selected text.');
    const [article, caput, paragraph, line] = result.selections;
    expect(article).toMatchObject({
      status: 'found',
      address: 'Art. 180',
      markdown: expect.stringMatching(/^Art\. 180\. Adquirir[\s\S]*\n\nPena - reclusão/u),
      later_changes: expect.arrayContaining([penaltyBy15397, art180By9426]),
    });
    expect(article).toHaveProperty('later_changes.length', 4);
    expect(caput).toEqual({
      input: 'Art. 180, caput',
      status: 'found',
      address: 'Art. 180, caput',
      markdown: expect.stringMatching(
        /^Art\. 180\. Adquirir[^\n]*oculte:\n\nPena - reclusão[^§]*$/u,
      ),
      later_changes: [penaltyBy15397, { ...art180By9426, scope: 'enclosing' }],
    });
    expect(paragraph).toEqual({
      input: 'Art. 180, § 1º',
      status: 'found',
      address: 'Art. 180, § 1º',
      markdown: expect.stringMatching(/^§ 1° Adquirir[\s\S]*\n\nPena - detenção[^\n]*$/u),
      later_changes: [{ ...art180By9426, scope: 'enclosing' }],
    });
    expect(line).toMatchObject({
      status: 'not_found',
      reason: 'No matching provision appears in the served text.',
      later_changes: [penaltyBy15397, { ...art180By9426, scope: 'enclosing' }],
    });
    expect(result.acts_after_source).toEqual({
      status: 'known',
      total: 0,
      other_act_count: 0,
      acts: [],
    });
    const full = await readText(
      senadoDetail({ ...codigoPenal, vides: { vide: vides } }),
      { version: 'as_published' },
      signal,
    );
    expect(full).toHaveProperty(
      'acts_after_source.acts',
      expect.arrayContaining([
        expect.objectContaining({
          id: '43212112',
          provisions: [
            {
              dispositivo: 'Art. 180, Pena/Penalidade  ',
              action: 'Alteração',
              address: 'Art. 180, pena',
            },
            {
              dispositivo: 'Art. 180-A, Pena/Penalidade  ',
              action: 'Alteração',
              address: 'Art. 180-A, pena',
            },
          ],
        }),
      ]),
    );
  }
});
