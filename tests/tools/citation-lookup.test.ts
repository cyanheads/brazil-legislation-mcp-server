/** @fileoverview Citation resolution through the MCP contract and Senado HTTP boundary. */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const api = 'https://legis.senado.leg.br/dadosabertos/legislacao/';
const identity = {
  tipo: 'LEI-n',
  descricao: 'Lei Numerada',
  numero: '13709',
  norma: 'LEI-13709-2018-08-14',
  normaNome: 'Lei nº 13.709 de 14/08/2018',
  dataassinatura: '14/08/2018',
};
const lgpd = {
  id: '27457334',
  type: 'LEI-n',
  number: '13709',
  date_signed: '2018-08-14',
  type_name: 'Lei Numerada',
  name: 'Lei nº 13.709 de 14/08/2018',
  nicknames: ['LGPD'],
  stf_ruling: false,
};
const signal = new AbortController().signal;
let directory: string;
let mirrorModule: typeof import('@/services/mirror/mirror.js');
let lookupCitation: typeof import('@/mcp-server/tools/definitions/lookup-citation.tool.js').lookupCitation;

beforeEach(async () => {
  vi.resetModules();
  directory = await mkdtemp(join(tmpdir(), 'brlaw-citation-'));
  vi.stubEnv('BRLAW_DATA_DIR', directory);
  mirrorModule = await import('@/services/mirror/mirror.js');
  ({ lookupCitation } = await import('@/mcp-server/tools/definitions/lookup-citation.tool.js'));
  let clockMs = performance.now();
  vi.spyOn(performance, 'now').mockImplementation(() => (clockMs += 5_000));
});

afterEach(async () => {
  await mirrorModule.mirror.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true });
});

function detail(id: string, identificacao: object) {
  return Response.json({ DetalheDocumento: { documentos: { documento: { id, identificacao } } } });
}

