/**
 * @fileoverview Exercises legislative tools at the MCP contract and upstream HTTP boundaries.
 * @module tests/tools/legislation-contract.test
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const id = '27457334';
const urn = 'urn:lex:br:federal:lei:2018-08-14;13709';
const api = 'https://legis.senado.leg.br/dadosabertos/legislacao/';
const publicationUrl = 'https://legis.senado.leg.br/norma/27457334/publicacao/27457731';
const planaltoUrl = 'https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2018/lei/l13709.htm';
const identity = {
  tipo: 'LEI-n',
  descricao: 'Lei Numerada',
  numero: '13709',
  norma: 'LEI-13709-2018-08-14',
  normaNome: 'Lei nº 13.709 de 14/08/2018',
  dataassinatura: '14/08/2018',
  apelido: 'LEI-13709-2018-08-14, Lei Geral de Proteção de Dados (LGPD)',
};
const later = {
  codnormaposterior: '30762959',
  nomeNormaPosterior: 'Medida Provisória nº 869 de 27/12/2018',
  datAssinatura: '27/12/2018',
  comentario: 'Declaração de Alteração Provisória',
  itens: {
    item: [
      {
        dispositivo: 'Art. 26, § 1, Inciso 2',
        comentario: 'Alteração',
        nota: 'Redação provisória',
      },
      { dispositivo: 'Art. 55', comentario: 'Revogação' },
    ],
  },
};
const earlier = {
  codnormaAnterior: '613730',
  nomeNormaAnterior: 'Lei nº 12.965 de 23/04/2014',
  datAssinatura: '23/04/2014',
  comentario: 'Declaração de Alteração Permanente',
  itens: { item: { dispositivo: 'Art. 7, Inciso 1', comentario: 'Acréscimo' } },
};

function norm() {
  return {
    id,
    identificacao: { ...identity, urlDocumento: `https://normas.leg.br/?urn=${urn}` },
    publicacoes: {
      publicacao: {
        id: '27457354',
        idBinario: '27457731',
        tipo: 'PUB',
        dispositivo: 'Publicação Original',
        temTexto: 'S',
        data: '15/08/2018',
        dataAtualizacao: '2024-08-30T11:18:57Z',
        urlPubOficial: 'https://www.in.gov.br/',
      },
    },
    vides: { vide: later },
    edivs: { ediv: earlier },
  };
}

function detail(record: unknown = norm()) {
  return Response.json({ DetalheDocumento: { documentos: { documento: record } } });
}

function noDetail() {
  return Response.json({ DetalheDocumento: { documentos: '' } });
}

function yearRows(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    ...identity,
    id: String(1000 + index),
    anoassinatura: '2018',
    numero: String(1000 + index),
    ementa: 'Proteção de dados',
  }));
}

function listing(rows: ReturnType<typeof yearRows>) {
  return Response.json({ ListaDocumento: { documentos: rows.length ? { documento: rows } : '' } });
}

let directory: string;
let mirrorModule: typeof import('@/services/mirror/mirror.js');
let tools: Awaited<ReturnType<typeof loadTools>>;

async function loadTools() {
  const [
    { getNorm },
    { getText },
    { getChanges },
    { lookupCitation },
    { searchNorms },
    { listReference },
  ] = await Promise.all([
    import('@/mcp-server/tools/definitions/get-norm.tool.js'),
    import('@/mcp-server/tools/definitions/get-text.tool.js'),
    import('@/mcp-server/tools/definitions/get-changes.tool.js'),
    import('@/mcp-server/tools/definitions/lookup-citation.tool.js'),
    import('@/mcp-server/tools/definitions/search-norms.tool.js'),
    import('@/mcp-server/tools/definitions/list-reference.tool.js'),
  ]);
  return { getNorm, getText, getChanges, lookupCitation, searchNorms, listReference };
}

beforeEach(async () => {
  vi.resetModules();
  directory = await mkdtemp(join(tmpdir(), 'brlaw-contract-'));
  vi.stubEnv('BRLAW_DATA_DIR', directory);
  mirrorModule = await import('@/services/mirror/mirror.js');
  tools = await loadTools();
});

afterEach(async () => {
  await mirrorModule.mirror.close();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true });
});

function network(routes: Record<string, () => Response>) {
  const fetchMock = vi.fn((input: URL) => {
    const response = routes[input.href];
    return response ? response() : new Response('Unexpected fixture request', { status: 418 });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function textContent(result: Awaited<ReturnType<typeof runToolContract>>) {
  const [block] = result.content;
  expect(result.content).toHaveLength(1);
  if (block?.type !== 'text') throw new Error('Expected a single text content block');
  return block.text;
}

function success(result: Awaited<ReturnType<typeof runToolContract>>, expected: object) {
  expect(result.isError, JSON.stringify(result.structuredContent)).not.toBe(true);
  expect(result.structuredContent).toMatchObject(expected);
  expect(JSON.parse(textContent(result))).toEqual(
    JSON.parse(JSON.stringify(result.structuredContent)),
  );
  return result.structuredContent!;
}

function failure(
  result: Awaited<ReturnType<typeof runToolContract>>,
  code: number,
  message: string,
  reason?: string,
) {
  expect(result.isError).toBe(true);
  expect(result.structuredContent).toMatchObject({
    error: { code, ...(reason && { data: { reason } }) },
  });
  expect(textContent(result)).toContain(message);
}

it('pages live year results at the cap and past the end, and detects filter changes', async () => {
  network({ [`${api}lista.json?ano=2018`]: () => listing(yearRows(201)) });
  const input = { year_from: 2018, year_to: 2018, limit: 250, query: '' };
  const first = await runToolContract(tools.searchNorms, input);
  const page = tools.searchNorms.output.parse(
    success(first, {
      source: 'senado',
      total: 201,
      limit: 200,
      next_offset: 200,
      notices: ['Requested limit 250 exceeds the maximum page size; applied 200.'],
    }),
  );
  expect(page.rows).toHaveLength(200);
  expect(page.rows[0]?.id).toBe('1000');
  expect(page.page_token).toEqual(expect.any(String));
  const next = { ...input, offset: 200, page_token: page.page_token };
  success(await runToolContract(tools.searchNorms, next), { total: 201, rows: [{ id: '1200' }] });
  success(await runToolContract(tools.searchNorms, { ...next, offset: 202 }), {
    total: 201,
    rows: [],
    offset: 202,
  });
  failure(
    await runToolContract(tools.searchNorms, { ...next, number: '1.200' }),
    JsonRpcErrorCode.Conflict,
    'Restart at offset 0',
    'page_changed',
  );
});

it('distinguishes an empty valid year, invalid range, and a cold index', async () => {
  const fetchMock = network({ [`${api}lista.json?ano=1830`]: () => listing([]) });
  success(await runToolContract(tools.searchNorms, { year_from: 1830, year_to: 1830 }), {
    source: 'senado',
    total: 0,
    rows: [],
  });
  failure(
    await runToolContract(tools.searchNorms, { year_from: 2019, year_to: 2018 }),
    JsonRpcErrorCode.InvalidParams,
    'year_from must be on or before year_to',
    'invalid_range',
  );
  failure(
    await runToolContract(tools.searchNorms, { query: 'dados' }),
    JsonRpcErrorCode.ServiceUnavailable,
    'Use a single-year listing',
    'index_unavailable',
  );
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('reads type abbreviations as Senado codes and rejects an unknown type', async () => {
  const provisional = {
    ...identity,
    tipo: 'MPV',
    descricao: 'Medida Provisória',
    id: later.codnormaposterior,
    numero: '869',
    norma: 'MPV-869-2018-12-27',
    normaNome: later.nomeNormaPosterior,
    dataassinatura: later.datAssinatura,
    apelido: '',
    anoassinatura: '2018',
    ementa: 'Proteção de dados',
  };
  const fetchMock = network({
    [`${api}lista.json?ano=2018`]: () => listing([...yearRows(1), provisional]),
  });
  const input = { year_from: 2018, year_to: 2018 };
  success(
    await runToolContract(tools.searchNorms, { ...input, types: ['mp', 'Medida Provisória'] }),
    {
      total: 1,
      rows: [{ id: later.codnormaposterior, type: 'MPV' }],
      filters: { types: ['mp', 'Medida Provisória'], expanded_types: ['MPV', 'MPV-cs', 'MPV-ss'] },
      notices: ['Read type mp as MPV.', 'Read type Medida Provisória as MPV.'],
    },
  );
  success(await runToolContract(tools.searchNorms, { ...input, types: ['lei-N'] }), {
    total: 1,
    rows: [{ id: '1000' }],
    filters: { expanded_types: ['LEI-n'] },
    notices: [],
  });
  failure(
    await runToolContract(tools.searchNorms, { ...input, types: ['XYZ', 'LC', 'abc'] }),
    JsonRpcErrorCode.InvalidParams,
    'Not a Senado type code: XYZ, abc.',
    'invalid_type',
  );
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('invalidates an indexed search continuation after a committed dataset refresh', async () => {
  let rows = yearRows(3);
  network({ [`${api}lista.json?ano=2018`]: () => listing(rows) });
  const seedMirror = mirrorModule.createLegislationMirror({
    floor: 2018,
    now: () => Date.UTC(2018, 11, 30),
  });
  try {
    const signal = new AbortController().signal;
    await seedMirror.runSync('init', signal);
    const input = { query: 'protecao', sort: 'oldest' as const, limit: 1 };
    const page = tools.searchNorms.output.parse(
      success(await runToolContract(tools.searchNorms, input), {
        source: 'mirror',
        coverage: { ready: true },
        total: 3,
        next_offset: 1,
        rows: [{ id: '1000' }],
      }),
    );
    expect(page.page_token).toEqual(expect.any(String));
    const next = { ...input, offset: 1, page_token: page.page_token };
    success(await runToolContract(tools.searchNorms, next), { rows: [{ id: '1001' }] });
    rows = yearRows(4);
    await seedMirror.runSync('refresh', signal);
    failure(
      await runToolContract(tools.searchNorms, next),
      JsonRpcErrorCode.Conflict,
      'Restart at offset 0',
      'page_changed',
    );
  } finally {
    await seedMirror.close();
  }
});

it('resolves an indexed nickname without its parenthetical qualifier', async () => {
  network({
    [`${api}lista.json?ano=2018`]: () =>
      listing([{ ...identity, id, anoassinatura: '2018', ementa: 'Proteção de dados' }]),
    [`${api}${id}.json`]: () => detail(),
  });
  const seedMirror = mirrorModule.createLegislationMirror({
    floor: 2018,
    now: () => Date.UTC(2018, 11, 30),
  });
  try {
    await seedMirror.runSync('init', new AbortController().signal);
    success(
      await runToolContract(tools.lookupCitation, {
        citations: ['Lei Geral de Proteção de Dados'],
      }),
      { results: [{ status: 'found', parsed: { kind: 'nickname' }, norm: { id } }] },
    );
  } finally {
    await seedMirror.close();
  }
});

it('keeps sparse Senado metadata and publications when optional LexML is unavailable', async () => {
  const lexUrl = `https://www.lexml.gov.br/urn/${urn}`;
  const fetchMock = network({
    [`${api}${id}.json`]: () => detail(),
    [lexUrl]: () => new Response('', { status: 503, headers: { 'Retry-After': '120' } }),
  });
  const output = success(
    await runToolContract(tools.getNorm, { norm: 'LGPD', include_lexml: true }),
    {
      found: true,
      urn,
      norm: { id, nicknames: ['Lei Geral de Proteção de Dados (LGPD)', 'LGPD'] },
      publications: [
        {
          publication_id: '27457354',
          binary_id: '27457731',
          date: '2018-08-15',
          official_url: 'https://www.in.gov.br/',
        },
      ],
      text_versions: [{ publication_id: '27457354', version: 'as_published' }],
      latest_related_act_date: '2018-12-27',
      lexml: { status: 'unavailable', url: lexUrl, reason: 'upstream_unavailable' },
    },
  );
  expect(output).not.toHaveProperty('norm.ementa');
  expect(fetchMock.mock.calls.map(([url]) => url.href)).toEqual([`${api}${id}.json`, lexUrl]);
});

it('returns a classified error when the required Senado detail fails', async () => {
  network({ [`${api}${id}.json`]: () => Response.json({ unexpected: {} }) });
  failure(
    await runToolContract(tools.getNorm, { norm: id }),
    JsonRpcErrorCode.ServiceUnavailable,
    'senado returned an unexpected response. Retry later.',
    'upstream_response_invalid',
  );
});

it('keeps publication and relation records when Senado supplies unusable official links', async () => {
  const record = norm();
  const publication = record.publicacoes.publicacao;
  network({
    [`${api}${id}.json`]: () =>
      detail({
        ...record,
        publicacoes: {
          publicacao: [
            publication,
            { ...publication, id: '2', urlPubOficial: 'mailto:publication@example.org' },
            { ...publication, id: '3', urlPubOficial: 'https://reader@example.org/edition' },
            { ...publication, id: '4', urlPubOficial: ' ' },
            { ...publication, id: '5', urlPubOficial: null },
          ],
        },
        vides: {
          vide: { ...later, pagina: '42', urlPubOficial: 'editions/42' },
        },
        edivs: {
          ediv: { ...earlier, urlPubOficial: 'http://www.in.gov.br/edition/7' },
        },
      }),
  });
  const normOutput = success(await runToolContract(tools.getNorm, { norm: id }), {
    found: true,
    publications: [
      { publication_id: publication.id, official_url: 'https://www.in.gov.br/' },
      { publication_id: '2' },
      { publication_id: '3' },
      { publication_id: '4' },
      { publication_id: '5' },
    ],
  });
  for (const index of [1, 2, 3, 4]) {
    expect(normOutput).not.toHaveProperty(`publications.${index}.official_url`);
  }
  for (const direction of ['changed_by', 'changes'] as const) {
    const changesOutput = success(
      await runToolContract(tools.getChanges, { norm: id, direction }),
      {},
    );
    const expected =
      direction === 'changed_by'
        ? { page: '42' }
        : { official_url: 'http://www.in.gov.br/edition/7' };
    expect(changesOutput).toHaveProperty('rows.0.publication', expected);
  }
});

it('keeps a second-page LexML doctrine row with its provision, edition and source link', async () => {
  const lexUrl = `https://www.lexml.gov.br/urn/${urn}`;
  network({
    [`${api}${id}.json`]: () => detail(),
    [lexUrl]: () =>
      new Response(
        `<div class="list-group-item"><div class="row"><div class="text-right">Nome Uniforme</div><div class="text-left">${urn}</div></div><div class="row"><div class="text-right">Projeto de Origem</div><div class="text-left"><a href="/projetos/1">PL 1/2018</a></div></div></div><table id="doutrinaReferenciadaTable"><tr><th>Título</th><th>Dispositivo</th><th>Edição</th></tr><tr><td>Primeira obra</td><td>Art. 1</td><td>2019</td></tr><tr><td><a href="/doutrina/2">Segunda obra</a></td><td>Art. 26, § 1º, II</td><td>2ª ed., 2020</td></tr><tr><td>Terceira obra</td><td>Art. 55</td><td>2021</td></tr></table>`,
      ),
  });
  success(
    await runToolContract(tools.getNorm, {
      norm: id,
      include_lexml: true,
      lexml_doctrine_offset: 1,
      lexml_doctrine_limit: 1,
    }),
    {
      found: true,
      lexml: {
        status: 'available',
        url: lexUrl,
        bill_of_origin: {
          label: 'Projeto de Origem',
          value: 'PL 1/2018',
          links: [{ url: 'https://www.lexml.gov.br/projetos/1' }],
        },
        doctrine: {
          columns: ['Título', 'Dispositivo', 'Edição'],
          offset: 1,
          total: 3,
          next_offset: 2,
          rows: [
            {
              values: ['Segunda obra', 'Art. 26, § 1º, II', '2ª ed., 2020'],
              links: [{ label: 'Segunda obra', url: 'https://www.lexml.gov.br/doutrina/2' }],
            },
          ],
        },
      },
    },
  );
});

it('defaults empty form fields before selecting an edition or change view', async () => {
  network({
    [`${api}${id}.json`]: () => detail(),
    [publicationUrl]: () => new Response('<p>Art. 1º Dados pessoais.</p>'),
  });
  const edition: Record<string, unknown> = { version: '', language: '' };
  const filters: Record<string, unknown> = { direction: '', view: '', date_from: '', date_to: '' };
  success(
    await runToolContract(tools.getText, {
      norm: id,
      ...edition,
      publication_id: '27457354',
    }),
    { found: true, requested_version: 'publication', requested_language: 'pt' },
  );
  success(
    await runToolContract(tools.getText, {
      norm: id,
      version: 'as_published',
      publication_id: '',
    }),
    { found: true, requested_version: 'as_published' },
  );
  success(
    await runToolContract(tools.getChanges, {
      norm: id,
      ...filters,
    }),
    { found: true, filters: { direction: 'changed_by', view: 'by_act' }, total: 1 },
  );
});

it.each(['getText', 'getChanges'] as const)(
  'routes outside-base metadata from %s to the lookup tools',
  async (name) => {
    const outside = 'urn:lex:br;sao.paulo:estadual:lei:2011-12-26;14662';
    network({
      [`https://www.lexml.gov.br/urn/${outside}`]: () => new Response(null, { status: 403 }),
    });
    const tool = tools[name];
    const miss = success(await runToolContract(tool, { norm: outside }), {
      found: false,
      metadata_only: true,
      reason: 'outside_base',
      parsed: { urn: outside },
      guidance: expect.stringMatching(/brlaw_get_norm.*brlaw_lookup_citation/),
    });
    expect(miss).not.toHaveProperty('lexml');
    expect(tool.output.shape).not.toHaveProperty('lexml');
  },
);

it.each(['getText', 'getChanges'] as const)(
  'retains confirmed federal misses in %s without a LexML record',
  async (name) => {
    const missing = 'urn:lex:br:federal:lei:2018-08-14;99999';
    network({
      [`${api}urn.json?urn=${encodeURIComponent(missing)}`]: noDetail,
      [`https://www.lexml.gov.br/urn/${missing}`]: () =>
        new Response('<title>Resolver de URN :: urn não encontrada</title>'),
    });
    const miss = success(await runToolContract(tools[name], { norm: missing }), {
      found: false,
      reason: 'not_found',
      guidance: expect.stringContaining('Neither Senado nor LexML'),
    });
    expect(miss).not.toHaveProperty('lexml');
  },
);

it('pages the LexML doctrine of an outside-base URN', async () => {
  const outside = 'urn:lex:br;sao.paulo:estadual:lei:2011-12-26;14662';
  network({
    [`https://www.lexml.gov.br/urn/${outside}`]: () =>
      new Response(
        `<div class="list-group-item"><div class="row"><div class="text-right">Nome Uniforme</div><div class="text-left">${outside}</div></div></div><table id="doutrinaReferenciadaTable"><tr><th>Título</th></tr><tr><td>Primeira obra</td></tr><tr><td>Segunda obra</td></tr><tr><td>Terceira obra</td></tr></table>`,
      ),
  });
  const output = success(
    await runToolContract(tools.getNorm, {
      norm: outside,
      lexml_doctrine_offset: 1,
      lexml_doctrine_limit: 1,
    }),
    {
      found: false,
      reason: 'outside_base',
      metadata_only: true,
      truncated: true,
      lexml: {
        status: 'available',
        doctrine: { offset: 1, total: 3, next_offset: 2 },
      },
    },
  );
  expect(output).toHaveProperty('lexml.doctrine.rows', [{ values: ['Segunda obra'], links: [] }]);
});

it('preserves in-order batch results, resolution guidance, and unprocessed citations', async () => {
  vi.setSystemTime(new Date('2026-11-30T12:00:00Z'));
  const outside = 'urn:lex:br;sao.paulo:estadual:lei:2011-12-26;14662';
  const citation = 'Lei 13.709/2018, Art. 26, § 1º, II';
  const fetchMock = network({
    [`${api}LEI/13709/2018.json`]: () => detail(),
    [`${api}LEI/13709/1818.json`]: noDetail,
    [`${api}LEI/13709/1918.json`]: () =>
      detail({
        id: '1000',
        identificacao: {
          tipo: 'LEI-n',
          descricao: 'Lei Numerada',
          numero: '13709',
          norma: 'LEI-13709-1918-08-14',
          normaNome: 'Lei nº 13.709 de 14/08/1918',
          dataassinatura: '14/08/1918',
          apelido: '',
          urlDocumento: 'https://normas.leg.br/?urn=urn:lex:br:federal:lei:1918-08-14;13709',
        },
      }),
    [`https://www.lexml.gov.br/urn/${outside}`]: () =>
      new Response(
        `<div class="list-group-item"><div class="row"><div class="text-right">Nome Uniforme</div><div class="text-left">${outside}</div></div><div class="row"><div class="text-right">Título</div><div class="text-left"><a href="https://www.al.sp.gov.br/">Lei Estadual</a></div></div></div>`,
      ),
  });
  const citations = [
    citation,
    'Lei 13709/18',
    outside,
    'Lei nº 12/xyz',
    ...Array.from({ length: 21 }, () => citation),
    '  próximo  ',
    'último',
  ];
  const output = tools.lookupCitation.output.parse(
    success(await runToolContract(tools.lookupCitation, { citations }), {
      unprocessed: ['  próximo  ', 'último'],
    }),
  );
  expect(output.results).toHaveLength(25);
  expect(output.results.slice(0, 4)).toMatchObject([
    { input: citation, status: 'found', norm: { id }, provision: 'Art. 26, § 1º, II' },
    {
      input: 'Lei 13709/18',
      status: 'ambiguous',
      candidates: [
        { id: '1000', date_signed: '1918-08-14' },
        { id, date_signed: '2018-08-14' },
      ],
      guidance: 'Choose a Senado ID from the candidates.',
    },
    {
      input: outside,
      status: 'outside_base',
      metadata_only: true,
      lexml: {
        status: 'available',
        fields: expect.arrayContaining([
          {
            label: 'Título',
            value: 'Lei Estadual',
            links: [{ label: 'Lei Estadual', url: 'https://www.al.sp.gov.br/' }],
          },
        ]),
      },
    },
    { input: 'Lei nº 12/xyz', status: 'not_found', reason: 'invalid_citation' },
  ]);
  expect(output.results.at(-1)).toMatchObject({ input: citation, status: 'found', norm: { id } });
  expect(fetchMock).toHaveBeenCalledTimes(4);
});

it('returns a rejected selector as that input’s result and resolves the rest', async () => {
  const fetchMock = network({ [`${api}LEI/13709/2018.json`]: () => detail() });
  const invalid = {
    status: 'not_found',
    found: false,
    guidance: 'Check the four-digit signature year or use a Senado ID.',
  };
  success(
    await runToolContract(tools.lookupCitation, {
      citations: [
        'Lei 10/0999',
        'Lei 13.709, de 14 de agosto de 0999',
        'Lei de 16 de dezembro de 0830',
        'URN:LEX:BR:FEDERAL:LEI:2018-08-14;13709@2020-01-01',
        'Lei 13709/2018',
      ],
    }),
    {
      results: [
        { ...invalid, input: 'Lei 10/0999', reason: 'invalid_year' },
        { ...invalid, reason: 'invalid_year' },
        { ...invalid, reason: 'invalid_year' },
        {
          status: 'not_found',
          reason: 'invalid_urn',
          guidance: 'Provide a typed citation, nickname, or Brazilian LexML URN.',
        },
        { status: 'found', norm: { id } },
      ],
    },
  );
  expect(fetchMock.mock.calls.map(([url]) => url.href)).toEqual([`${api}LEI/13709/2018.json`]);
});

it('resolves a two-digit year to a match in the earliest covered century', async () => {
  vi.setSystemTime(new Date('2026-11-30T12:00:00Z'));
  const fetchMock = network({
    [`${api}LEI/10/1850.json`]: () =>
      detail({
        id: '1000',
        identificacao: {
          ...identity,
          numero: '10',
          norma: 'LEI-10-1850-08-14',
          normaNome: 'Lei nº 10 de 14/08/1850',
          dataassinatura: '14/08/1850',
        },
      }),
    [`${api}LEI/10/1950.json`]: noDetail,
  });
  success(await runToolContract(tools.lookupCitation, { citations: ['Lei 10/50'] }), {
    results: [
      {
        status: 'found',
        parsed: { years: [1850, 1950] },
        norm: { id: '1000', date_signed: '1850-08-14' },
      },
    ],
  });
  expect(fetchMock.mock.calls.map(([url]) => url.href)).toEqual([
    `${api}LEI/10/1850.json`,
    `${api}LEI/10/1950.json`,
  ]);
});

it('canonicalizes zero-padded norm numbers when matching live detail', async () => {
  const input = 'Lei 013709/2018';
  const fetchMock = network({ [`${api}LEI/13709/2018.json`]: () => detail() });
  success(await runToolContract(tools.lookupCitation, { citations: [input] }), {
    results: [
      { input, status: 'found', parsed: { number: '13709' }, norm: { id, number: '13709' } },
    ],
  });
  expect(fetchMock.mock.calls.map(([url]) => url.href)).toEqual([`${api}LEI/13709/2018.json`]);
});

it('accepts whitespace between typed citation tokens and a trailing provision', async () => {
  const input = 'Lei\tnúmero 13.709 ,\n de 14 de agosto de 2018;\tArt. 26, § 1º, II';
  const fetchMock = network({ [`${api}LEI/13709/2018.json`]: () => detail() });
  success(await runToolContract(tools.lookupCitation, { citations: [input] }), {
    results: [
      {
        input,
        status: 'found',
        parsed: { number: '13709', date: '2018-08-14' },
        provision: 'Art. 26, § 1º, II',
        norm: { id },
      },
    ],
  });
  expect(fetchMock.mock.calls.map(([url]) => url.href)).toEqual([`${api}LEI/13709/2018.json`]);
});

it('excludes numbered acts from unnumbered date and sequence lookups', async () => {
  const common = {
    dataassinatura: '16/12/1830',
    anoassinatura: '1830',
    sequencia: '0',
    apelido: '',
  };
  const unnumbered = {
    ...common,
    tipo: 'LEI-sn',
    descricao: 'Lei não Numerada',
    norma: 'LEI-1830-12-16-s0',
    normaNome: 'Lei de 16/12/1830',
  };
  const numbered = {
    ...identity,
    ...common,
    numero: '10',
    norma: 'LEI-10-1830-12-16',
    normaNome: 'Lei nº 10 de 16/12/1830',
  };
  const fetchMock = network({
    [`${api}lista.json?tipo=LEI&data=18301216`]: () =>
      Response.json({
        ListaDocumento: {
          documentos: {
            documento: [
              { ...numbered, id: '1000' },
              { ...unnumbered, id: '572982' },
            ],
          },
        },
      }),
    [`${api}1000.json`]: () => detail({ id: '1000', identificacao: numbered }),
    [`${api}572982.json`]: () => detail({ id: '572982', identificacao: unnumbered }),
    [`${api}LEI/18301216/0.json`]: () =>
      Response.json({
        DetalheDocumento: {
          documentos: {
            documento: [
              { id: '1000', identificacao: numbered },
              { id: '572982', identificacao: unnumbered },
            ],
          },
        },
      }),
  });
  success(
    await runToolContract(tools.lookupCitation, {
      citations: ['Lei de 16 de dezembro de 1830', 'Lei de 16 de dezembro de 1830, seq 00'],
    }),
    {
      results: [
        { status: 'found', norm: { id: '572982' } },
        { status: 'found', parsed: { sequence: '0' }, norm: { id: '572982', sequence: '0' } },
      ],
    },
  );
  expect(fetchMock.mock.calls.map(([url]) => url.href)).toEqual([
    `${api}lista.json?tipo=LEI&data=18301216`,
    `${api}572982.json`,
    `${api}LEI/18301216/0.json`,
  ]);
});

it('resolves equivalent selectors once and keeps each input and provision on upstream failure', async () => {
  const fetchMock = network({
    [`${api}LEI/13709/2018.json`]: () => Response.json({ unexpected: {} }),
  });
  const citations = ['Lei 13.709/2018, Art. 1', 'LEI nº 13709/2018, Art. 26, § 1º, II'];
  success(await runToolContract(tools.lookupCitation, { citations }), {
    results: [
      {
        input: citations[0],
        provision: 'Art. 1º',
        status: 'unavailable',
        reason: 'upstream_response_invalid',
      },
      {
        input: citations[1],
        provision: 'Art. 26, § 1º, II',
        status: 'unavailable',
        reason: 'upstream_response_invalid',
      },
    ],
  });
  expect(fetchMock.mock.calls.map(([url]) => url.href)).toEqual([`${api}LEI/13709/2018.json`]);
});

it('preserves partial citation results when one required upstream response fails', async () => {
  const fetchMock = network({
    [`${api}LEI/13709/2018.json`]: () => detail(),
    [`${api}LEI/13710/2018.json`]: () => Response.json({ unexpected: {} }),
    [`${api}LEI/13711/2018.json`]: () => Response.json({ DetalheDocumento: { documentos: '' } }),
  });
  failure(
    await runToolContract(tools.lookupCitation, { citations: [] }),
    JsonRpcErrorCode.InvalidParams,
    'citations',
  );
  expect(fetchMock).not.toHaveBeenCalled();
  success(
    await runToolContract(tools.lookupCitation, {
      citations: ['Lei 13709/2018', 'Lei 13710/2018', 'Lei 13711/2018'],
    }),
    {
      results: [
        { status: 'found', norm: { id } },
        {
          status: 'unavailable',
          reason: 'upstream_response_invalid',
          guidance: 'Retry this citation when the legal source is reachable.',
        },
        { status: 'not_found', reason: 'not_found' },
      ],
      unprocessed: [],
    },
  );
});

it('serves the original publication when consolidation is unavailable and retains provenance', async () => {
  const fetchMock = network({
    [`${api}${id}.json`]: () => detail(),
    [planaltoUrl]: () => new Response('Página não encontrada', { status: 404 }),
    [publicationUrl]: () =>
      new Response(
        '<div class="alert">Este texto não substitui o Diário Oficial.</div><html xmlns:o="urn:schemas-microsoft-com:office:office"><body><p class="Epigrafeparagrafo">Lei nº 13.709</p><p>Art. 1º Esta Lei dispõe sobre dados pessoais.</p></body></html>',
      ),
  });
  const output = success(await runToolContract(tools.getText, { norm: id }), {
    found: true,
    kind: 'whole',
    requested_version: 'consolidated',
    served_version: 'as_published',
    served_language: 'pt',
    source: 'as_published',
    publication_id: '27457354',
    url: publicationUrl,
    source_date: '2018-08-15',
    source_date_basis: 'official_publication',
    acts_after_source: {
      status: 'known',
      acts: [expect.objectContaining({ id: later.codnormaposterior, date_basis: 'signature' })],
    },
    notices: expect.arrayContaining([
      'Consolidated text was unavailable. The original publication is served.',
    ]),
  });
  expect(output).toHaveProperty(
    'markdown',
    expect.stringContaining('Esta Lei dispõe sobre dados pessoais.'),
  );
  expect(output).toHaveProperty('acts_after_source.acts.0.provisions.0', {
    address: 'Art. 26, § 1º, II',
    dispositivo: 'Art. 26, § 1, Inciso 2',
    action: 'Alteração',
    note: 'Redação provisória',
  });
  expect(fetchMock.mock.calls.map(([url]) => url.href)).toEqual([
    `${api}${id}.json`,
    planaltoUrl,
    publicationUrl,
  ]);
  success(await runToolContract(tools.getText, { norm: id, publication_id: '99' }), {
    found: true,
    kind: 'unavailable',
    reason: 'publication_not_in_norm',
    alternatives: [{ publication_id: '27457354', kind: 'PUB', has_text: true }],
  });
  failure(
    await runToolContract(tools.getText, { norm: id, publication_id: '27457354', language: 'fr' }),
    JsonRpcErrorCode.InvalidParams,
    'differs from the explicit publication language',
    'publication_language_conflict',
  );
});

it('follows outline section IDs and preserves article requests beyond the selection cap', async () => {
  const longText = 'A redação permanece disponível. '.repeat(800);
  network({
    [`${api}${id}.json`]: () => detail(),
    [publicationUrl]: () =>
      new Response(
        `<html xmlns:o="urn:schemas-microsoft-com:office:office"><body><h1>CAPÍTULO I</h1><p>Art. 1º ${longText}</p><h1>CAPÍTULO II</h1><p>Art. 25 Outra matéria.</p><h2>Seção I</h2><p>Art. 26 A redação deste artigo.</p><p>§ 1º O parágrafo nesta seção.</p><p>II - O inciso nesta seção.</p><h1>CAPÍTULO III</h1><p>Art. 27 Próxima matéria.</p></body></html>`,
      ),
  });
  const input = { norm: id, publication_id: '27457354' };
  const outline = tools.getText.output.parse(
    success(await runToolContract(tools.getText, input), {
      kind: 'outline',
      publication_id: '27457354',
      sections: [
        expect.objectContaining({ heading: 'CAPÍTULO I' }),
        expect.objectContaining({
          heading: 'CAPÍTULO II',
          id: '7ae26210582619ec-2',
          articles: { first: 'Art. 25', last: 'Art. 26' },
        }),
        expect.objectContaining({
          heading: 'Seção I',
          articles: { first: 'Art. 26', last: 'Art. 26' },
        }),
        expect.objectContaining({ heading: 'CAPÍTULO III' }),
      ],
    }),
  );
  const section = outline.sections?.[1]?.id;
  const nested = outline.sections?.[2]?.id;
  if (!section || !nested) throw new Error('Expected IDs for the chapter and its subsection');
  const selected = tools.getText.output.parse(
    success(
      await runToolContract(tools.getText, {
        ...input,
        sections: [section, nested, 'stale-id', section],
      }),
      {
        kind: 'selected',
        selections: [
          {
            input: section,
            status: 'found',
            markdown: expect.stringContaining('O inciso nesta seção.'),
          },
          {
            input: nested,
            status: 'found',
            markdown: expect.stringContaining('O inciso nesta seção.'),
          },
          {
            input: 'stale-id',
            status: 'not_found',
            reason: expect.stringContaining('Request a new outline'),
          },
          { input: section, status: 'found', same_as_selection: 1 },
        ],
      },
    ),
  );
  const chapter = selected.selections?.[0]?.markdown;
  const subsection = selected.selections?.[1]?.markdown;
  expect(chapter).toContain('Outra matéria.');
  expect(chapter).not.toContain('Próxima matéria.');
  expect(subsection).not.toContain('Outra matéria.');
  expect(chapter?.length).toBe(outline.sections?.[1]?.estimated_characters);
  expect(subsection?.length).toBe(outline.sections?.[2]?.estimated_characters);
  expect(selected.selections?.[3]).not.toHaveProperty('markdown');
  const address = 'Art. 26, § 1º, II';
  const selection = tools.getText.output.parse(
    success(
      await runToolContract(tools.getText, {
        ...input,
        articles: [
          address,
          'Art. 99',
          'invalid',
          ...Array.from({ length: 7 }, () => address),
          'Art. 1º',
        ],
      }),
      { kind: 'selected', remaining_articles: ['Art. 1º'] },
    ),
  );
  expect(selection.selections).toHaveLength(10);
  expect(selection.selections?.[0]).toMatchObject({
    input: address,
    status: 'found',
    address,
    markdown: expect.stringContaining('O inciso nesta seção.'),
    later_changes: [
      {
        id: '30762959',
        name: 'Medida Provisória nº 869 de 27/12/2018',
        date: '2018-12-27',
        address,
        action: 'Alteração',
      },
    ],
  });
  expect(selection.selections?.[1]).toMatchObject({
    input: 'Art. 99',
    status: 'not_found',
    later_changes: [],
  });
  expect(selection.selections?.[2]).toMatchObject({
    input: 'invalid',
    status: 'not_found',
    reason: 'The provision address was not recognized.',
  });
  expect(selection.selections?.[2]).not.toHaveProperty('later_changes');
  expect(selected.selections?.[0]).not.toHaveProperty('later_changes');
  failure(
    await runToolContract(tools.getText, { norm: id, articles: [] }),
    JsonRpcErrorCode.InvalidParams,
    'articles',
  );
});

it('matches later wording evidence within the resolved constitutional scope', async () => {
  const article = 'Art. 7º';
  const effect = (dispositivo: string) => ({ dispositivo, comentario: 'Alteração' });
  network({
    [`${api}${id}.json`]: () =>
      detail({
        ...norm(),
        vides: {
          vide: {
            ...later,
            itens: {
              item: [
                effect('CF, Art. 7, Caput, Inciso 1'),
                effect('ADCT, Art. 7, § 1º'),
                effect('ADCT, Art. 7, § 3º'),
                effect('ADCT, Art. 7'),
                effect('Redação sem endereço'),
              ],
            },
          },
        },
      }),
    [publicationUrl]: () =>
      new Response(`<html xmlns:o="urn:schemas-microsoft-com:office:office"><body>
      <p>Art. 7º Texto principal.</p>
      <p>ATO DAS DISPOSIÇÕES CONSTITUCIONAIS TRANSITÓRIAS</p>
      <p>Art. 7º Texto transitório.</p><p>§ 1º Disposição.</p>
    </body></html>`),
  });
  const output = tools.getText.output.parse(
    success(
      await runToolContract(tools.getText, {
        norm: id,
        version: 'as_published',
        articles: [article, 'CF, Art. 7', 'ADCT, Art. 7, § 1', 'Art. 7, § 2'],
      }),
      { kind: 'selected' },
    ),
  );
  expect(output.selections?.[0]).toMatchObject({
    status: 'ambiguous',
    candidates: ['CF, Art. 7º', 'ADCT, Art. 7º'],
  });
  expect(output.selections?.[0]).not.toHaveProperty('later_changes');
  expect(output.selections?.[1]?.later_changes).toEqual([
    {
      id: later.codnormaposterior,
      name: later.nomeNormaPosterior,
      date: '2018-12-27',
      date_basis: 'signature',
      dispositivo: 'CF, Art. 7, Caput, Inciso 1',
      action: 'Alteração',
      address: 'CF, Art. 7º, I',
    },
  ]);
  expect(output.selections?.[2]?.later_changes).toEqual([
    {
      id: later.codnormaposterior,
      name: later.nomeNormaPosterior,
      date: '2018-12-27',
      date_basis: 'signature',
      dispositivo: 'ADCT, Art. 7, § 1º',
      action: 'Alteração',
      address: 'ADCT, Art. 7º, § 1º',
    },
    {
      id: later.codnormaposterior,
      name: later.nomeNormaPosterior,
      date: '2018-12-27',
      date_basis: 'signature',
      dispositivo: 'ADCT, Art. 7',
      action: 'Alteração',
      address: 'ADCT, Art. 7º',
      scope: 'enclosing',
    },
  ]);
  expect(output.selections?.[3]).toMatchObject({ status: 'not_found' });
  expect(output.selections?.[3]).not.toHaveProperty('later_changes');
  expect(output.acts_after_source?.acts?.[0]?.provisions).toContainEqual({
    dispositivo: 'Redação sem endereço',
    action: 'Alteração',
  });
});

it.each([
  [
    'CON',
    '<p>Art. 10. Principal.</p><h1>ATO DAS DISPOSIÇÕES CONSTITUCIONAIS TRANSITÓRIAS</h1><p>Art. 10. ADCT.</p>',
    'CF, Art. 10, § 8º',
    'Texto principal, Art. 10, § 8º',
    'ADCT, Art. 10, § 8º',
  ],
  ['ADCT', '<p>Art. 10. ADCT.</p>', 'ADCT, Art. 10, § 8º', 'Art. 10, § 8º', 'CF, Art. 10, § 8º'],
] as const)(
  'resolves dated revocations in the %s namespace',
  async (type, body, item, selector, otherScope) => {
    network({
      [`${api}${id}.json`]: () =>
        detail({
          ...norm(),
          identificacao: { ...identity, tipo: type },
          publicacoes: {
            publicacao: {
              ...norm().publicacoes.publicacao,
              tipo: 'ATMVA',
              dispositivo: 'Compilação Monovigente',
              dataAtualizacao: '2021-01-01T00:00:00Z',
            },
          },
          vides: {
            vide: { ...later, itens: { item: { dispositivo: item, comentario: 'Revogação' } } },
          },
        }),
      [publicationUrl]: () =>
        new Response(
          `<html xmlns:o="urn:schemas-microsoft-com:office:office"><body>${body}</body></html>`,
        ),
    });
    const output = tools.getText.output.parse(
      success(
        await runToolContract(tools.getText, {
          norm: id,
          articles: ['Art. 10, § 8º', selector, otherScope],
        }),
        {
          kind: 'selected',
          selections: [
            { status: type === 'CON' ? 'not_found' : 'revoked' },
            { status: 'revoked', revoking_act: { id: later.codnormaposterior }, later_changes: [] },
            { status: 'not_found' },
          ],
        },
      ),
    );
    if (type === 'CON') expect(output.selections?.[0]).not.toHaveProperty('later_changes');
  },
);

it('returns dated revocation with the linked publisher note in both response surfaces', async () => {
  network({
    [`${api}${id}.json`]: () =>
      detail({
        ...norm(),
        vides: {
          vide: {
            ...later,
            itens: { item: { dispositivo: 'Art. 55-B, caput', comentario: 'Revogação' } },
          },
        },
      }),
    [planaltoUrl]: () =>
      new Response(
        '<meta charset="utf-8"><p>LEI Nº 13.709, DE 14 DE AGOSTO DE 2018</p><p>Art. 55. (VETADO).</p><p><strike>Art. 55-B. Antigo.</strike> <a href="/act.htm">(Revogado pela Lei X)</a></p>',
        { headers: { 'Last-Modified': 'Sat, 01 Jan 2022 12:00:00 GMT' } },
      ),
  });
  success(await runToolContract(tools.getText, { norm: id, articles: ['Art. 55', 'Art. 55-B'] }), {
    kind: 'selected',
    selections: [
      { status: 'found', markdown: 'Art. 55. (VETADO).' },
      {
        status: 'revoked',
        revoking_act: { id: later.codnormaposterior },
        markdown: 'Art. 55-B. [(Revogado pela Lei X)](<https://www.planalto.gov.br/act.htm>)',
        later_changes: [],
      },
    ],
  });
});

it('requires both an annotation-only provision and dated corroboration for a printed revocation', async () => {
  network({
    [`${api}${id}.json`]: () =>
      detail({
        ...norm(),
        vides: {
          vide: {
            ...later,
            itens: {
              item: ['Art. 2º', 'Art. 3º', 'Art. 4º, caput'].map((dispositivo) => ({
                dispositivo,
                comentario: 'Revogação',
              })),
            },
          },
        },
      }),
    [planaltoUrl]: () =>
      new Response(
        `<meta charset="utf-8"><p>LEI Nº 13.709, DE 14 DE AGOSTO DE 2018</p>
      <p>Art. 2<sup>o</sup> <a href="/act.htm">(Revogado pela Lei X)</a></p>
      <p>Art. 3º Mantém a regra (Revogado no dispositivo referido).</p>
      <p>Art. 4º (Revogado pela Lei X)</p><p>§ 1º Conteúdo ativo.</p>
      <p>Art. 5º (Revogado pela Lei X)</p>`,
        { headers: { 'Last-Modified': 'Sat, 01 Jan 2022 12:00:00 GMT' } },
      ),
  });
  success(
    await runToolContract(tools.getText, {
      norm: id,
      articles: ['Art. 2º', 'Art. 3º', 'Art. 4º', 'Art. 4º, caput', 'Art. 5º'],
    }),
    {
      selections: [
        { status: 'revoked', markdown: expect.stringContaining('(Revogado pela Lei X)') },
        { status: 'found', markdown: 'Art. 3º Mantém a regra (Revogado no dispositivo referido).' },
        { status: 'found', markdown: expect.stringContaining('§ 1º Conteúdo ativo.') },
        { status: 'revoked', markdown: 'Art. 4º (Revogado pela Lei X)' },
        { status: 'found', markdown: 'Art. 5º (Revogado pela Lei X)' },
      ],
    },
  );
});

it.each([false, true])(
  'keeps each printed note and dated status separate with history %s',
  async (include_superseded) => {
    const articles = [
      'Art. 53',
      'Art. 54',
      'Art. 60',
      'Art. 72',
      'Art. 1625',
      'Art. 86',
      'Art. 87',
      'Art. 95, caput',
      'Art. 95, Parágrafo único',
    ];
    const grouped = 'Art. 1.620. a 1.629. (Revogados pela Lei X) Vigência';
    const html = `<meta charset="utf-8"><p>LEI Nº 13.709, DE 14 DE AGOSTO DE 2018</p>
 <p>Arts. 52 a 58 . <a href="/a">(Revogados pelo Decreto-lei nº 406, de 1968</a></p>
 <p><b></b>Arts. 59 a 62 (Revogados pelo Ato Complementar nº 31, de 1966)</p>
 <p>Arts. 71 a 73 (Revogados pelo Decreto-lei nº 406, de 1968</p>
 <p>${grouped}</p>
 <p><font>Art. 86.</font> <a href="/b">(Revogado)</a> (Produção de efeito)<br>
 <font>Art. 87.</font> <a href="/c">(Revogado)</a></p>
 <p><b></b>Art. 95. (Revogado)<br>Parágrafo único. <a href="/d">(Revogado pelo Ato Complementar)</a></p>`;
    let dated = true;
    network({
      [`${api}${id}.json`]: () =>
        detail({
          ...norm(),
          vides: {
            vide: {
              ...later,
              itens: {
                item: articles
                  .filter((address) => address !== 'Art. 54' && address !== 'Art. 87')
                  .map((dispositivo) => ({ dispositivo, comentario: 'Revogação' })),
              },
            },
          },
        }),
      [planaltoUrl]: () =>
        new Response(html, {
          headers: dated ? { 'Last-Modified': 'Sat, 01 Jan 2022 12:00:00 GMT' } : {},
        }),
    });
    const read = () => runToolContract(tools.getText, { norm: id, articles, include_superseded });
    const shared =
      'Arts. 52 a 58 . [(Revogados pelo Decreto-lei nº 406, de 1968](<https://www.planalto.gov.br/a>)';
    const revoked = { status: 'revoked', revoking_act: { id: later.codnormaposterior } };
    success(await read(), {
      source: 'planalto',
      selections: [
        { ...revoked, address: 'Art. 53', markdown: shared },
        { status: 'found', address: 'Art. 54', markdown: shared },
        { ...revoked, address: 'Art. 60', markdown: expect.stringContaining('59 a 62') },
        { ...revoked, address: 'Art. 72', markdown: expect.stringContaining('71 a 73') },
        { ...revoked, address: 'Art. 1625', markdown: grouped },
        {
          ...revoked,
          address: 'Art. 86',
          markdown: 'Art. 86. [(Revogado)](<https://www.planalto.gov.br/b>) (Produção de efeito)',
        },
        {
          status: 'found',
          address: 'Art. 87',
          markdown: 'Art. 87. [(Revogado)](<https://www.planalto.gov.br/c>)',
        },
        { ...revoked, address: 'Art. 95, caput', markdown: '<b></b>Art. 95. (Revogado)' },
        {
          ...revoked,
          address: 'Art. 95, Parágrafo único',
          markdown:
            'Parágrafo único. [(Revogado pelo Ato Complementar)](<https://www.planalto.gov.br/d>)',
        },
      ],
    });
    dated = false;
    success(await read(), {
      acts_after_source: { status: 'unknown' },
      selections: articles.map((address) => ({ status: 'found', address })),
    });
  },
);

it.each([false, true])('reports LGPD revocations with include_superseded %s', async (include) => {
  const vide = (
    codnormaposterior: string,
    nomeNormaPosterior: string,
    datAssinatura: string,
    datapub: string,
    item: { dispositivo: string; comentario: string }[],
  ) => ({
    codnormaposterior,
    nomeNormaPosterior,
    datAssinatura,
    datapub,
    comentario: 'Declaração de Alteração Permanente',
    itens: { item },
  });
  network({
    [`${api}${id}.json`]: () =>
      detail({
        ...norm(),
        vides: {
          vide: [
            vide('31172769', 'Lei nº 13.853 de 08/07/2019', '08/07/2019', '09/07/2019', [
              { dispositivo: 'Art. 7, § 1 ', comentario: 'Revogação' },
              { dispositivo: 'Art. 55-A, § 1 ', comentario: 'Acréscimo' },
              { dispositivo: 'Art. 55-B, caput ', comentario: 'Acréscimo' },
            ]),
            vide('36512455', 'Lei nº 14.460 de 25/10/2022', '25/10/2022', '26/10/2022', [
              { dispositivo: 'Art. 55-A, § 1 ', comentario: 'Revogação' },
              { dispositivo: 'Art. 55-B, caput ', comentario: 'Revogação' },
              { dispositivo: 'Art. 55-C, caput, Inciso 5 ', comentario: 'Revogação' },
            ]),
          ],
        },
      }),
    /** Trimmed from Planalto's consolidated LGPD (Last-Modified 2026-04-23). */
    [planaltoUrl]: () =>
      new Response(
        `<meta charset="utf-8"><p>LEI Nº 13.709, DE 14 DE AGOSTO DE 2018</p>
<p>Art. 7º O tratamento de dados pessoais somente poderá ser realizado nas seguintes hipóteses:</p>
<p><strike>§ 1º Nos casos de aplicação do disposto nos incisos II e III do caput deste artigo e excetuadas as hipóteses previstas no art. 4º desta Lei, o titular será informado das hipóteses em que será admitido o tratamento de seus dados.</strike> <span style="text-decoration:line-through"><a href="../Mpv/mpv869.htm#art3">(Revogado pela Medida Provisória nº 869, de 2018)</a></span></p>
<p>§ 1º <a href="#art3">(Revogado)</a>. <a href="../../../_Ato2019-2022/2019/Lei/L13853.htm#art2">(Redação dada pela Lei nº 13.853, de 2019)</a></p>
<p><span style="text-decoration:line-through">Art. 55-A. Fica criada, sem aumento de despesa, a Autoridade Nacional de Proteção de Dados (ANPD), órgão da administração pública federal, integrante da Presidência da República. <a href="../../../_Ato2019-2022/2019/Lei/L13853.htm#art2">(Incluído pela Lei nº 13.853, de 2019)</a></span></p>
<p><span style="text-decoration:line-through">§ 1º A natureza jurídica da ANPD é transitória e poderá ser transformada pelo Poder Executivo em entidade da administração pública federal indireta, submetida a regime autárquico especial e vinculada à Presidência da República. <a href="../../../_Ato2019-2022/2019/Lei/L13853.htm#art2">(Incluído pela Lei nº 13.853, de 2019)</a></span> <strike><a href="../../../_Ato2019-2022/2022/Mpv/mpv1124.htm#art9">(Revogado pela Medida Provisória nº 1.124, de 2022)</a></strike> <a href="../../../_Ato2019-2022/2022/Lei/L14460.htm#art9">(Revogado pela Lei nº 14.460, de 2022)</a></p>
<p>Art. 55-A. Fica criada a Agência Nacional de Proteção de Dados (ANPD), autarquia de natureza especial vinculada ao Ministério da Justiça e Segurança Pública. <a href="../../../_Ato2023-2026/2026/Lei/L15352.htm#art1">(Redação dada pela Lei nº 15.452, de 2026)</a></p>
<p><strike>Art. 55-B. É assegurada autonomia técnica e decisória à ANPD. <a href="../../../_Ato2019-2022/2019/Lei/L13853.htm#art2">(Incluído pela Lei nº 13.853, de 2019)</a></strike> <strike><a href="../../../_Ato2019-2022/2022/Mpv/mpv1124.htm#art9">(Revogado pela Medida Provisória nº 1.124, de 2022)</a></strike> <a href="../../../_Ato2019-2022/2022/Lei/L14460.htm#art9">(Revogado pela Lei nº 14.460, de 2022)</a></p>
<p>Art. 55-C. A ANPD é composta de: <a href="../../../_Ato2019-2022/2019/Lei/L13853.htm#art2">(Incluído pela Lei nº 13.853, de 2019)</a></p>
<p><strike>V - Procuradoria; e <a href="../../../_Ato2019-2022/2022/Mpv/mpv1124.htm#art7">(Redação dada pela Medida Provisória nº 1.124, de 2022)</a></strike></p>
<p>V - (revogado); <a href="../../../_Ato2019-2022/2022/Lei/L14460.htm#art7">(Redação dada pela Lei nº 14.460, de 2022)</a></p>`,
        { headers: { 'Last-Modified': 'Thu, 23 Apr 2026 23:33:33 GMT' } },
      ),
  });
  const revoked14460 = {
    status: 'revoked',
    revoking_act: { id: '36512455', name: 'Lei nº 14.460 de 25/10/2022', date: '2022-10-26' },
  };
  const output = tools.getText.output.parse(
    success(
      await runToolContract(tools.getText, {
        norm: id,
        articles: ['Art. 55-B', 'Art. 55-A, § 1º', 'Art. 7º, § 1º', 'Art. 55-C, V', 'Art. 55-A'],
        include_superseded: include,
      }),
      {
        kind: 'selected',
        source: 'planalto',
        selections: [
          { ...revoked14460, address: 'Art. 55-B' },
          { ...revoked14460, address: 'Art. 55-A, § 1º' },
          {
            status: 'revoked',
            address: 'Art. 7º, § 1º',
            revoking_act: {
              id: '31172769',
              name: 'Lei nº 13.853 de 08/07/2019',
              date: '2019-07-09',
            },
          },
          { ...revoked14460, address: 'Art. 55-C, V' },
          { status: 'found', address: 'Art. 55-A' },
        ],
      },
    ),
  );
  const markdown = output.selections?.map((selection) => selection.markdown ?? '') ?? [];
  expect(markdown.slice(0, 4).map((text) => text.includes('<del>'))).toEqual(
    Array(4).fill(include),
  );
  expect(markdown[0]).toMatch(/\[\(Revogado pela Lei nº 14\.460, de 2022\)\]\([^)]+\)$/u);
  expect(markdown[2]).toMatch(include ? /^<del>§ 1º Nos casos[\s\S]*\n\n§ 1º \[/u : /^§ 1º \[/u);
  expect(markdown[3]).toMatch(
    include ? /^<del>V - Procuradoria; e[\s\S]*\n\nV - \(revogado\);/u : /^V - \(revogado\);/u,
  );
  expect(markdown[4]).not.toContain('§ 1º');
  expect(output).not.toHaveProperty('norm_revocation');
});

