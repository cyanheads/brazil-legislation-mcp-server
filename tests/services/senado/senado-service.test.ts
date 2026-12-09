/** @fileoverview Offline tests of Senado transport, normalization, and cache freshness. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { detail, listYear, observeYear, reference } from '@/services/senado/senado-service.js';

const signal = new AbortController().signal;
const identity = {
  tipo: 'LEI-n',
  descricao: 'Lei Numerada',
  numero: '13709',
  norma: 'LEI-13709-2018-08-14',
  normaNome: 'Lei nº 13.709 de 14/08/2018',
  dataassinatura: '14/08/2018',
  apelido: 'LEI-13709-2018-08-14 , Lei Geral de Proteção de Dados (2018) (LGPD)',
};
const row = { ...identity, id: '27457334', anoassinatura: '2018' };
const invalid = { data: { reason: 'upstream_response_invalid' } };
const fetchUpstream = vi.fn<typeof fetch>();
let clockMs = performance.now();

beforeEach(() => {
  vi.spyOn(performance, 'now').mockImplementation(() => (clockMs += 250));
  fetchUpstream.mockReset();
  vi.stubGlobal('fetch', fetchUpstream);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each([{}, { documentos: '' }, { documentos: null }, { documentos: { documento: '' } }])(
  'accepts a valid empty year envelope %j',
  async (envelope) => {
    fetchUpstream.mockResolvedValueOnce(Response.json({ ListaDocumento: envelope }));
    await expect(listYear(1830, signal, { refresh: true })).resolves.toEqual([]);
    expect(String(fetchUpstream.mock.calls[0]?.[0])).toBe(
      'https://legis.senado.leg.br/dadosabertos/legislacao/lista.json?ano=1830',
    );
  },
);

it('normalizes singleton and repeated list rows while preserving sparse fields', async () => {
  for (const documento of [row, [row, row]]) {
    fetchUpstream.mockResolvedValueOnce(
      Response.json({ ListaDocumento: { documentos: { documento } } }),
    );
    await expect(listYear(2018, signal, { refresh: true })).resolves.toEqual([
      {
        id: '27457334',
        type: 'LEI-n',
        number: '13709',
        type_name: 'Lei Numerada',
        name: 'Lei nº 13.709 de 14/08/2018',
        date_signed: '2018-08-14',
        stf_ruling: false,
        nicknames: ['Lei Geral de Proteção de Dados (2018) (LGPD)', 'LGPD'],
      },
    ]);
  }
});

it('rejects invalid envelopes, year mismatches, conflicting duplicates, and gateway HTML', async () => {
  const mismatchedYear = { ...row, anoassinatura: '2019' };
  const conflicting = { ...row, ementa: 'Another description' };
  for (const response of [
    Response.json({ DetalheDocumento: {} }),
    Response.json({ ListaDocumento: { documentos: 'invalid' } }),
    Response.json({ ListaDocumento: { documentos: { documento: mismatchedYear } } }),
    Response.json({ ListaDocumento: { documentos: { documento: [row, conflicting] } } }),
    new Response('<html><title>Gateway</title></html>', { status: 404 }),
  ]) {
    fetchUpstream.mockResolvedValueOnce(response);
    await expect(listYear(2018, signal, { refresh: true })).rejects.toMatchObject(invalid);
  }
  fetchUpstream.mockResolvedValueOnce(
    Response.json({ ListaDocumento: { documentos: { documento: row } } }),
  );
  await expect(listYear(2019, signal, { refresh: true })).rejects.toMatchObject(invalid);
});

it('resolves a grouped number on the family route and decodes singleton publication and relation items', async () => {
  const urn = 'urn:lex:br:federal:lei:2018-08-14;13709';
  const documento = {
    id: '27457334',
    identificacao: {
      ...identity,
      urlDocumento: `https://normas.leg.br/?urn=${encodeURIComponent(urn)}`,
    },
    publicacoes: {
      publicacao: {
        id: '27459579',
        idBinario: '27459580',
        tipo: 'PUB',
        temTexto: 'S',
        dispositivo: 'Publicação Original',
        data: '15/08/2018',
        dataAtualizacao: '2020-01-01T00:00:00Z',
        urlPubOficial: 'https://pesquisa.in.gov.br/imprensa/',
        mime: 'application/rtf',
      },
    },
    vides: {
      vide: {
        codnormaposterior: '28564662',
        nomeNormaPosterior: 'Medida Provisória nº 869',
        datAssinatura: '27/12/2018',
        datapub: '28/12/2018',
        comentario: 'Alteração',
        itens: { item: { dispositivo: 'Art. 26, § 1, Inciso 2', comentario: 'Acréscimo' } },
      },
    },
  };
  fetchUpstream.mockResolvedValueOnce(
    Response.json({ DetalheDocumento: { documentos: { documento } } }),
  );
  await expect(
    detail({ kind: 'number', type: 'LEI', number: '13.709', year: 2018 }, signal),
  ).resolves.toMatchObject([
    {
      id: '27457334',
      urn,
      type: 'LEI-n',
      classes: [],
      indexacao: [],
      publications: [
        {
          publication_id: '27459579',
          binary_id: '27459580',
          has_text: true,
          date: '2018-08-15',
          record_updated_at: '2020-01-01T00:00:00Z',
          official_url: 'https://pesquisa.in.gov.br/imprensa/',
          mime: 'application/rtf',
          html_url: 'https://legis.senado.leg.br/norma/27457334/publicacao/27459580',
        },
      ],
      relations: [
        {
          act_id: '28564662',
          date_signed: '2018-12-27',
          date_published: '2018-12-28',
          direction: 'changed_by',
          items: [{ dispositivo: 'Art. 26, § 1, Inciso 2', action: 'Acréscimo' }],
        },
      ],
    },
  ]);
  expect(String(fetchUpstream.mock.calls[0]?.[0])).toContain('/legislacao/LEI/13709/2018.json');
  fetchUpstream.mockResolvedValueOnce(
    Response.json({ DetalheDocumento: { documentos: { documento } } }),
  );
  await expect(
    detail({ kind: 'urn', urn: 'urn:lex:br:federal:lei:2018-08-14;13710' }, signal),
  ).rejects.toMatchObject(invalid);
});

it('reads a joint-authority URN exactly and refuses URNs outside the parser grammar without a request', async () => {
  const urn =
    'urn:lex:br:senado.federal;presidente,camara.deputados;presidente:ato.conjunto:2019-09-26;1';
  fetchUpstream.mockResolvedValueOnce(
    Response.json({
      DetalheDocumento: {
        documentos: {
          documento: [
            {
              id: '36663973',
              identificacao: {
                tipo: 'ACL',
                descricao:
                  'Ato Conjunto do Presidente do Senado Federal e do Presidente da Câmara dos Deputados',
                numero: '1',
                norma: 'ACL-1-2019-09-26',
                normaNome:
                  'Ato Conjunto do Presidente do Senado Federal e do Presidente da Câmara dos Deputados nº 1 de 26/09/2019',
                dataassinatura: '26/09/2019',
                apelido: 'ACL-1-2019-09-26',
                urlDocumento: `https://normas.leg.br/?urn=${urn}`,
              },
            },
          ],
        },
      },
    }),
  );
  await expect(detail({ kind: 'urn', urn }, signal)).resolves.toMatchObject([
    { id: '36663973', type: 'ACL', urn },
  ]);
  expect(String(fetchUpstream.mock.calls[0]?.[0])).toBe(
    'https://legis.senado.leg.br/dadosabertos/legislacao/urn.json?urn=urn%3Alex%3Abr%3Asenado.federal%3Bpresidente%2Ccamara.deputados%3Bpresidente%3Aato.conjunto%3A2019-09-26%3B1',
  );
  for (const refused of [
    'URN:LEX:BR:FEDERAL:LEI:2018-08-14;13709',
    'urn:lex:br;sao.paulo:estadual:lei:2011-12-26;14662',
    'urn:lex:br:federal:lei:2018-08-14;13709@2020-01-01',
    'urn:lex:br:federal:lei:2018-08-14;13709$pdf',
    'urn:lex:br:federal:lei:2018-08-14;13709~art5',
    'urn:lex:br:federal:lei:2018-08-14;13709!',
    'urn:lex:br:federal+senado.federal:lei:2018-08-14;13709',
  ]) {
    await expect(detail({ kind: 'urn', urn: refused }, signal), refused).rejects.toMatchObject({
      data: { reason: 'invalid_selector' },
    });
  }
  expect(fetchUpstream).toHaveBeenCalledTimes(1);
});

it('uses upstream freshness, revalidates with ETag, and supports unconditional confirmation', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  fetchUpstream
    .mockResolvedValueOnce(
      Response.json(
        { ListaDocumento: {} },
        {
          headers: { 'Cache-Control': 'max-age=60', Age: '30', ETag: '"year-1831"' },
        },
      ),
    )
    .mockResolvedValueOnce(new Response(null, { status: 304 }))
    .mockResolvedValueOnce(Response.json({ ListaDocumento: { documentos: '' } }));

  const first = await observeYear(1831, signal);
  expect(first).toEqual({ observed_at: '2026-01-01T00:00:00.000Z', rows: [] });
  vi.setSystemTime(new Date('2026-01-01T00:00:29Z'));
  await expect(observeYear(1831, signal)).resolves.toEqual(first);
  expect(fetchUpstream).toHaveBeenCalledTimes(1);
  vi.setSystemTime(new Date('2026-01-01T00:00:30Z'));
  await expect(observeYear(1831, signal)).resolves.toEqual({
    observed_at: '2026-01-01T00:00:30.000Z',
    rows: [],
  });
  expect(new Headers(fetchUpstream.mock.calls[1]?.[1]?.headers).get('If-None-Match')).toBe(
    '"year-1831"',
  );

  await expect(
    observeYear(1831, signal, { refresh: true, unconditional: true }),
  ).resolves.toMatchObject({ rows: [] });
  const headers = new Headers(fetchUpstream.mock.calls[2]?.[1]?.headers);
  expect(headers.get('If-None-Match')).toBeNull();
  expect(headers.get('Cache-Control')).toBe('no-cache');
});

it('propagates caller cancellation from an in-flight request without retrying', async () => {
  const caller = new AbortController();
  const cancelled = new DOMException('Test cancelled', 'AbortError');
  const started = Promise.withResolvers<void>();
  fetchUpstream.mockImplementationOnce(async (_url, init) => {
    const pending = Promise.withResolvers<Response>();
    init?.signal?.addEventListener('abort', () => pending.reject(init.signal?.reason), {
      once: true,
    });
    started.resolve();
    return pending.promise;
  });
  const pending = expect(listYear(1832, caller.signal)).rejects.toBe(cancelled);
  await started.promise;
  caller.abort(cancelled);
  await pending;
  expect(fetchUpstream).toHaveBeenCalledTimes(1);
});

it('replaces all four reference vocabularies together and preserves the prior complete snapshot after invalid refresh', async () => {
  let valid = true;
  const paths = new Map([
    [
      '/dadosabertos/dados/ListaTiposDocumento.json',
      ['TiposDocumento', 'TipoDocumento', '18', 'Ato do Presidente da Câmara dos Deputados'],
    ],
    [
      '/dadosabertos/dados/ListaTiposAtoPublicacao.json',
      ['TiposAtoPublicacao', 'TipoDocumento', '126', 'Compilação Multivigente de Anexo'],
    ],
    [
      '/dadosabertos/legislacao/tiposVide.json',
      ['TiposDeclaracao', 'TipoDeclaracao', '803', 'Declaração'],
    ],
    [
      '/dadosabertos/legislacao/tiposdeclaracao/detalhe.json',
      ['TiposDeclaracaoDetalhe', 'TipoDeclaracaoDetalhe', '398', 'Acréscimo'],
    ],
  ]);
  fetchUpstream.mockImplementation(async (input) => {
    const path = new URL(String(input)).pathname;
    const [group, element, code, label] = paths.get(path) ?? [];
    if (!group || !element) throw new Error(`Unexpected reference path: ${path}`);
    const row = {
      Codigo: code,
      Descricao: valid ? label : 'Changed label',
      IRI: 'http://www.lexml.gov.br/sigen#Declaracao',
      Instanciavel: '1',
      ...(code === '398' && { CodigoPai: '792' }),
    };
    return Response.json({
      [`Lista${group}`]: { [group]: !valid && code === '398' ? '' : { [element]: row } },
    });
  });

  await expect(reference(signal)).resolves.toMatchObject({ source: 'bundle' });
  await expect(reference(signal, { refresh: true })).resolves.toMatchObject({
    source: 'live',
    types: [{ code: '18', label: 'Ato do Presidente da Câmara dos Deputados' }],
    publications: [{ code: '126', label: 'Compilação Multivigente de Anexo' }],
    relations: [{ code: '803', label: 'Declaração' }],
    actions: [{ code: '398', label: 'Acréscimo', parent_code: '792' }],
  });
  expect(fetchUpstream).toHaveBeenCalledTimes(4);
  valid = false;
  await expect(reference(signal, { refresh: true })).rejects.toMatchObject(invalid);
  await expect(reference(signal)).resolves.toMatchObject({
    source: 'live',
    types: [{ label: 'Ato do Presidente da Câmara dos Deputados' }],
    actions: [{ label: 'Acréscimo' }],
  });
});
