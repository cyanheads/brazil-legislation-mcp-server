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