it('returns a later revocation in full on both surfaces without revoking a missing provision', async () => {
  const kind = 'Declaração de Revogação Permanente da Norma no Todo';
  network({
    [`${api}${id}.json`]: () =>
      detail({
        ...norm(),
        vides: {
          vide: [
            later,
            {
              codnormaposterior: '38039732',
              nomeNormaPosterior: 'Lei nº 14.785 de 27/12/2023',
              datAssinatura: '27/12/2023',
              datapub: '28/12/2023',
              comentario: kind,
              itens: null,
            },
          ],
        },
      }),
    [planaltoUrl]: () =>
      new Response(
        '<meta charset="utf-8"><p>LEI Nº 13.709, DE 14 DE AGOSTO DE 2018</p><p>Art. 1º Texto.</p>',
        { headers: { 'Last-Modified': 'Sat, 01 Jan 2022 12:00:00 GMT' } },
      ),
  });
  const act = { id: '38039732', name: 'Lei nº 14.785 de 27/12/2023', date: '2023-12-28' };
  const output = tools.getText.output.parse(
    success(await runToolContract(tools.getText, { norm: id, articles: ['Art. 1º', 'Art. 2º'] }), {
      kind: 'selected',
      source_date: '2022-01-01',
      acts_after_source: {
        status: 'known',
        acts: [{ ...act, date_basis: 'publication', provisions: [] }],
      },
      selections: [
        { status: 'found', markdown: 'Art. 1º Texto.' },
        { status: 'not_found', reason: 'No matching provision appears in the served text.' },
      ],
    }),
  );
  expect(output.norm_revocation).toEqual({ ...act, date_basis: 'publication', kind });
});

