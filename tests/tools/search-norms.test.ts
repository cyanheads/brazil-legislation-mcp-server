/** @fileoverview MCP search grammar, live fallback, and headnote projection contracts. */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { NormSummary } from '@/services/senado/types.js';

const year = { year_from: 2025, year_to: 2025 };
const january = { date_from: '2025-01-01', date_to: '2025-01-31' };
const opening = 'ABERTURA: Jurisdição, Constituição e ação.';
const body =
  `${opening} ${'Argumento anterior. '.repeat(20)}MEIO AMBIENTE e Saúde Pública! ${'Argumento posterior. '.repeat(20)}`.trim();
const summary = (id: string, fields: Partial<NormSummary>): NormSummary => ({
  id,
  date_signed: '2025-01-15',
  name: `Norma ${id}`,
  nicknames: [],
  stf_ruling: false,
  type: 'LEI-n',
  type_name: 'Lei Numerada',
  ...fields,
});
const act = summary('10', { number: '13709', ementa: 'Proteção de dados pessoais.' });
const ruling = summary('20', {
  ementa: body,
  type: 'ADI',
  stf_ruling: true,
  nicknames: ['ADI ambiental'],
});
const another = summary('30', { ementa: 'Proteção de dados financeiros e direito dos pessoais.' });
const absent = summary('40', {
  date_signed: '2025-02-15',
  nicknames: ['Sem ementa'],
  type: 'ADI',
  stf_ruling: true,
});
const longAct = summary('50', { date_signed: '2025-02-15', ementa: body });
const summaries = [act, ruling, another, absent, longAct];
const liveRecord = {
  id: '101',
  tipo: 'ADI',
  descricao: 'Ação Direta de Inconstitucionalidade',
  norma: 'ADI-42-2025-01-15',
  normaNome: 'ADI 42',
  numero: '13709',
  dataassinatura: '15/01/2025',
  anoassinatura: '2025',
  ementa: body,
};

let directory: string;
let tool: typeof import('@/mcp-server/tools/definitions/search-norms.tool.js').searchNorms;
let mirror: typeof import('@/services/mirror/mirror.js').mirror;
let createMirror: typeof import('@/services/mirror/mirror.js').createLegislationMirror;

beforeEach(async () => {
  vi.resetModules();
  directory = await mkdtemp(join(tmpdir(), 'brlaw-search-contract-'));
  vi.stubEnv('BRLAW_DATA_DIR', directory);
  ({ mirror, createLegislationMirror: createMirror } = await import('@/services/mirror/mirror.js'));
  ({ searchNorms: tool } = await import('@/mcp-server/tools/definitions/search-norms.tool.js'));
});

afterEach(async () => {
  await mirror.close();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true });
});

async function seed(rows = summaries) {
  const fixture = createMirror({
    path: join(directory, 'legislation.sqlite'),
    floor: 2024,
    now: () => Date.parse('2025-12-30T12:00:00Z'),
    fetchYear: async (signedYear) => (signedYear === 2025 ? rows : []),
  });
  try {
    await fixture.runSync('init', new AbortController().signal);
  } finally {
    await fixture.close();
  }
}

