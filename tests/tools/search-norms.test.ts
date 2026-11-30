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

it('classifies malformed operators before opening the index and supplies recovery', async () => {
  for (const query of [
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