it('revokes only provisions the text prints under an earlier revocation in full, with its notice on both surfaces', async () => {
  const kind = 'Declaração de Revogação Permanente da Norma no Todo';
  const act = { id: '33382036', name: 'Lei nº 14.133 de 01/04/2021', date: '2021-04-01' };
  network({
    [`${api}${id}.json`]: () =>
      detail({
        ...norm(),
        vides: {
          vide: [
            later,
            {
              codnormaposterior: act.id,
              nomeNormaPosterior: act.name,
              datAssinatura: '01/04/2021',
              datapub: '01/04/2021',
              comentario: kind,
              itens: null,
            },
          ],
        },
      }),
    [planaltoUrl]: () =>
      new Response(
        '<meta charset="utf-8"><p>LEI Nº 13.709, DE 14 DE AGOSTO DE 2018</p><p>Art. 1º Texto.</p><p><strike>Art. 2º Texto anterior.</strike></p>',
        { headers: { 'Last-Modified': 'Sat, 01 Jan 2022 12:00:00 GMT' } },
      ),
  });
  const output = tools.getText.output.parse(
    success(
      await runToolContract(tools.getText, {
        norm: id,
        articles: ['Art. 1º', 'Art. 2º', 'Art. 99'],
      }),
      {
        kind: 'selected',
        source_date: '2022-01-01',
        norm_revocation: { ...act, date_basis: 'publication', kind },
        notices: expect.arrayContaining([
          `Senado records ${act.name}, published 2021-04-01, as revoking this norm in full. Printed provisions may not be in force.`,
        ]),
        selections: [
          { status: 'found', markdown: 'Art. 1º Texto.' },
          {
            status: 'revoked',
            address: 'Art. 2º',
            revoking_act: act,
            reason: 'Senado records the whole norm revoked on or before the source date.',
          },
          { status: 'not_found', reason: 'No matching provision appears in the served text.' },
        ],
      },
    ),
  );
  const [printed, , absent] = output.selections ?? [];
  expect(printed).not.toHaveProperty('revoking_act');
  expect(absent).not.toHaveProperty('revoking_act');
});