function upstream(status: number, rows = [liveRecord]) {
  const fetchMock = vi.fn((input: URL) => {
    expect(input.origin).toBe('https://legis.senado.leg.br');
    expect(input.pathname).toBe('/dadosabertos/legislacao/lista.json');
    return status === 200
      ? Response.json({ ListaDocumento: { documentos: rows.length ? { documento: rows } : '' } })
      : new Response(null, { status, headers: { 'Retry-After': '60' } });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

async function search(input: Record<string, unknown>) {
  const result = await runToolContract(tool, input);
  const [text] = result.content;
  if (text?.type !== 'text') throw new Error('Expected MCP text content');
  if (result.isError) throw new Error(text.text);
  expect(JSON.parse(text.text)).toEqual(result.structuredContent);
  return tool.output.parse(result.structuredContent);
}

async function error(input: Record<string, unknown>, code: JsonRpcErrorCode, reason: string) {
  const result = await runToolContract(tool, input);
  expect(result.isError).toBe(true);
  expect(result.structuredContent).toMatchObject({ error: { code, data: { reason } } });
  const [text] = result.content;
  expect(text?.type === 'text' && text.text).toContain(reason);
  return result;
}

it('leaves optional empty form controls unset without removing empty array elements', async () => {
  await seed();
  expect(
    await search({ query: 'dados', date_from: '', date_to: '', sort: '', ementa: '' }),
  ).toMatchObject({
    total: 2,
    filters: { sort: 'relevance' },
  });
  await error({ types: [''] }, JsonRpcErrorCode.InvalidParams, 'invalid_arguments');
  await error({ date_from: '2025-02-30' }, JsonRpcErrorCode.InvalidParams, 'invalid_arguments');
});

it('keeps accent-insensitive plain terms, punctuation, family filters, and page boundaries', async () => {
  await seed();
  const input = { query: 'PROTEÇÃO, dados', types: ['LEI'], sort: 'newest', limit: 1 };
  const first = await search(input);
  expect(first).toMatchObject({ total: 2, rows: [{ id: '10' }], next_offset: 1, source: 'mirror' });
  const next = { ...input, offset: 1, page_token: first.page_token };
  expect(await search(next)).toMatchObject({ total: 2, rows: [{ id: '30' }] });
  expect(await search({ ...next, offset: 3 })).toMatchObject({
    total: 2,
    rows: [],
    truncated: false,
  });
  expect(await search({ ...input, query: 'desconhecido' })).toMatchObject({ total: 0, rows: [] });
  expect(await search({ query: 'PROTEÇÃO - dados', sort: 'oldest' })).toMatchObject({
    total: 2,
    rows: [{ id: '10' }, { id: '30' }],
  });
  expect(await search({ ...input, query: 'protecao', limit: 201 })).toMatchObject({
    total: 2,
    limit: 200,
  });
});

it('applies phrases, OR, prefix, and exclusions with the documented precedence', async () => {
  await seed();
  const ids = async (query: string) =>
    (await search({ query, sort: 'oldest' })).rows.map(({ id }) => id);
  expect(await ids('"dados pessoais"')).toEqual(['10']);
  expect(await ids('dados -financeiros OR ambien*')).toEqual(['10', '20', '50']);
  expect(await ids('dados -pessoais OR "saúde pública"')).toEqual(['20', '50']);
  expect(await ids('"SEM EMENTA"')).toEqual(['40']);
  expect(
    await ids(`dados ${Array.from({ length: 600 }, (_, i) => `-sintetico${i}`).join(' ')}`),
  ).toEqual(['10', '30']);
});

it('preserves pre-expansion continuation tokens for literal searches', async () => {
  const { createHash } = await import('node:crypto');
  await seed();
  const query = '"dados"';
  const sort = 'oldest' as const;
  const { identity, generation } = await mirror.search(
    { query, sort, limit: 1, offset: 0 },
    AbortSignal.timeout(5000),
  );
  const oldToken = createHash('sha256')
    .update(JSON.stringify(['brlaw_search_norms', 'mirror', { query, sort }, identity, generation]))
    .digest('base64url');
  expect(await search({ query, sort, limit: 1, offset: 1, page_token: oldToken })).toMatchObject({
    total: 2,
    rows: [{ id: '30' }],
  });
});

it('finishes a pre-expansion walk with its literal matches and original token', async () => {
  const { createHash } = await import('node:crypto');
  await seed([
    ...summaries,
    summary('15', { ementa: 'Acesso ao dado.' }),
    summary('35', { ementa: 'Os dados.' }),
  ]);
  const query = 'dados';
  const sort = 'oldest' as const;
  const input = { query, sort, limit: 1 };
  const { identity, generation } = await mirror.search(
    { ...input, offset: 0 },
    AbortSignal.timeout(5000),
  );
  const legacyToken = (tokenQuery = query, tokenGeneration = generation) =>
    createHash('sha256')
      .update(
        JSON.stringify([
          'brlaw_search_norms',
          'mirror',
          { query: tokenQuery, sort },
          identity,
          tokenGeneration,
        ]),
      )
      .digest('base64url');
  const oldToken = legacyToken();
  expect(await search({ ...input, offset: 1, page_token: oldToken })).toMatchObject({
    total: 3,
    rows: [{ id: '30' }],
    next_offset: 2,
    page_token: oldToken,
    notices: [],
  });
  expect(await search({ ...input, offset: 2, page_token: oldToken })).toMatchObject({
    total: 3,
    rows: [{ id: '35' }],
    truncated: false,
    notices: [],
  });
  const current = await search(input);
  expect(current).toMatchObject({ total: 4, rows: [{ id: '10' }] });
  expect(current.page_token).not.toBe(oldToken);
  expect(await search({ ...input, offset: 1, page_token: current.page_token })).toMatchObject({
    total: 4,
    rows: [{ id: '15' }],
  });
  for (const invalid of [legacyToken('pessoais'), legacyToken(query, generation - 1), 'invalid']) {
    await error(
      { ...input, offset: 1, page_token: invalid },
      JsonRpcErrorCode.Conflict,
      'page_changed',
    );
  }
});

it('expands vetted number pairs inside boolean terms and reports the effective variants', async () => {
  await seed([
    summary('1', { ementa: 'Agrotóxicos, licitações, plataforma digital, regulamentos legais.' }),
    summary('2', { ementa: 'Agrotóxico, licitação, plataformas digitais, regulamento legal.' }),
    summary('3', { ementa: 'Agrotóxico, licitação, plataforma digitais, regulamento legal.' }),
    summary('4', { ementa: 'Cais, mais, pais, sem, com.' }),
    summary('5', { ementa: 'Cal, mal, pai, Sens, Cons.' }),
    summary('6', {
      ementa: `${'Abertura '.repeat(40)}Novas licitações ${'verificadas '.repeat(35)}`,
    }),
  ]);
  const find = (query: string) => search({ query, sort: 'oldest' });
  for (const [singular, plural] of [
    ['agrotóxico', 'agrotóxicos'],
    ['licitação', 'licitações'],
    ['legal', 'legais'],
    ['regulamento', 'regulamentos'],
  ] as const) {
    const exact = (await find(`"${singular}" OR "${plural}"`)).rows.map(({ id }) => id);
    expect((await find(singular)).rows.map(({ id }) => id)).toEqual(exact);
    expect((await find(plural)).rows.map(({ id }) => id)).toEqual(exact);
  }
  expect(await find('plataforma digital -digitais OR cais')).toMatchObject({
    rows: [{ id: '1' }, { id: '4' }],
  });
  expect(await find('"plataforma digital" OR licitaçõe*')).toMatchObject({
    rows: [{ id: '1' }, { id: '6' }],
    notices: [],
  });
  const longQuery = Array.from({ length: 600 }, () => 'agrotóxico').join(' ');
  expect(await find(longQuery)).toMatchObject({
    rows: [{ id: '1' }, { id: '2' }, { id: '3' }],
    notices: ['Expanded Portuguese number forms: agrotoxico / agrotoxicos.'],
  });
  for (const [q, id] of [
    ['cais', '4'],
    ['mais', '4'],
    ['país', '4'],
    ['cal', '5'],
    ['mal', '5'],
    ['pai', '5'],
    ['sem', '4'],
    ['com', '4'],
    ['sens', '5'],
    ['cons', '5'],
  ] as const) {
    expect(await find(q)).toMatchObject({ rows: [{ id }], notices: [] });
  }
  const query = 'licitacao';
  const first = await search({ query, sort: 'oldest', limit: 1, ementa: 'snippet' });
  expect(first).toMatchObject({
    total: 4,
    rows: [{ id: '1' }],
    next_offset: 1,
    notices: [expect.stringContaining('licitacoes')],
  });
  const next = await search({
    query,
    sort: 'oldest',
    limit: 2,
    offset: 1,
    page_token: first.page_token,
    ementa: 'snippet',
  });
  expect(next).toMatchObject({ rows: [{ id: '2' }, { id: '3' }], next_offset: 3 });
  const last = await search({
    query,
    sort: 'oldest',
    limit: 2,
    offset: 3,
    page_token: next.page_token,
    ementa: 'snippet',
  });
  expect(last).toMatchObject({
    rows: [{ id: '6', ementa: expect.stringMatching(/^… .*Novas licitações/) }],
    truncated: false,
  });
  expect(
    await search({ query, sort: 'oldest', limit: 201, offset: 5, page_token: next.page_token }),
  ).toMatchObject({
    rows: [],
    limit: 200,
    truncated: false,
    notices: [expect.stringContaining('licitacoes'), expect.stringContaining('maximum page size')],
  });
  expect(await search({ query, year_to: 1980 })).toMatchObject({
    total: 0,
    rows: [],
    notices: [
      expect.stringContaining('licitacoes'),
      expect.stringContaining('Search in Portuguese'),
    ],
  });
});

it('combines pasted phrases, logical operators and exclusions within alternatives', async () => {
  await seed([...summaries, summary('60', { ementa: 'Dados and or not.' })]);
  const ids = async (query: string) =>
    (await search({ query, sort: 'oldest' })).rows.map((r) => r.id);
  for (const phrase of ['“dados pessoais”', '„dados pessoais“', '«dados pessoais»']) {
    expect(await ids(phrase)).toEqual(['10']);
    expect(await ids(`proteção -${phrase} OR “sem ementa”`)).toEqual(['30', '40']);
  }
  for (const dash of ['-', '–', '—', '−', '‑', '‐']) {
    expect(await ids(`dados ${dash}financeiros`)).toEqual(['10', '60']);
    expect(await ids(`dados ${dash}“dados pessoais”`)).toEqual(['30', '60']);
    expect(await ids(`dados${dash}pessoais`)).toEqual(['10', '30']);
    expect(await ids(`dados ${dash} pessoais`)).toEqual(['10', '30']);
  }
  expect(await ids('dados and or not')).toEqual(['60']);
  expect(await ids('dados AND "NOT"')).toEqual(['60']);
  const input = { query: 'dados AND NOT “dados pessoais” OR ambien*', limit: 1, sort: 'oldest' };
  const page = await search(input);
  expect(page).toMatchObject({ total: 4, rows: [{ id: '20' }], next_offset: 1 });
  expect(page.notices).toContainEqual(expect.stringContaining('NOT'));
  expect(await search({ ...input, page_token: page.page_token, offset: 1 })).toMatchObject({
    rows: [{ id: '30' }],
  });
  expect(await ids('NOT financeiros dados')).toEqual(['10', '60']);
  expect((await search({ query: 'dados -"dados pessoais"' })).notices.join(' ')).not.toContain(
    'NOT',
  );
  expect(await search({ query: '!!!' })).toMatchObject({
    total: 0,
    rows: [],
    notices: [expect.stringMatching(/no searchable word/i)],
  });
});

it('rejects a continuation from before a pasted operator changed the result set', async () => {
  const { createHash } = await import('node:crypto');
  await seed();
  const query = '“meio ambiente”';
  const sort = 'oldest' as const;
  const { identity, generation } = await mirror.search(
    { query, sort, limit: 1, offset: 0 },
    AbortSignal.timeout(5000),
  );
  const page_token = createHash('sha256')
    .update(JSON.stringify(['brlaw_search_norms', 'mirror', { query, sort }, identity, generation]))
    .digest('base64url');
  await error({ query, sort, offset: 1, page_token }, JsonRpcErrorCode.Conflict, 'page_changed');
});

it('classifies malformed operators before opening the index and supplies recovery', async () => {
  for (const query of [
    '“dados pessoais',
    'NOT',
    'dados NOT',
    'dados NOT OR pessoais',
    'dados OR NOT pessoais',
    'dados NOT -pessoais',
    'dados NOT NOT pessoais',
    'dados AND AND pessoais',
    'dados AND',
    'dados NOT "!!!"',
    '-“dados pessoais”',
    'dados –“sem fim',
    'OR dados',
    'dados OR',
    'dados OR OR lei',
    '"dados',
    '""',
    '*',
    'dado*s',
    '-dados',
    `${'dados '.repeat(3000)}"`,
  ]) {
    const result = await error({ query }, JsonRpcErrorCode.InvalidParams, 'invalid_query');
    expect(result.structuredContent).toMatchObject({
      error: { data: { recovery: { hint: expect.stringContaining('OR') } } },
    });
    expect(result.content[0]).toMatchObject({ text: expect.stringContaining('Recovery:') });
  }
});

it('expands reversible Portuguese endings and leaves unpredictable plurals literal', async () => {
  const { compileSearchQuery } = await import('@/services/mirror/compile-search-query.js');
  for (const [singular, plural] of [
    ['jovem', 'jovens'],
    ['papel', 'papéis'],
    ['lençol', 'lençóis'],
    ['barril', 'barris'],
    ['servidor', 'servidores'],
    ['ação', 'ações'],
  ] as const) {
    const exact = compileSearchQuery(`"${singular}" OR "${plural}"`);
    expect(exact.expansions).toEqual([]);
    const fts = compileSearchQuery(singular);
    expect(fts.expansions).toHaveLength(1);
    expect(fts.match).toBe(`(${exact.match.split(' OR ').sort().join(' OR ')})`);
    expect(compileSearchQuery(plural)).toEqual(fts);
  }
  for (const word of ['órgão', 'órgãos', 'mãe', 'mães', 'países', 'bens'])
    expect(compileSearchQuery(word).expansions).toEqual([]);
});

it('normalizes padded exact numbers on both paths and rejects empty type selectors', async () => {
  await seed();
  upstream(200);
  const number = '013709';
  expect(await search({ number })).toMatchObject({
    filters: { number: '13709' },
    rows: [{ id: '10' }],
  });
  expect(await search({ ...year, number })).toMatchObject({
    filters: { number: '13709' },
    rows: [{ id: '101' }],
  });
  expect(await search({ number: '13.709' })).toMatchObject({ rows: [{ id: '10' }] });
  await error({ types: [] }, JsonRpcErrorCode.InvalidParams, 'invalid_arguments');
});

it('uses a completed observed year on a typed upstream timeout and preserves date bounds', async () => {
  await seed();
  const fetchMock = upstream(504);
  const first = await search({ ...year, limit: 2 });
  expect(first).toMatchObject({
    source: 'mirror',
    coverage: { ready: true },
    total: 5,
    rows: [{ id: '40' }, { id: '50' }],
    next_offset: 2,
    notices: [expect.stringContaining('Senado')],
  });
  const next = await search({ ...year, limit: 2, offset: 2, page_token: first.page_token });
  expect(next).toMatchObject({ rows: [{ id: '10' }, { id: '20' }], next_offset: 4 });
  expect(next.rows[1]?.ementa).toContain(`${opening} Argumento`);
  expect(next.rows[1]?.ementa).not.toBe(body);
  expect(await search({ ...january, types: ['LEI'], number: '013709' })).toMatchObject({
    source: 'mirror',
    total: 1,
    rows: [{ id: '10' }],
  });
  expect(await search({ year_from: 2024, year_to: 2024 })).toMatchObject({
    source: 'mirror',
    total: 0,
    rows: [],
  });
  await error({ year_from: 2023, year_to: 2023 }, JsonRpcErrorCode.Timeout, 'upstream_timeout');
  expect(fetchMock).toHaveBeenCalledTimes(5);
  upstream(200);
  await error(
    { ...year, limit: 2, offset: 2, page_token: first.page_token },
    JsonRpcErrorCode.Conflict,
    'page_changed',
  );
});

it('propagates live failure for a cold mirror and never masks a permanent upstream error', async () => {
  upstream(504);
  await error(year, JsonRpcErrorCode.Timeout, 'upstream_timeout');
  await seed();
  upstream(403);
  await error(year, JsonRpcErrorCode.ServiceUnavailable, 'upstream_http_error');
  upstream(200, []);
  expect(await search(year)).toMatchObject({ source: 'senado', total: 0, rows: [] });
});

it.each([
  [503, 'unavailable'],
  [429, 'rate-limited'],
])('preserves the typed Senado %i cause in fallback notices', async (status, wording) => {
  await seed();
  upstream(status);
  expect(await search(year)).toMatchObject({
    source: 'mirror',
    notices: [expect.stringContaining(wording)],
  });
});

it('returns live rows when a retry succeeds and propagates caller cancellation', async () => {
  await seed();
  const success = upstream(200);
  success.mockImplementationOnce(() => new Response(null, { status: 503 }));
  expect(await search(year)).toMatchObject({ source: 'senado', rows: [{ id: '101' }] });
  expect(success).toHaveBeenCalledTimes(2);

  const controller = new AbortController();
  vi.stubGlobal('fetch', () => {
    controller.abort(new DOMException('Fixture cancelled the live read.', 'AbortError'));
    return Promise.reject(controller.signal.reason);
  });
  const result = await runToolContract(
    tool,
    { year_from: 2024, year_to: 2024 },
    {
      context: { signal: controller.signal },
    },
  );
  expect(result.structuredContent).toMatchObject({
    error: { code: JsonRpcErrorCode.RequestCancelled, message: 'Fixture cancelled the live read.' },
  });
  expect(result.content[0]).toMatchObject({
    text: expect.stringContaining('Fixture cancelled the live read.'),
  });
});

it('projects source-faithful snippets without changing IDs, page tokens, or full output', async () => {
  await seed();
  const input = { query: 'meio ambiente OR sem', sort: 'oldest', limit: 1 };
  const first = await search(input);
  const [row] = first.rows;
  expect(row).toMatchObject({
    id: '20',
    ementa: expect.stringContaining('MEIO AMBIENTE e Saúde Pública!'),
  });
  expect(row?.ementa).toMatch(/^… .* …$/u);
  expect(row?.ementa?.replaceAll('…', '').trim().split(/\s+/u)).toHaveLength(32);
  const full = await search({ ...input, ementa: 'full' });
  expect(full).toMatchObject({ rows: [{ id: '20', ementa: body }], page_token: first.page_token });
  const next = { ...input, offset: 2, page_token: first.page_token };
  expect(await search(next)).toMatchObject({ rows: [{ id: '50', ementa: body }] });
  const abbreviated = await search({ ...next, ementa: 'snippet' });
  expect(abbreviated.rows[0]?.ementa).not.toBe(body);
  expect(abbreviated.rows[0]?.ementa).toContain('MEIO AMBIENTE e Saúde Pública!');
  const unmatched = await search({ query: 'ambiental' });
  expect(unmatched.rows[0]?.ementa).toMatch(/^ABERTURA: .* …$/u);
  expect((await search({ query: 'sem ementa', ementa: 'snippet' })).rows[0]).not.toHaveProperty(
    'ementa',
  );
  expect((await search({ query: 'dados pessoais', ementa: 'snippet' })).rows[0]?.ementa).toBe(
    'Proteção de dados pessoais.',
  );
});

it('projects an opening snippet only after live pagination', async () => {
  upstream(200, [liveRecord, { ...liveRecord, id: '102' }]);
  const first = await search({ ...year, limit: 1 });
  expect(first).toMatchObject({
    source: 'senado',
    total: 2,
    rows: [{ id: '101' }],
    next_offset: 1,
  });
  expect(first.rows[0]?.ementa).toMatch(/^ABERTURA: .* …$/u);
  expect(
    await search({ ...year, limit: 1, offset: 1, page_token: first.page_token, ementa: 'full' }),
  ).toMatchObject({
    source: 'senado',
    total: 2,
    rows: [{ id: '102', ementa: body }],
  });
});

it('keeps combining marks and original punctuation at the end of an indexed excerpt', async () => {
  const ending = 'A\u0301REA do Rio–São Francisco!';
  await seed([{ ...ruling, ementa: `${'Histórico. '.repeat(50)}${ending}` }]);
  const snippet = (await search({ query: '"area do rio"' })).rows[0]?.ementa;
  expect(snippet).toMatch(/^… /u);
  expect(snippet?.endsWith(ending)).toBe(true);
});
