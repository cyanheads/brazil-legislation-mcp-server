/** @fileoverview Citation resolution through the MCP contract and Senado HTTP boundary. */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { NormSummary } from '@/services/senado/types.js';
import { cpuPerCallMicros, expectLinearGrowth } from '../helpers/cpu-timing.js';
import { article, articlePage, journal, journalPage } from '../services/lexml/bibliography.js';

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

function network(routes: Record<string, (init?: RequestInit) => Response | Promise<Response>>) {
  const fetchMock = vi.fn(async (url: URL, init?: RequestInit) => {
    const route = routes[url.href];
    if (!route) return new Response('Unexpected fixture request', { status: 418 });
    return route(init);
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

async function seed(rows: NormSummary[], floor = 2018, lastYear = 2018) {
  const writer = mirrorModule.createLegislationMirror({
    path: join(directory, 'legislation.sqlite'),
    floor,
    now: () => Date.parse(`${lastYear}-12-31T12:00:00Z`),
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

it('round-trips printed annex labels across selection, notices and history pages', async () => {
  const { getChanges } = await import('@/mcp-server/tools/definitions/get-changes.tool.js');
  const { getText } = await import('@/mcp-server/tools/definitions/get-text.tool.js');
  const documento = {
    id: lgpd.id,
    identificacao: identity,
    publicacoes: {
      publicacao: {
        id: '27457354',
        idBinario: '27457731',
        tipo: 'PUB',
        dispositivo: 'Publicação Original',
        temTexto: 'S',
        data: '15/08/2018',
      },
    },
    vides: {
      vide: ['Anexo 4-A  ', 'Anexo IV-A Art. 2', 'Anexo 4-A Art. 2', 'Anexo 4', 'Anexo 4-B'].map(
        (dispositivo, index) => ({
          codnormaposterior: String(100 + index),
          nomeNormaPosterior: `Lei nº ${100 + index}`,
          datAssinatura: '01/01/2022',
          comentario: 'Declaração de Alteração Permanente',
          itens: { item: { dispositivo, comentario: 'Alteração' } },
        }),
      ),
    },
  };
  network({
    [`${api}${lgpd.id}.json`]: () =>
      Response.json({ DetalheDocumento: { documentos: { documento } } }),
    'https://legis.senado.leg.br/norma/27457334/publicacao/27457731': () =>
      new Response(
        '<html xmlns:o="urn:schemas-microsoft-com:office:office"><body><p>Art. 1º Principal.</p><p>ANEXO IV</p><p>Texto.</p><p>ANEXO IV-A</p><p>Art. 2º Inserção.</p><p>ANEXO IV-B</p><p>Outro.</p></body></html>',
      ),
  });
  function parity(result: Awaited<ReturnType<typeof runToolContract>>) {
    const block = result.content[0];
    if (block?.type !== 'text') throw new Error('Expected text.');
    expect(result.isError, block.text).not.toBe(true);
    expect(JSON.parse(block.text)).toEqual(JSON.parse(JSON.stringify(result.structuredContent)));
    return result.structuredContent;
  }
  const norm = 'LGPD, Anexo IV-A';
  const first = getChanges.output.parse(
    parity(await runToolContract(getChanges, { norm, limit: 1 })),
  );
  expect(first).toMatchObject({
    total: 3,
    next_offset: 1,
    rows: [{ items: [{ address: 'Anexo 4-A', senado_address: 'Anexo 4-A  ' }] }],
  });
  for (const offset of [1, 2, 3]) {
    const result = parity(
      await runToolContract(getChanges, {
        norm: 'LGPD, Anexo 4-A',
        limit: 1,
        offset,
        page_token: first.page_token,
      }),
    );
    expect(result).toMatchObject({
      total: 3,
      offset,
      rows: offset === 3 ? [] : [{ act_id: String(100 + offset) }],
    });
  }
  expect(parity(await runToolContract(getChanges, { norm, view: 'by_article' }))).toMatchObject({
    total: 2,
  });
  expect(parity(await runToolContract(getChanges, { norm: 'LGPD, Art. 2' }))).toMatchObject({
    total: 0,
    notices: [expect.stringMatching(/ANEXO (IV|4)-A, Art\. 2º/)],
  });
  expect(
    parity(await runToolContract(getText, { norm: 'LGPD, Anexo 4-A', version: 'as_published' })),
  ).toMatchObject({
    selections: [
      { status: 'found', address: 'Anexo IV-A', markdown: expect.stringMatching(/Inserção\.$/) },
    ],
  });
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

const adctName = 'Ato das Disposições Constitucionais Transitórias';
const adctInputs = ['ADCT', adctName, 'ADCT, Art. 10'];
const adct = {
  id: '604119',
  type: 'ADCT',
  date_signed: '1988-10-05',
  type_name: adctName,
  name: adctName,
  nicknames: ['Disposições Transitórias da Constituição Federal'],
  stf_ruling: false,
};

it('resolves the existing source nickname from a completed index', async () => {
  await seed([adct], 1988, 1988);
  const fetchMock = network({});
  const { results } = await lookup(adct.nicknames);
  expect(results[0]).toMatchObject({ source: 'index', norm: { id: '604119' } });
  expect(fetchMock).not.toHaveBeenCalled();
});

it('resolves ADCT names and retains provision context in a completed index', async () => {
  await seed([adct], 1988, 1988);
  const fetchMock = network({});
  const { results } = await lookup(adctInputs);
  expect(results.map(({ source, norm }) => [source, norm?.id])).toEqual([
    ['index', '604119'],
    ['index', '604119'],
    ['index', '604119'],
  ]);
  expect(results[2]?.provision).toBe('Art. 10');
  expect(fetchMock).not.toHaveBeenCalled();
});

it('resolves ADCT names by live ID without a completed index', async () => {
  const fetchMock = network({
    [`${api}604119.json`]: () =>
      detail('604119', {
        tipo: 'ADCT',
        descricao: adct.name,
        normaNome: adct.name,
        norma: 'ADCT-1988-10-05',
        dataassinatura: '05/10/1988',
      }),
  });
  const { results } = await lookup(adctInputs);
  expect(results.map(({ norm }) => norm?.id)).toEqual(['604119', '604119', '604119']);
  expect(results[2]?.provision).toBe('Art. 10');
  expect(fetchMock.mock.calls.map(([url]) => url.href)).toEqual([`${api}604119.json`]);
});

it('keeps exact nicknames with terminal punctuation or year wording', async () => {
  await seed([
    { ...lgpd, id: '412461', nicknames: ['Água para todos.'] },
    { ...lgpd, id: '41800889', nicknames: ['Convenção TIR de 1975'] },
    { ...lgpd, id: '593598', nicknames: ['Pacote de abril.'] },
    { ...lgpd, id: '593595', nicknames: ['Pacote de abril.'] },
  ]);
  const { results } = await lookup([
    'Água para todos.',
    'Convenção TIR de 1975',
    'Pacote de abril.',
  ]);
  expect(results.map((r) => r.norm?.id ?? r.status)).toEqual(['412461', '41800889', 'ambiguous']);
});

it('distinguishes terminal indexed abbreviations from Roman components', async () => {
  await seed(
    [
      { ...lgpd, id: '549954', date_signed: '1990-09-11', nicknames: ['CDC'] },
      { ...lgpd, id: '523094', date_signed: '1967-02-28', nicknames: ['CM'] },
      { ...lgpd, id: '526578', date_signed: '1940-01-29', nicknames: ['CM'] },
      { ...lgpd, id: '548261', date_signed: '1976-12-07', nicknames: ['CVM'] },
      { ...lgpd, id: '385502', date_signed: '1991-02-14', nicknames: ['Lei Antitruste (III)'] },
      { ...lgpd, id: '529744', date_signed: '1942-09-04', nicknames: ['LICC'] },
      lgpd,
    ],
    1940,
    2018,
  );
  const { results } = await lookup(
    ['CDC', 'CM', 'CVM', 'III', 'LICC', 'CM/1967', 'CM de 1940'].map(
      (name) => `Art. 7º, I, ${name}`,
    ),
  );
  expect(results.map((r) => r.norm?.id ?? r.status)).toEqual([
    '549954',
    'ambiguous',
    '548261',
    '385502',
    '529744',
    '523094',
    '526578',
  ]);
  expect(results.every((r) => r.provision === 'Art. 7º, I')).toBe(true);
  const roman = await lookup([
    'Art. 5º, III',
    'Art. 5º, § 1º, iii.',
    'Art. 5º, III, LGPD',
    'Art. 5º, III da LGPD',
    'Art. 5º, III/1991',
    '“Art. 5º, III.”,',
    "'Art. 3º, § 2º, III'",
  ]);
  expect(roman.results.map((r) => r.norm?.id ?? r.status)).toEqual([
    'not_found',
    'not_found',
    '27457334',
    '27457334',
    '385502',
    'not_found',
    'not_found',
  ]);
  expect(roman.results.slice(2, 4).map((r) => r.provision)).toEqual([
    'Art. 5º, III',
    'Art. 5º, III',
  ]);
  expect((await lookup(['Art. 7º, CM de 1940'])).results[0]).toMatchObject({
    norm: { id: '526578' },
    provision: 'Art. 7º',
  });
  expect((await lookup(['LGPD, Art. 7º, CM'])).results[0]).toMatchObject({
    norm: { id: '27457334' },
    provision: 'Art. 7º, CM',
  });
});

it('keeps a nickname’s own terminal period inside pasted punctuation', async () => {
  await seed([
    { ...lgpd, id: '412461', nicknames: ['Água para todos.'] },
    { ...lgpd, id: '548280', nicknames: ['Lei das Sociedades Anônimas'] },
  ]);
  const { results } = await lookup(['Água para todos.,', 'Lei das S.A.;', 'Lei das S.A.']);
  expect(results.map((r) => r.norm?.id)).toEqual(['412461', '548280', '548280']);
});

it('prefers current aliases but confirms historical names in the requested year', async () => {
  const education = 'Lei de Diretrizes e Bases da Educação Nacional';
  await seed(
    [
      { ...lgpd, id: '551270', date_signed: '1996-12-20', nicknames: ['Lei Darcy Ribeiro'] },
      { ...lgpd, id: '547565', date_signed: '1971-08-11', nicknames: [education, 'LDB'] },
      { ...lgpd, id: '545856', date_signed: '1961-12-20', nicknames: [education] },
      { ...lgpd, id: '551380', date_signed: '1997-09-30', nicknames: ['Lei Geral das Eleições'] },
      { ...lgpd, id: '572085', date_signed: '2006-05-10', nicknames: ['Lei das Eleições'] },
      { ...lgpd, id: '552282', date_signed: '2002-01-10', nicknames: ['Código Civil'] },
    ],
    1961,
    2006,
  );
  const { results } = await lookup([
    'LDB, art. 24',
    'LDB/1971',
    'LDB/1996',
    education,
    `${education}/1961`,
    'Lei das Eleições',
    'Lei das Eleições/2006',
    'LDB de 1962',
    'Código Civil de 2002',
  ]);
  expect(results.map((r) => r.norm?.id ?? r.reason)).toEqual([
    '551270',
    '547565',
    '551270',
    '551270',
    '545856',
    '551380',
    '572085',
    'not_found',
    '552282',
  ]);
  expect(results[0]).toMatchObject({ provision: 'Art. 24', source: 'index' });
  const { resolve } = await import('@/domain/citations/resolve.js');
  network({
    [`${api}547565.json`]: () =>
      detail('547565', { ...identity, apelido: 'LDB', dataassinatura: '11/08/1971' }),
  });
  expect(await resolve('LDB/1971', signal)).toMatchObject({
    found: true,
    record: { id: '547565' },
  });
});

it('reports the missing historical index after a live alias year miss', async () => {
  network({
    [`${api}551270.json`]: () => detail('551270', { ...identity, dataassinatura: '20/12/1996' }),
    [`${api}549086.json`]: () => detail('549086', { ...identity, dataassinatura: '11/07/1984' }),
  });
  const { results } = await lookup(['LDB/1971', 'LDB/1996', 'LEP/1983', 'LEP de 1984']);
  expect(results).toMatchObject([
    { status: 'unavailable', reason: 'index_unavailable' },
    { status: 'found', norm: { id: '551270' } },
    { status: 'unavailable', reason: 'index_unavailable' },
    { status: 'found', norm: { id: '549086' } },
  ]);
  await mirrorModule.mirror.close();
  await seed(
    [{ ...lgpd, id: '549086', date_signed: '1984-07-11', nicknames: ['Lei de Execução Penal'] }],
    1983,
    1984,
  );
  expect((await lookup(['LEP/1983', 'LEP de 1984'])).results).toMatchObject([
    { status: 'not_found', reason: 'not_found' },
    { status: 'found', source: 'index', norm: { id: '549086' } },
  ]);
});

it('normalizes pasted citations and keeps dates precise', async () => {
  await seed(
    [
      lgpd,
      { ...lgpd, id: '33382036', number: '14133', date_signed: '2021-04-01' },
      { ...lgpd, id: '527942', type: 'DEL', number: '2848', date_signed: '1940-12-07' },
      { ...lgpd, id: '403333', type: 'DEC', number: '4074', date_signed: '2002-01-04' },
    ],
    1940,
    2021,
  );
  const { results } = await lookup([
    'LEI Nº 13.709, DE 14 DE AGOSTO DE 2018.',
    'Lei 13.709/2018,',
    '“Lei 13.709/2018”;',
    'Lei nº 13.709, de 14.8.2018',
    'Lei 13.709, de 14-08-2018',
    'L. 13.709/2018',
    'Lei 14.133, de 1º.4.2021',
    'Lei 14.133, de 1º/4/2021',
    'Dec.-lei 2.848/40',
    'Decreto‑Lei 2.848/1940',
    'Decreto–Lei 2.848/1940',
    'Dec. 4.074/2002',
    'Lei 13.709, de 31.2.2018',
    'Lei 13.709, de 14º/8/2018',
    'Lei 13.709, de 14.8-2018',
    '“LGPD”',
    'LGPD.',
  ]);
  expect(results.map((r) => r.norm?.id ?? r.reason)).toEqual([
    ...Array(6).fill('27457334'),
    '33382036',
    '33382036',
    '527942',
    '527942',
    '527942',
    '403333',
    'invalid_date',
    'invalid_date',
    'invalid_date',
    '27457334',
    '27457334',
  ]);
});

it('distinguishes ranges and lists from a single provision', async () => {
  await seed([lgpd]);
  const { results } = await lookup([
    'Lei 13.709/2018, art. 7º e art. 8º',
    'LGPD, art. 7º, I e II',
    'art. 7º e 8º da LGPD',
    'Lei 13.709/2018, art. 7º, §§ 3º e 4º',
    'art. 55-A a 55-M da LGPD',
    'art. 7º, I da LGPD',
  ]);
  expect(results.slice(0, 5).map((r) => r.reason)).toEqual(
    Array(5).fill('unsupported_multiple_provisions'),
  );
  expect(results[5]).toMatchObject({ status: 'found', provision: 'Art. 7º, I' });
});

it('resolves leading address chains and keeps ambiguous nicknames', async () => {
  await seed(
    [
      lgpd,
      { ...lgpd, id: '579494', date_signed: '1988-10-05', nicknames: [] },
      { ...lgpd, id: '527942', number: '2848', type: 'DEL', nicknames: ['CP'] },
      { ...lgpd, id: '552282', number: '10406', nicknames: ['CC'] },
      { ...lgpd, id: '573283', number: '3071', nicknames: ['CC'] },
    ],
    1988,
    2018,
  );
  const { results } = await lookup([
    'art. 5º, LXXIX, CF/88',
    'art. 7º, I, LGPD',
    'Lei 13.709/2018 - art. 7º',
    'inciso LXXIX do art. 5º da CF',
    '§ 2º do art. 121 do Código Penal',
    'parágrafo único do art. 147-B do CP',
    'caput do art. 55-A da LGPD',
    'alínea “b” do inciso II do art. 4º da LGPD',
    'art. 5º, X, alínea "a", da CF',
    'art. 5º, inc. X, da CF',
    'art. 5º CF',
    'art. 5º LGPD',
    'art. 5º, CC',
    'LGPD, art. 5º, CC',
    'parágrafo único da LGPD',
    'art. 5º Lei 13.709/2018',
    'art. 5º, CP',
    'art. 5º CP',
  ]);
  expect(results.map((r) => [r.norm?.id ?? r.status, r.provision])).toEqual([
    ['579494', 'Art. 5º, LXXIX'],
    ['27457334', 'Art. 7º, I'],
    ['27457334', 'Art. 7º'],
    ['579494', 'Art. 5º, LXXIX'],
    ['527942', 'Art. 121, § 2º'],
    ['527942', 'Art. 147-B, Parágrafo único'],
    ['27457334', 'Art. 55-A, caput'],
    ['27457334', 'Art. 4º, II, alínea b'],
    ['579494', 'Art. 5º, X, alínea a'],
    ['579494', 'Art. 5º, X'],
    ['579494', 'Art. 5º'],
    ['27457334', 'Art. 5º'],
    ['ambiguous', 'Art. 5º'],
    ['27457334', 'Art. 5º, CC'],
    ['not_found', undefined],
    ['27457334', 'Art. 5º'],
    ['527942', 'Art. 5º'],
    ['not_found', undefined],
  ]);
});

it('resolves constitutional aliases, standalone ADCT and year-qualified code nicknames', async () => {
  const constitution = {
    ...adct,
    id: '579494',
    name: 'Constituição da República Federativa do Brasil',
  };
  await seed(
    [
      adct,
      constitution,
      { ...lgpd, id: '584917', date_signed: '2015-03-16', nicknames: ['CPC'] },
      { ...lgpd, id: '547745', date_signed: '1973-01-11', nicknames: ['CPC'] },
      { ...lgpd, id: '552282', date_signed: '2002-01-10', nicknames: ['CC'] },
      { ...lgpd, id: '573283', date_signed: '1916-01-01', nicknames: ['CC'] },
      { ...lgpd, id: '3', date_signed: '2015-12-02', nicknames: ['CPC Especial/1973'] },
      { ...lgpd, id: '4', date_signed: '1973-01-12', nicknames: ['CPC Especial'] },
      { ...lgpd, id: '5', date_signed: '1973-01-13', nicknames: ['CPC Especial'] },
    ],
    1916,
    2015,
  );
  const fetchMock = network({});
  const { results } = await lookup([
    'art. 5º da CF',
    'CF, art. 5º',
    'art. 5º, LXIII, da CRFB/88',
    'art. 10 do ADCT',
    'art. 1.015 do CPC/2015',
    'CC/2002, art. 186',
    'CF/1988',
    'CPC/73',
    constitution.name,
    'CF/88',
    'CPC',
    'CC',
    'CPC/1999',
    'CPC Especial/1973',
    'CPC Especial/73',
    'ADCT, art. 10',
    'art. 10 do ADCT da Constituição Federal',
  ]);
  expect(results.map(({ norm, status, provision }) => [norm?.id ?? status, provision])).toEqual([
    ['579494', 'Art. 5º'],
    ['579494', 'Art. 5º'],
    ['579494', 'Art. 5º, LXIII'],
    ['604119', 'Art. 10'],
    ['584917', 'Art. 1015'],
    ['552282', 'Art. 186'],
    ['579494', undefined],
    ['547745', undefined],
    ['579494', undefined],
    ['579494', undefined],
    ['ambiguous', undefined],
    ['ambiguous', undefined],
    ['not_found', undefined],
    ['3', undefined],
    ['ambiguous', undefined],
    ['604119', 'Art. 10'],
    ['579494', 'ADCT, Art. 10'],
  ]);
  expect(results[14]?.candidates?.map(({ id }) => id)).toEqual(['5', '4']);
  expect(results[0]).toMatchObject({ source: 'index', coverage: { indexed_year_from: 1916 } });
  expect(fetchMock).not.toHaveBeenCalled();
});

it('confirms the year and nickname on live detail and resolves built-in aliases on a cold index', async () => {
  const { resolve } = await import('@/domain/citations/resolve.js');
  const constitutionDetail = {
    tipo: 'CF',
    descricao: 'Constituição Federal',
    normaNome: 'Constituição Federal',
    norma: 'CF-1988-10-05',
    dataassinatura: '05/10/1988',
  };
  const cpc = {
    ...identity,
    norma: 'LEI-13709-1973-01-11',
    dataassinatura: '11/01/1973',
    apelido: 'CPC',
  };
  const fetchMock = network({
    [`${api}579494.json`]: () => detail('579494', constitutionDetail),
    [`${api}547745.json`]: () => detail('547745', { ...cpc, dataassinatura: '11/01/1974' }),
    [`${api}584917.json`]: () => detail('584917', { ...cpc, dataassinatura: '16/03/2015' }),
  });
  const { results } = await lookup(['CF/1988', 'CRFB/1973', 'CPC/1973']);
  expect(results.map(({ norm, reason }) => norm?.id ?? reason)).toEqual([
    '579494',
    'not_found',
    'index_unavailable',
  ]);
  expect(fetchMock.mock.calls.map(([url]) => url.href)).toEqual([`${api}579494.json`]);
  await mirrorModule.mirror.close();
  await seed(
    [
      { ...lgpd, id: '547745', date_signed: '1973-01-11', nicknames: ['CPC'] },
      { ...lgpd, id: '584917', date_signed: '2015-03-16', nicknames: ['CPC'] },
    ],
    1973,
    2015,
  );
  expect(await resolve('art. 1.015 do CPC/2015', signal)).toMatchObject({
    found: true,
    record: { id: '584917' },
    provision: 'Art. 1015',
  });
  expect(await resolve('CPC/1973', signal)).toMatchObject({ found: false, reason: 'not_found' });
});

it('accepts ordinal first days and year-only wording in indexed citations', async () => {
  await seed(
    [
      lgpd,
      { ...lgpd, id: '530547', type: 'DEL', number: '5452', date_signed: '1943-05-01' },
      { ...lgpd, id: '33382036', number: '14133', date_signed: '2021-04-01' },
    ],
    1943,
    2021,
  );
  const fetchMock = network({});
  const { results } = await lookup([
    'Decreto-Lei nº 5.452, de 1º de maio de 1943',
    'Lei nº 14.133, de 1° de abril de 2021',
    'Lei nº 14.133, de 1o de abril de 2021',
    'Lei nº 13.709, de 2018',
    'Lei nº 13.709 de 2018',
    'Lei nº 13.709/2018',
    'Lei de 31 de fevereiro de 1830',
    'Lei nº 13.709, de 14º de agosto de 2018',
    'Lei sem número, de 2018',
    'Lei nº 13.709, de 0999',
  ]);
  expect(results.map(({ norm, reason }) => norm?.id ?? reason)).toEqual([
    '530547',
    '33382036',
    '33382036',
    '27457334',
    '27457334',
    '27457334',
    'invalid_date',
    'invalid_date',
    'invalid_date',
    'invalid_year',
  ]);
  expect(fetchMock).not.toHaveBeenCalled();
});

const vetoRecord = (tipo: string, day: string, normaNome: string) => ({
  tipo,
  descricao: normaNome,
  normaNome,
  numero: '198',
  norma: `${tipo}-198-2017-06-${day}`,
  dataassinatura: `${day}/06/2017`,
  anoassinatura: '2017',
});

it('selects the correct veto family, subtype and day using live Senado routes', async () => {
  const total = vetoRecord('MSVT', '19', 'Mensagem de Veto Total nº 198 de 19/06/2017');
  const partial = vetoRecord('MSVP', '20', 'Mensagem de Veto Parcial nº 198 de 20/06/2017');
  const fetchMock = network({
    [`${api}MSV/198/2017.json`]: () =>
      Response.json({
        DetalheDocumento: {
          documentos: {
            documento: [
              { id: '37906855', identificacao: total },
              { id: '37906856', identificacao: partial },
            ],
          },
        },
      }),
    [`${api}MSVT/198/2017.json`]: () => detail('37906855', total),
    [`${api}MSVP/198/2017.json`]: () => detail('37906856', partial),
    [`${api}lista.json?tipo=MSV&numero=198`]: () =>
      Response.json({
        ListaDocumento: { documentos: { documento: { id: '37906855', ...total } } },
      }),
    [`${api}37906855.json`]: () => detail('37906855', total),
  });
  const { results } = await lookup([
    'MSV 198/2017',
    'Mensagem de Veto nº 198 de 19/06/2017',
    'Mensagem de Veto Total nº 198 de 19/06/2017',
    'Mensagem de Veto Parcial nº 198 de 19/06/2017',
    'MSV 198',
  ]);
  expect(results[0]?.status).toBe('ambiguous');
  expect(results[0]?.candidates?.map(({ id }) => id)).toEqual(['37906855', '37906856']);
  expect(results.slice(1).map(({ norm, reason }) => norm?.id ?? reason)).toEqual([
    '37906855',
    '37906855',
    'not_found',
    '37906855',
  ]);
  expect(fetchMock.mock.calls.map(([url]) => url.href)).toEqual([
    `${api}MSV/198/2017.json`,
    `${api}MSVT/198/2017.json`,
    `${api}MSVP/198/2017.json`,
    `${api}lista.json?tipo=MSV&numero=198`,
    `${api}37906855.json`,
  ]);
});

it('round-trips official Senado titles and type codes through the index', async () => {
  const titles = [
    ['ADI', '6587', '33220800', 'Acórdão da Ação Direta de Inconstitucionalidade'],
    ['ADO', '55', '43040855', 'Acórdão da Ação Direta de Inconstitucionalidade por Omissão'],
    ['ADCon', '80', '43929654', 'Acórdão da Ação Declaratória de Constitucionalidade'],
    ['ADPF', '1241', '44460132', 'Acórdão da Arguição de Descumprimento de Preceito Fundamental'],
    ['RCD', '9', '559394', 'Resolução da Câmara dos Deputados'],
    ['RCN', '2', '41071372', 'Resolução do Congresso Nacional'],
    ['LDL', '13', '572946', 'Lei Delegada'],
    ['EMR', '1', '540699', 'Emenda Constitucional de Revisão'],
    ['MSVP', '198', '37906856', 'Mensagem de Veto Parcial'],
    ['MSVT', '198', '37906855', 'Mensagem de Veto Total'],
  ] as const;
  const rows = titles.map(([type, number, id, title]) => ({
    ...lgpd,
    id,
    type,
    number,
    name: `${title} nº ${number} de 14/08/2018`,
    stf_ruling: type.startsWith('AD'),
  }));
  await seed(rows);
  const fetchMock = network({});
  const { results } = await lookup([
    ...rows.map(({ name }) => name),
    'EMR 1/2018',
    'ECR 1/2018',
    'MSV 198/2018',
  ]);
  expect(results.slice(0, 12).map(({ norm, source }) => [norm?.id, source])).toEqual([
    ['33220800', 'index'],
    ['43040855', 'index'],
    ['43929654', 'index'],
    ['44460132', 'index'],
    ['559394', 'index'],
    ['41071372', 'index'],
    ['572946', 'index'],
    ['540699', 'index'],
    ['37906856', 'index'],
    ['37906855', 'index'],
    ['540699', 'index'],
    ['540699', 'index'],
  ]);
  expect(results[12]).toMatchObject({ status: 'ambiguous', source: 'index' });
  expect(results[12]?.candidates?.map(({ id }) => id).sort()).toEqual(['37906855', '37906856']);
  expect(fetchMock).not.toHaveBeenCalled();
});

it('uses Senado’s shared ADC route while keeping judgment and declaratory act identities distinct', async () => {
  const name = 'Acórdão da Ação Declaratória de Constitucionalidade nº 80 de 03/09/2026';
  const ruling = {
    ...identity,
    tipo: 'ADCon',
    numero: '80',
    norma: 'ADCon-80-2026-09-03',
    normaNome: name,
    dataassinatura: '03/09/2026',
    anoassinatura: '2026',
  };
  const act = {
    ...ruling,
    tipo: 'ADC-n',
    norma: 'ADC-80-2026-09-03',
    normaNome: 'Ato Declaratório nº 80 de 03/09/2026',
  };
  const fetchMock = network({
    [`${api}ADC/80/2026.json`]: () =>
      Response.json({
        DetalheDocumento: {
          documentos: {
            documento: [
              { id: '43929654', identificacao: ruling },
              { id: '12345', identificacao: act },
            ],
          },
        },
      }),
    [`${api}lista.json?tipo=ADC&numero=80`]: () =>
      Response.json({
        ListaDocumento: {
          documentos: {
            documento: [
              { id: '43929654', ...ruling },
              { id: '12345', ...act },
            ],
          },
        },
      }),
    [`${api}43929654.json`]: () => detail('43929654', ruling),
    [`${api}ADC/1/2018.json`]: () =>
      detail('27435523', {
        ...act,
        numero: '1',
        norma: 'ADC-1-2018-05-30',
        normaNome: 'Ato Declaratório nº 1 de 30/05/2018',
        dataassinatura: '30/05/2018',
      }),
  });
  const { results } = await lookup([name, 'ADCon 80', 'ADC 1/2018']);
  expect(results).toMatchObject([
    { status: 'found', norm: { id: '43929654', type: 'ADCon', stf_ruling: true } },
    { status: 'found', norm: { id: '43929654', type: 'ADCon', stf_ruling: true } },
    { status: 'not_found', reason: 'not_found' },
  ]);
  expect(fetchMock.mock.calls.map(([url]) => url.href)).toEqual([
    `${api}ADC/80/2026.json`,
    `${api}lista.json?tipo=ADC&numero=80`,
    `${api}43929654.json`,
    `${api}ADC/1/2018.json`,
  ]);
});

it('keeps ADC search filters on the distinct Ato Declaratório family', async () => {
  await seed([
    { ...lgpd, id: '27435523', type: 'ADC-n', number: '1', date_signed: '2018-05-30' },
    { ...lgpd, id: '43929654', type: 'ADCon', number: '80', stf_ruling: true },
  ]);
  const fetchMock = network({});
  const { searchNorms } = await import('@/mcp-server/tools/definitions/search-norms.tool.js');
  const result = await runToolContract(searchNorms, { types: ['ADC'] });
  expect(result.isError).not.toBe(true);
  expect(result.structuredContent).toMatchObject({ rows: [{ id: '27435523', type: 'ADC-n' }] });
  const [block] = result.content;
  if (block?.type !== 'text') throw new Error('Expected JSON text content');
  expect(JSON.parse(block.text)).toEqual(JSON.parse(JSON.stringify(result.structuredContent)));
  expect(fetchMock).not.toHaveBeenCalled();
});

const senadoUrn = (urn: string) => `${api}urn.json?urn=${encodeURIComponent(urn)}`;
const lexmlUrn = (urn: string) => `https://www.lexml.gov.br/urn/${urn}`;
/** Senado urn.json identities as captured, covering each federal authority shape. */
const heldUrns = [
  [
    'urn:lex:br:camara.deputados:resolucao:1991-09-25;9',
    '559394',
    {
      tipo: 'RCD',
      descricao: 'Resolução da Câmara dos Deputados',
      numero: '9',
      norma: 'RCD-9-1991-09-25',
      normaNome: 'Resolução da Câmara dos Deputados nº 9 de 25/09/1991',
      dataassinatura: '25/09/1991',
      apelido: 'RCD-9-1991-09-25',
    },
  ],
  [
    'urn:lex:br:presidente.republica:mensagem.veto.parcial:2018-08-14;451',
    '27457364',
    {
      tipo: 'MSVP',
      descricao: 'Mensagem de Veto Parcial',
      numero: '451',
      norma: 'MSVP-451-2018-08-14',
      normaNome: 'Mensagem de Veto Parcial nº 451 de 14/08/2018',
      dataassinatura: '14/08/2018',
      apelido: 'MSVP-451-2018-08-14',
    },
  ],
  [
    'urn:lex:br:presidente.congresso.nacional:ato:2016-05-02;20',
    '593763',
    {
      tipo: 'APN-n',
      descricao: 'Ato do Presidente do Congresso Nacional Numerado',
      numero: '20',
      norma: 'APN-20-2016-05-02',
      normaNome: 'Ato do Presidente do Congresso Nacional nº 20 de 02/05/2016',
      dataassinatura: '02/05/2016',
      apelido: 'APN-20-2016-05-02',
    },
  ],
  [
    'urn:lex:br:senado.federal;mesa.diretora:ato:2001-01-30;1',
    '43296718',
    {
      tipo: 'AMS',
      descricao: 'Ato da Mesa do Senado Federal',
      numero: '1',
      norma: 'AMS-1-2001-01-30',
      normaNome: 'Ato da Mesa do Senado Federal nº 1 de 30/01/2001',
      dataassinatura: '30/01/2001',
      apelido: 'AMS-1-2001-01-30',
    },
  ],
  [
    'urn:lex:br:senado.federal;presidente,camara.deputados;presidente:ato.conjunto:2019-09-26;1',
    '36663973',
    {
      tipo: 'ACL',
      descricao:
        'Ato Conjunto do Presidente do Senado Federal e do Presidente da Câmara dos Deputados',
      numero: '1',
      norma: 'ACL-1-2019-09-26',
      normaNome:
        'Ato Conjunto do Presidente do Senado Federal e do Presidente da Câmara dos Deputados nº 1 de 26/09/2019',
      dataassinatura: '26/09/2019',
      apelido: 'ACL-1-2019-09-26',
    },
  ],
  [
    'urn:lex:br:federal:lei:2018-08-14;13709',
    '27457334',
    {
      ...identity,
      apelido:
        'LEI-13709-2018-08-14 , Lei Geral de Proteção de Dados (2018) (LGPD) , Lei Geral de Proteção de Dados Pessoais (2018) (LGPDP)',
    },
  ],
] as const;
const heldRoutes = Object.fromEntries(
  heldUrns.map(([urn, id, identificacao]) => [
    senadoUrn(urn),
    () => detail(id, { ...identificacao, urlDocumento: `https://normas.leg.br/?urn=${urn}` }),
  ]),
);
/** Senado's urn.json answer for a URN it does not hold, as captured. */
const senadoMiss = () =>
  Response.json({
    DetalheDocumento: {
      noNamespaceSchemaLocation:
        'https://legis.senado.leg.br/dadosabertos/dados/DetalheDocumentov3.xsd',
      Metadados: {
        Versao: '09/12/2026 08:42:17',
        VersaoServico: '3',
        DataVersaoServico: '2017-02-01',
        DescricaoDataSet: 'Obtém detalhes de uma Norma Jurídica por meio da sua URN.',
      },
    },
  });
const bill = 'urn:lex:br:senado.federal:projeto.lei;plc:2018;53';
const fabricated = 'urn:lex:br:federal:lei:2018-08-14;99999';
const state = 'urn:lex:br;sao.paulo:estadual:lei:2011-12-26;14662';
const fichaRow = (label: string, value: string) =>
  `<div class="list-group-item"><div class="row"><div class="col-xs-12 col-sm-12 col-md-1 col-lg-1 text-right"><strong>${label}</strong></div><div class="col-xs-12 col-sm-12 col-md-11 col-lg-11 text-left">${value}</div></div></div>`;
/** Trimmed LexML fichas and miss page, as captured. */
const billFicha = `<html><head><title>[ Projeto de Lei (CD) nº 4060/2012 &gt; Projeto de Lei da Câmara nº 53/2018 &gt; Veto nº 33/2018 : Lei nº 13.709 de 14/08/2018 ] - [ PL 4060/2012 &gt; PLC 53/2018 &gt; VET 33/2018 : LEI-13709-2018-08-14 ] - 4060/12 :: Proposições Legislativas::Projeto de Lei 4060/2012 (Federal::Legislativo::Câmara dos Deputados - Brasil) :: </title></head><body><div class="list-group">${fichaRow('Autoridade', 'Câmara dos Deputados')}${fichaRow('Nome Uniforme', 'urn:lex:br:camara.deputados:projeto.lei;pl:2012-06-13;4060')}${fichaRow('Nome Uniforme', bill)}</div></body></html>`;
const stateFicha = `<html><head><title>Lei nº 14.662, de 26/12/2011 - 14662/11 :: Legislação::Lei 14662/2011 (Estadual - São Paulo) :: </title></head><body><div class="list-group">${fichaRow('Localidade', 'São Paulo')}${fichaRow('Autoridade', 'Estadual')}${fichaRow('Nome Uniforme', state)}${fichaRow('Mais detalhes', '<a target="_blank" class="noprint" href="http://www.al.sp.gov.br/norma/?id=164925">Assembléia Legislativa do Estado de São Paulo (SP)</a>')}</div></body></html>`;
const missPage = `<html><head><meta http-equiv="Content-Type" content="text/html; charset=UTF-8"
<title>Resolver de URN :: urn não encontrada</title>
</head>
<body>
<h3>
O documento solicitado não pôde de ser encontrado, embora a urn informada possa ser válida.
</h3>
<h3>
${fabricated}
</h3>
</body>
`;

it('resolves federal URNs Senado holds under any authority and in any letter case', async () => {
  const fetchMock = network(heldRoutes);
  const { results } = await lookup([
    ...heldUrns.map(([urn]) => urn),
    'URN:LEX:BR:FEDERAL:LEI:2018-08-14;13709',
    'urn:lex:br:federal:LEI:2018-08-14;13709',
    'Urn:Lex:Br:Camara.Deputados:Resolucao:1991-09-25;9',
  ]);
  expect(results.map(({ status, norm }) => [status, norm?.id])).toEqual([
    ['found', '559394'],
    ['found', '27457364'],
    ['found', '593763'],
    ['found', '43296718'],
    ['found', '36663973'],
    ['found', '27457334'],
    ['found', '27457334'],
    ['found', '27457334'],
    ['found', '559394'],
  ]);
  expect(results.slice(-3).map(({ parsed }) => parsed)).toEqual([
    { kind: 'urn', urn: 'urn:lex:br:federal:lei:2018-08-14;13709', outside: false },
    { kind: 'urn', urn: 'urn:lex:br:federal:lei:2018-08-14;13709', outside: false },
    { kind: 'urn', urn: 'urn:lex:br:camara.deputados:resolucao:1991-09-25;9', outside: false },
  ]);
  expect(fetchMock.mock.calls.map(([url]) => url.href)).toEqual(
    heldUrns.map(([urn]) => senadoUrn(urn)),
  );
});

it('routes mixed-case federal URNs through the norm, text and change tools', async () => {
  const fetchMock = network(heldRoutes);
  const tools = {
    ...(await import('@/mcp-server/tools/definitions/get-norm.tool.js')),
    ...(await import('@/mcp-server/tools/definitions/get-text.tool.js')),
    ...(await import('@/mcp-server/tools/definitions/get-changes.tool.js')),
  };
  const norm = await runToolContract(tools.getNorm, {
    norm: 'Urn:Lex:Br:Camara.Deputados:Resolucao:1991-09-25;9',
  });
  expect(norm.structuredContent).toMatchObject({
    found: true,
    norm: { id: '559394' },
    urn: 'urn:lex:br:camara.deputados:resolucao:1991-09-25;9',
  });
  const changes = await runToolContract(tools.getChanges, {
    norm: 'URN:LEX:BR:PRESIDENTE.REPUBLICA:MENSAGEM.VETO.PARCIAL:2018-08-14;451',
  });
  expect(changes.structuredContent).toMatchObject({ found: true, norm_id: '27457364' });
  const text = await runToolContract(tools.getText, {
    norm: 'urn:lex:br:senado.federal;presidente,camara.deputados;presidente:ato.conjunto:2019-09-26;1',
  });
  expect(text.structuredContent).toMatchObject({ found: true, norm_id: '36663973' });
  expect(fetchMock.mock.calls.map(([url]) => url.href).slice(0, 3)).toEqual([
    senadoUrn('urn:lex:br:camara.deputados:resolucao:1991-09-25;9'),
    senadoUrn('urn:lex:br:presidente.republica:mensagem.veto.parcial:2018-08-14;451'),
    senadoUrn(
      'urn:lex:br:senado.federal;presidente,camara.deputados;presidente:ato.conjunto:2019-09-26;1',
    ),
  ]);
});

it('returns the paged LexML record of a federal URN Senado does not hold from brlaw_get_norm', async () => {
  const fetchMock = network({
    [senadoUrn(bill)]: senadoMiss,
    [lexmlUrn(bill)]: () => new Response(billFicha),
  });
  const { getNorm } = await import('@/mcp-server/tools/definitions/get-norm.tool.js');
  const result = await runToolContract(getNorm, {
    norm: bill.toUpperCase(),
    lexml_doctrine_limit: 1,
  });
  expect(result.isError).not.toBe(true);
  expect(result.structuredContent).toMatchObject({
    found: false,
    reason: 'outside_base',
    metadata_only: true,
    truncated: false,
    parsed: { kind: 'urn', urn: bill, outside: false },
    lexml: { status: 'available', urn: bill, doctrine: { rows: [], total: 0, offset: 0 } },
  });
  expect(fetchMock.mock.calls.map(([url]) => url.href)).toEqual([senadoUrn(bill), lexmlUrn(bill)]);
});

it.each([
  [journalPage, 'available'],
  [journalPage.replace('Considerações', 'Other'), 'unavailable'],
  [journalPage.replace('artigosRevistaAnoConteudo', 'unrelated'), 'unavailable'],
] as const)(
  'reports a bibliographic article through both metadata tools (case %#)',
  async (parent, status) => {
    const fetchMock = network({
      [senadoUrn(article)]: senadoMiss,
      [lexmlUrn(article)]: () => new Response(articlePage),
      [lexmlUrn(journal)]: () => new Response(parent),
    });
    const expected = {
      reason: 'outside_base',
      metadata_only: true,
      lexml: {
        status,
        urn: article,
        ...(status === 'unavailable' && { reason: 'upstream_response_invalid' }),
      },
    };
    const { results } = await lookup([article.toUpperCase()]);
    expect(results).toMatchObject([{ ...expected, status: 'outside_base' }]);
    const { getNorm } = await import('@/mcp-server/tools/definitions/get-norm.tool.js');
    const norm = await runToolContract(getNorm, { norm: article, lexml_doctrine_offset: 2 });
    expect(norm.structuredContent).toMatchObject(expected);
    if (status === 'available')
      expect(norm.structuredContent).toMatchObject({
        truncated: false,
        lexml: { doctrine: { total: 0, offset: 2, rows: [] } },
      });
    const [block] = norm.content;
    if (block?.type !== 'text') throw new Error('Expected JSON text content');
    expect(JSON.parse(block.text)).toEqual(JSON.parse(JSON.stringify(norm.structuredContent)));
    // The second tool reuses the cached Senado miss.
    const order = [lexmlUrn(article), lexmlUrn(journal)];
    expect(fetchMock.mock.calls.map(([url]) => url.href)).toEqual([
      senadoUrn(article),
      ...order,
      ...order,
    ]);
  },
);

it('answers a state URN in any letter case from LexML alone', async () => {
  const fetchMock = network({ [lexmlUrn(state)]: () => new Response(stateFicha) });
  const { results } = await lookup([state, state.toUpperCase()]);
  expect(results).toMatchObject([
    {
      status: 'outside_base',
      metadata_only: true,
      parsed: { kind: 'urn', urn: state, outside: true },
      lexml: {
        status: 'available',
        urn: state,
        fields: expect.arrayContaining([{ label: 'Localidade', value: 'São Paulo', links: [] }]),
      },
    },
    { status: 'outside_base', parsed: { urn: state }, lexml: { status: 'available' } },
  ]);
  expect(fetchMock.mock.calls.map(([url]) => url.href)).toEqual([lexmlUrn(state)]);
});

it('refuses expression, manifestation, partition and reserved separators before any request', async () => {
  const fetchMock = network({});
  const refused = [
    'urn:lex:br:federal:lei:2018-08-14;13709@2020-01-01',
    'urn:lex:br:federal:lei:2018-08-14;13709$pdf',
    'urn:lex:br:federal:lei:2018-08-14;13709~art5',
    'urn:lex:br:federal:lei:2018-08-14;13709!',
    'URN:LEX:BR:FEDERAL:LEI:2018-08-14;13709@2020-01-01',
  ];
  const { results } = await lookup(refused);
  expect(results.map(({ status, reason }) => [status, reason])).toEqual(
    refused.map(() => ['not_found', 'invalid_urn']),
  );
  expect(fetchMock).not.toHaveBeenCalled();
});

const urnMiss = {
  status: 'not_found',
  reason: 'not_found',
  guidance:
    'Neither Senado nor LexML holds this URN. Check its authority, type, date and number, or search with brlaw_search_norms.',
} as const;

it.each([
  [
    'a ficha',
    bill,
    () => new Response(billFicha),
    { status: 'outside_base', reason: 'outside_base', lexml: { status: 'available', urn: bill } },
  ],
  [
    'the not-found page',
    fabricated,
    () => new Response(missPage),
    { ...urnMiss, lexml: { status: 'not_found', urn: fabricated } },
  ],
  [
    'HTTP 404',
    fabricated,
    () => new Response(null, { status: 404 }),
    { ...urnMiss, lexml: { status: 'not_found' } },
  ],
  [
    'HTTP 403',
    fabricated,
    () => new Response(null, { status: 403 }),
    {
      status: 'outside_base',
      reason: 'outside_base',
      lexml: { status: 'unavailable', reason: 'upstream_http_error' },
    },
  ],
  [
    'HTTP 500',
    fabricated,
    () => new Response(null, { status: 500 }),
    {
      status: 'outside_base',
      reason: 'outside_base',
      lexml: { status: 'unavailable', reason: 'upstream_unavailable' },
    },
  ],
  [
    'HTTP 504',
    fabricated,
    () => new Response(null, { status: 504 }),
    {
      status: 'outside_base',
      reason: 'outside_base',
      lexml: { status: 'unavailable', reason: 'upstream_timeout' },
    },
  ],
] as const)('reports LexML %s after a Senado miss', async (_case, urn, lexml, expected) => {
  const fetchMock = network({ [senadoUrn(urn)]: senadoMiss, [lexmlUrn(urn)]: lexml });
  const [result] = (await lookup([urn])).results;
  expect(result).toMatchObject({ input: urn, found: false, ...expected });
  expect(result?.metadata_only).toBe(expected.status === 'outside_base' ? true : undefined);
  expect(fetchMock.mock.calls.map(([url]) => url.href)).toEqual([senadoUrn(urn), lexmlUrn(urn)]);
});

/**
 * Replace transport timers with signals that expire only on demand; `expire` fires the first of a
 * length. `onCreate` sees each timer's length as it starts.
 */
function manualTimers(onCreate?: (ms: number) => void) {
  const timers: { ms: number; controller: AbortController }[] = [];
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    const controller = new AbortController();
    timers.push({ ms, controller });
    onCreate?.(ms);
    return controller.signal;
  });
  return (ms: number) =>
    timers
      .find((timer) => timer.ms === ms)
      ?.controller.abort(new DOMException('The operation timed out.', 'TimeoutError'));
}

/** A body that stays open until the request signal aborts, as fetch does for a stalled stream. */
function stalled(started: PromiseWithResolvers<void>) {
  return (init?: RequestInit) => {
    started.resolve();
    return new Response(
      new ReadableStream({
        start(controller) {
          init?.signal?.addEventListener('abort', () => controller.error(init.signal?.reason), {
            once: true,
          });
        },
      }),
    );
  };
}

it('ends a stalled LexML fallback at the 20 s lookup deadline', async () => {
  // The lookup deadline is the first 20 s timer: it starts before Senado's own 20 s request budget.
  const expire = manualTimers();
  const started = Promise.withResolvers<void>();
  network({ [senadoUrn(bill)]: senadoMiss, [lexmlUrn(bill)]: stalled(started) });
  const pending = lookup([bill]);
  await started.promise;
  expire(20_000);
  expect((await pending).results[0]).toMatchObject({
    status: 'outside_base',
    metadata_only: true,
    lexml: { status: 'unavailable', reason: 'upstream_timeout', urn: bill },
  });
});

it('charges Senado’s response time to the same lookup deadline', async () => {
  const expire = manualTimers();
  const fetchMock = network({
    [senadoUrn(bill)]: () => {
      expire(20_000);
      return senadoMiss();
    },
    [lexmlUrn(bill)]: () => new Response(billFicha),
  });
  expect((await lookup([bill])).results[0]).toMatchObject({
    status: 'outside_base',
    lexml: { status: 'unavailable', reason: 'upstream_timeout' },
  });
  expect(fetchMock.mock.calls.map(([url]) => url.href)).toEqual([senadoUrn(bill)]);
});

it('propagates caller cancellation from the LexML fallback', async () => {
  manualTimers();
  const controller = new AbortController();
  const fetchMock = network({
    [senadoUrn(fabricated)]: senadoMiss,
    [lexmlUrn(fabricated)]: () => {
      controller.abort();
      return Promise.reject(controller.signal.reason);
    },
  });
  const result = await runToolContract(
    lookupCitation,
    { citations: [fabricated, state] },
    { context: { signal: controller.signal } },
  );
  expect(result.isError).toBe(true);
  expect(result.structuredContent).toMatchObject({
    error: { code: JsonRpcErrorCode.RequestCancelled },
  });
  expect(fetchMock.mock.calls.map(([url]) => url.href)).toEqual([
    senadoUrn(fabricated),
    lexmlUrn(fabricated),
  ]);
});

/** brlaw_lookup_citation's deadline for the whole call. */
const callDeadlineMs = 45_000;
const stateLaw = (number: number) => `urn:lex:br;sao.paulo:estadual:lei:2011-12-26;${number}`;

/**
 * Freeze the transport clock so LexML's 5 s spacing makes the second LexML request wait, and run
 * `onWait` while that wait is pending. LexML's 6.5 s request budget starts in the same synchronous
 * run that enters the wait, so a microtask queued then runs once the wait is pending.
 */
function onSecondLexmlWait(onWait: (expire: (ms: number) => void) => void) {
  vi.mocked(performance.now).mockReturnValue(1_000_000);
  let budgets = 0;
  const expire = manualTimers((ms) => {
    if (ms === 6_500 && ++budgets === 2) queueMicrotask(() => onWait(expire));
  });
  return expire;
}

it('finishes four article pairs and defers the fifth parent wait and remaining inputs at 45 s', async () => {
  const inputs = Array.from({ length: 26 }, (_, i) =>
    article.replace('2001137432', String(2001137432 + i)),
  );
  let clockMs = 0;
  vi.mocked(performance.now).mockImplementation(() => clockMs);
  const starts: number[] = [];
  const expire = manualTimers((ms) => {
    if (ms !== 6_500) return;
    // Advance to each LexML slot until the next wait would reach the call deadline.
    const slot = starts.length * 5_000;
    if (slot === callDeadlineMs) queueMicrotask(() => expire(callDeadlineMs));
    else clockMs = slot;
  });
  const routes: Record<string, () => Response> = {
    [lexmlUrn(journal)]: () => {
      starts.push(clockMs);
      const child = inputs[starts.length / 2 - 1];
      if (!child) throw new Error('Unexpected parent request');
      return new Response(journalPage.replace(article, child));
    },
  };
  for (const urn of inputs) {
    routes[senadoUrn(urn)] = senadoMiss;
    routes[lexmlUrn(urn)] = () => {
      starts.push(clockMs);
      return new Response(articlePage);
    };
  }
  network(routes);
  const { results, unprocessed } = await lookup(inputs);
  expect(starts).toEqual([0, 5000, 10000, 15000, 20000, 25000, 30000, 35000, 40000]);
  expect(results.map(({ input, lexml }) => [input, lexml?.status])).toEqual(
    inputs.slice(0, 4).map((urn) => [urn, 'available']),
  );
  expect(unprocessed).toEqual(inputs.slice(4));
});

it('defers the input waiting on LexML spacing when the call deadline expires, in input order', async () => {
  onSecondLexmlWait((expire) => expire(callDeadlineMs));
  const fetchMock = network({ [lexmlUrn(state)]: () => new Response(stateFicha) });
  const inputs = [
    state,
    stateLaw(14663),
    ...Array.from({ length: 23 }, (_, index) => `Lei ${index + 1}/2018`),
    'after the first 25',
  ];
  const { results, unprocessed } = await lookup(inputs);
  expect(results.map(({ input, status }) => [input, status])).toEqual([[state, 'outside_base']]);
  expect(unprocessed).toEqual(inputs.slice(1));
  expect(fetchMock.mock.calls.map(([url]) => url.href)).toEqual([lexmlUrn(state)]);
});

it('keeps the rows after a Senado timeout until the call deadline defers the rest', async () => {
  onSecondLexmlWait((expire) => expire(callDeadlineMs));
  const timedOut = `${api}LEI/101/2018.json`;
  const fetchMock = network({
    [timedOut]: () => new Response(null, { status: 504, headers: { 'retry-after': '20' } }),
    [lexmlUrn(state)]: () => new Response(stateFicha),
  });
  const inputs = ['Lei 101/2018', 'Lei 102/2018', state, stateLaw(14663), 'Lei 13709/2018'];
  const { results, unprocessed } = await lookup(inputs);
  expect(results.map(({ status, reason }) => [status, reason])).toEqual([
    ['unavailable', 'upstream_timeout'],
    ['unavailable', 'upstream_timeout'],
    ['outside_base', 'outside_base'],
  ]);
  expect(unprocessed).toEqual(inputs.slice(3));
  expect(fetchMock.mock.calls.map(([url]) => url.href)).toEqual([timedOut, lexmlUrn(state)]);
});

it('defers an input whose Senado request is in flight when the call deadline expires', async () => {
  const expire = manualTimers();
  const started = Promise.withResolvers<void>();
  const good = `${api}LEI/13709/2018.json`;
  const slow = `${api}LEI/101/2018.json`;
  const fetchMock = network({ [good]: () => detail(lgpd.id, identity), [slow]: stalled(started) });
  const inputs = ['Lei 13709/2018', 'Lei 101/2018', 'Lei 102/2018'];
  const pending = lookup(inputs);
  await started.promise;
  expire(callDeadlineMs);
  const { results, unprocessed } = await pending;
  expect(results.map(({ status, norm }) => [status, norm?.id])).toEqual([['found', lgpd.id]]);
  expect(unprocessed).toEqual(inputs.slice(1));
  expect(fetchMock.mock.calls.map(([url]) => url.href)).toEqual([good, slow]);
});

it('defers a LexML fallback in flight when the call deadline expires instead of reporting a timeout', async () => {
  const expire = manualTimers();
  const started = Promise.withResolvers<void>();
  const fetchMock = network({ [senadoUrn(bill)]: senadoMiss, [lexmlUrn(bill)]: stalled(started) });
  const pending = lookup([bill, state]);
  await started.promise;
  expire(callDeadlineMs);
  expect(await pending).toEqual({ results: [], unprocessed: [bill, state] });
  expect(fetchMock.mock.calls.map(([url]) => url.href)).toEqual([senadoUrn(bill), lexmlUrn(bill)]);
});

it.each([
  ['alone', false],
  ['after the call deadline', true],
])(
  'propagates caller cancellation during a LexML spacing wait %s',
  async (_case, deadlineFirst) => {
    const controller = new AbortController();
    onSecondLexmlWait((expire) => {
      if (deadlineFirst) expire(callDeadlineMs);
      controller.abort();
    });
    const fetchMock = network({ [lexmlUrn(state)]: () => new Response(stateFicha) });
    const result = await runToolContract(
      lookupCitation,
      { citations: [state, stateLaw(14663)] },
      { context: { signal: controller.signal } },
    );
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.RequestCancelled },
    });
    expect(fetchMock.mock.calls.map(([url]) => url.href)).toEqual([lexmlUrn(state)]);
  },
);

const urnShapes: Record<string, (length: number) => string> = {
  'long digit run': (n) => `urn:lex:br:federal:lei:2018-08-14;${'1'.repeat(n)}`,
  'invalid final separator': (n) => `urn:lex:br:federal:${'a.'.repeat(n / 2)}@`,
  'separator run': (n) => `urn:lex:br:federal:${'a;b,'.repeat(n / 4)}c`,
  'upper-case': (n) => `URN:LEX:BR:FEDERAL:${'AB.'.repeat(n / 3)}`,
  'one long line': (n) => `urn:lex:br:${'§1 x'.repeat(n / 4)}\ny`,
  'line breaks throughout': (n) => `urn:lex:br:x${'  \r\n'.repeat(n / 4)}y`,
};

it.each(Object.entries(urnShapes))(
  'parses a %s URN in time linear in its length',
  { timeout: 0 },
  async (_shape, make) => {
    const { parseRequest } = await import('@/domain/citations/resolve.js');
    const time = (length: number) => {
      const selector = make(length);
      return cpuPerCallMicros(() => parseRequest(selector, false));
    };
    // Doubling with a bound at each size stops a quadratic by 40k instead of waiting on 320k.
    expectLinearGrowth(time, 5_000);
  },
);