it('groups nested provisions by affected act in both directions and continues to a second page', async () => {
  network({ [`${api}${id}.json`]: () => detail() });
  const input = { norm: id, direction: 'both' as const, view: 'by_article' as const, limit: 1 };
  const first = tools.getChanges.output.parse(
    success(await runToolContract(tools.getChanges, input), {
      found: true,
      norm_id: id,
      total: 3,
      next_offset: 1,
      relations: [{ direction: 'changes', act_id: '613730' }],
      rows: [
        {
          norm_id: '613730',
          address: 'Art. 7º, I',
          acts: [{ relation: 0, items: [{ action: 'Acréscimo' }] }],
        },
      ],
    }),
  );
  expect(first.page_token).toEqual(expect.any(String));
  success(
    await runToolContract(tools.getChanges, { ...input, offset: 1, page_token: first.page_token }),
    {
      total: 3,
      next_offset: 2,
      relations: [{ direction: 'changed_by', act_id: '30762959' }],
      rows: [
        {
          norm_id: id,
          address: 'Art. 26, § 1º, II',
          acts: [
            {
              relation: 0,
              items: [
                {
                  action: 'Alteração',
                  senado_address: 'Art. 26, § 1, Inciso 2',
                  note: 'Redação provisória',
                },
              ],
            },
          ],
        },
      ],
    },
  );
  success(await runToolContract(tools.getChanges, { ...input, date_from: '2020-01-01' }), {
    total: 0,
    relations: [],
    rows: [],
  });
  failure(
    await runToolContract(tools.getChanges, {
      ...input,
      date_from: '2020-01-01',
      date_to: '2019-12-31',
    }),
    JsonRpcErrorCode.InvalidParams,
    'start date must be on or before',
    'invalid_range',
  );
});