function network(routes: Record<string, () => Response>) {
  const fetchMock = vi.fn((url: URL) => {
    const route = routes[url.href];
    if (!route) return new Response('Unexpected fixture request', { status: 418 });
    return route();
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

async function lookup(citations: string[]) {
  const result = await runToolContract(lookupCitation, { citations });
  expect(result.isError, JSON.stringify(result.structuredContent)).not.toBe(true);
  const [block] = result.content;
  if (block?.type !== 'text') throw new Error('Expected JSON text content');
  expect(JSON.parse(block.text)).toEqual(JSON.parse(JSON.stringify(result.structuredContent)));
  return lookupCitation.output.parse(result.structuredContent);
}

async function seed(rows: (typeof lgpd)[], floor = 2018) {
  const writer = mirrorModule.createLegislationMirror({
    path: join(directory, 'legislation.sqlite'),
    floor,
    now: () => Date.parse('2018-12-31T12:00:00Z'),
    fetchYear: async (year) => rows.filter((row) => row.date_signed.startsWith(String(year))),
  });
  try {
    await writer.runSync('init', signal);
  } finally {
    await writer.close();
  }
}

it('keeps one ordered row per accepted input and preserves the unprocessed tail', async () => {
  const invalid = await runToolContract(lookupCitation, { citations: [] });
  expect(invalid.isError).toBe(true);
  const inputs = ['123', ...Array.from({ length: 25 }, () => '')];
  const result = await lookup(inputs);
  expect(result.results.map(({ input }) => input)).toEqual(inputs.slice(0, 25));
  expect(result.results[0]).toMatchObject({ status: 'not_found', reason: 'missing_type' });
  expect(result.unprocessed).toEqual(['']);
});

it('stops additional live Senado calls after a timeout while keeping cache and LexML results', async () => {
  const good = `${api}LEI/13709/2018.json`;
  const bad = `${api}LEI/101/2018.json`;
  const next = `${api}LEI/102/2018.json`;
  const urn = 'urn:lex:br;sao.paulo:estadual:lei:2011-12-26;14662';
  const lex = `https://www.lexml.gov.br/urn/${urn}`;
  const fetchMock = network({
    [good]: () => detail(lgpd.id, identity),
    [bad]: () => new Response(null, { status: 504, headers: { 'retry-after': '20' } }),
    [next]: () => Response.json({ DetalheDocumento: { documentos: '' } }),
    [lex]: () => new Response(null, { status: 404 }),
  });
  await lookup(['Lei 13709/2018']);
  const values = await lookup([
    'Lei 101/2018',
    'Lei 102/2018',
    '',
    urn,
    'Lei 13709/2018',
    'Lei nº 101/2018',
  ]);
  expect(values.results.map(({ status, reason }) => [status, reason])).toEqual([
    ['unavailable', 'upstream_timeout'],
    ['unavailable', 'upstream_timeout'],
    ['not_found', 'empty_selector'],
    ['outside_base', 'outside_base'],
    ['found', undefined],
    ['unavailable', 'upstream_timeout'],
  ]);
  expect(fetchMock.mock.calls.map(([url]) => url.href)).toEqual([good, bad, lex]);
  expect((await lookup(['Lei 102/2018'])).results[0]?.status).toBe('not_found');
  expect(fetchMock.mock.calls.at(-1)?.[0].href).toBe(next);
});

it('propagates caller cancellation and does not request the next live selector', async () => {
  const controller = new AbortController();
  const fetchMock = vi.fn(() => {
    controller.abort();
    return Promise.reject(controller.signal.reason);
  });
  vi.stubGlobal('fetch', fetchMock);
  const result = await runToolContract(
    lookupCitation,
    { citations: ['Lei 101/2018', 'Lei 102/2018'] },
    { context: { signal: controller.signal } },
  );
  expect(result.isError).toBe(true);
  expect(result.structuredContent).toMatchObject({
    error: { code: JsonRpcErrorCode.RequestCancelled },
  });
  expect(result.content).toEqual([
    { type: 'text', text: expect.stringMatching(/^Error: .*operation was aborted\.?$/) },
  ]);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('routes Lei de nicknames through the shared resolver while retaining date failures', async () => {
  const nickname = 'Lei de Patentes';
  const patents = { ...lgpd, id: '551155', number: '9279', nicknames: [`${nickname} (2018)`] };
  await seed([patents]);
  network({
    [`${api}551155.json`]: () =>
      detail('551155', { ...identity, numero: '9279', apelido: nickname }),
  });
  const { getNorm } = await import('@/mcp-server/tools/definitions/get-norm.tool.js');
  const row = await runToolContract(getNorm, { norm: nickname });
  expect(row.structuredContent).toMatchObject({ found: true, norm: { id: '551155' } });
  const result = await lookup([
    nickname,
    'Lei de 31 de fevereiro de 1830',
    'Lei sem número, de ontem',
  ]);
  expect(result.results.map(({ status, reason }) => [status, reason])).toEqual([
    ['found', undefined],
    ['not_found', 'invalid_date'],
    ['not_found', 'invalid_date'],
  ]);
});

it('accepts typed variants, leading provisions and reissues with exact source identity', async () => {
  const mp = {
    tipo: 'MPV-cs',
    descricao: 'Medida Provisória com Sequencial',
    numero: '2200',
    anoassinatura: '2001',
  };
  const one = {
    ...mp,
    norma: 'MPV-2200-1',
    normaNome: 'Medida Provisória nº 2.200-1 de 27/07/2001',
    dataassinatura: '27/07/2001',
  };
  const two = {
    ...mp,
    norma: 'MPV-2200-2',
    normaNome: 'Medida Provisória nº 2.200-2 de 24/08/2001',
    dataassinatura: '24/08/2001',
  };
  network({
    [`${api}LEI/13709/2018.json`]: () => detail(lgpd.id, identity),
    [`${api}LEI/8078/1990.json`]: () =>
      detail('549954', { ...identity, numero: '8078', dataassinatura: '11/09/1990' }),
    [`${api}579494.json`]: () =>
      detail('579494', { ...identity, tipo: 'CON-v', dataassinatura: '05/10/1988' }),
    [`${api}lista.json?tipo=MPV&numero=2200`]: () =>
      Response.json({
        ListaDocumento: {
          documentos: {
            documento: [
              { id: '559101', ...one },
              { id: '559102', ...two },
            ],
          },
        },
      }),
    [`${api}559101.json`]: () => detail('559101', one),
    [`${api}559102.json`]: () => detail('559102', two),
    [`${api}MPV/2200/2001.json`]: () =>
      Response.json({
        DetalheDocumento: {
          documentos: {
            documento: [
              { id: '559101', identificacao: one },
              { id: '559102', identificacao: two },
            ],
          },
        },
      }),
  });
  const result = await lookup([
    'Lei Federal nº 13.709/2018',
    'Lei Ordinária nº 13.709/2018',
    'Lei nº 8.078/1990 (CDC)',
    'art. 5º da Constituição Federal',
    'MP 2.200-1/2001',
    'Medida Provisória nº 2.200-2/2001',
    'MP 2.200-3/2001',
    'Lei nº 9.456/1997, arts. 3º e 4º',
    'Constituição Federal, ADCT, art. 5º',
    'art. 5º do ADCT da Constituição Federal',
    'MP 2.200-1',
  ]);
  expect(result.results.map(({ norm }) => norm?.id)).toEqual([
    '27457334',
    '27457334',
    '549954',
    '579494',
    '559101',
    '559102',
    undefined,
    undefined,
    '579494',
    '579494',
    '559101',
  ]);
  expect(result.results[3]?.provision).toBe('Art. 5º');
  expect(result.results.slice(4, 7).map(({ parsed }) => parsed)).toMatchObject([
    { number: '2200', reissue: '1' },
    { number: '2200', reissue: '2' },
    { number: '2200', reissue: '3' },
  ]);
  expect(result.results[6]?.reason).toBe('not_found');
  expect(result.results[7]).toMatchObject({
    reason: 'unsupported_multiple_provisions',
    guidance: 'Submit each provision as a separate citation.',
  });
  expect(result.results[8]?.provision).toBe('ADCT, Art. 5º');
  expect(result.results[9]?.provision).toBe('ADCT, Art. 5º');
});

it('serves typed and nickname summaries with provenance and no live request', async () => {
  const clt = { ...lgpd, id: '530547', type: 'DEL', number: '5452', nicknames: ['CLT'] };
  await seed([lgpd, clt]);
  const fetchMock = network({});
  const { results } = await lookup(['CLT', 'Lei 13709/2018, art. 7º', 'LGPD', 'no such nickname']);
  expect(results).toMatchObject([
    {
      status: 'found',
      source: 'index',
      norm: { id: '530547' },
      coverage: { last_complete_sweep: expect.any(String) },
    },
    { status: 'found', source: 'index', norm: { id: '27457334' }, provision: 'Art. 7º' },
    { status: 'found', source: 'index', norm: { id: '27457334' } },
    { status: 'not_found', reason: 'not_found' },
  ]);
  expect(fetchMock).not.toHaveBeenCalled();
});

it('keeps malformed selector scans local even with long whitespace', async () => {
  const fetchMock = network({});
  const long = `art. 5º${' '.repeat(30_000)}malformado da Constituição Federal`;
  const { results } = await lookup([long, `Lei nº 12/xyz ${'('.repeat(20_000)}texto)`]);
  expect(results.map(({ reason }) => reason)).toEqual(['index_unavailable', 'invalid_citation']);
  expect(fetchMock).not.toHaveBeenCalled();
});
