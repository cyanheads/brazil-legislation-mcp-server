/** @fileoverview Citation resolution through the MCP contract and Senado HTTP boundary. */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { NormSummary } from '@/services/senado/types.js';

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