it('pages reference vocabularies with provenance and rejects a token from another topic', async () => {
  const fetchMock = network({});
  const first = tools.listReference.output.parse(
    success(await runToolContract(tools.listReference, { topic: 'types', limit: 1 }), {
      topic: 'types',
      snapshot: { source: 'bundle', observed_at: expect.any(String) },
      next_offset: 1,
      rows: [{ code: '18', sigla: 'ACD', parent_code: '412' }],
    }),
  );
  expect(first.page_token).toEqual(expect.any(String));
  const next = { offset: 1, limit: 1, page_token: first.page_token };
  success(await runToolContract(tools.listReference, { topic: 'types', ...next }), {
    next_offset: 2,
    rows: [{ code: '36606984', sigla: 'ACG' }],
  });
  failure(
    await runToolContract(tools.listReference, { topic: 'actions', ...next }),
    JsonRpcErrorCode.Conflict,
    'Restart at offset 0',
    'page_changed',
  );
  success(await runToolContract(tools.listReference, { topic: 'publications', limit: 200 }), {
    rows: expect.arrayContaining([
      expect.objectContaining({ sigla: 'PUB', version: 'as_published' }),
      expect.objectContaining({ sigla: 'ATMVATRA', version: 'translation' }),
    ]),
  });
  success(await runToolContract(tools.listReference, { topic: 'actions', limit: 200 }), {
    rows: expect.arrayContaining([
      expect.objectContaining({ label: 'Revogação', changes_text: true }),
    ]),
  });
  success(await runToolContract(tools.listReference, { topic: 'relations', offset: 9999 }), {
    offset: 9999,
    rows: [],
  });
  success(await runToolContract(tools.listReference, {}), {
    topic: 'overview',
    overview: { coverage: { ready: false }, type_note: expect.stringContaining('ADCon') },
    rows: [],
  });
  expect(fetchMock).not.toHaveBeenCalled();
});
