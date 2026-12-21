/** @fileoverview LexML ficha reads over captured resolver pages, deadlines and cancellation. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ficha } from '@/services/lexml/ficha.js';
import {
  article,
  articlePage,
  book,
  bookPage,
  chapter,
  chapterPage,
  edition,
  journal,
  journalPage,
  row,
} from './bibliography.js';

const lexml = 'https://www.lexml.gov.br/urn/';
const fetchUpstream = vi.fn<typeof fetch>();
let clockMs = performance.now();

beforeEach(() => {
  // Each read advances the clock past LexML's 5 s request spacing, so no test waits on it.
  vi.spyOn(performance, 'now').mockImplementation(() => (clockMs += 5_000));
  fetchUpstream.mockReset();
  vi.stubGlobal('fetch', fetchUpstream);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** LexML's resolver answers both misses with HTTP 200; the malformed `<meta>` hides the title from HTML parsers. */
function missPage(message: string, urn: string) {
  return `<!DOCTYPE html PUBLIC "-//W3C//DTD HTML 4.01 Transitional//EN" "http://www.w3.org/TR/html4/loose.dtd">
<html><head><meta http-equiv="Content-Type" content="text/html; charset=UTF-8"
<title>Resolver de URN :: urn não encontrada</title>
<link rel="stylesheet" type="text/css" href="http://www.lexml.gov.br/urn/css/estilos.css" />
</head>
<body>
<br>
<br>
<center>
<table border="0" class="grid" cellpadding="5px" cellspacing="5px" width="50%">
<tr>
<td align="center" valign="middle" nowrap>
<img src="http://www.lexml.gov.br/busca/icons/default/logo3sf.gif" />
</td>
</tr>
<tr>
<td align="center" valign="middle" nowrap>
<h3>
${message}
</h3>
</td>
</tr>
<tr>
<td align="center" valign="middle" nowrap>
<h3>
${urn}
</h3>
</td>
</tr>
<tr>
<td align="right" valign="middle" nowrap>
<a href="/">Página Inicial</a>&nbsp;|&nbsp;<a href="javascript:history.back()">Página Anterior</a>
</td>
</tr>
</table>
</center>
</body>
`;
}

const camaraBill = 'urn:lex:br:camara.deputados:projeto.lei;pl:2012-06-13;4060';
const senadoBill = 'urn:lex:br:senado.federal:projeto.lei;plc:2018;53';

it.each([
  [article, articlePage, journal, journalPage],
  [
    article,
    articlePage,
    journal,
    journalPage.replace('2000, 1999', '1999 [2021, 2020, ..., 2000, 1999]'),
  ],
  [journal, journalPage.replace('2000, 1999', '2000, 1999 [2021, 2020, ..., 2001, 2000]')],
  [chapter, chapterPage, book, bookPage],
  [journal, journalPage],
  [book, bookPage],
  [
    article,
    articlePage.replace('2019</', '2019, 2018</') + edition('2018', journal),
    journal,
    journalPage,
  ],
  [
    article,
    edition('2018', journal.replace('1999', '1989')) +
      articlePage +
      edition('2019', journal.replace('1999', '1991')),
    journal,
    journalPage,
  ],
  [article, articlePage, journal, journalPage + row('Nome Uniforme', journal)],
  [
    chapter,
    chapterPage.replace(': mandado de segurança coletivo', ''),
    book,
    bookPage.replace(': mandado de segurança coletivo', ''),
  ],
] as const)(
  'verifies bibliographic identity for %s',
  async (...[urn, page, parent, parentPage]) => {
    fetchUpstream.mockResolvedValueOnce(new Response(page));
    if (parentPage) fetchUpstream.mockResolvedValueOnce(new Response(parentPage));
    await expect(ficha(urn, new AbortController().signal)).resolves.toMatchObject({
      status: 'available',
      urn,
      url: `${lexml}${urn}`,
    });
    expect(fetchUpstream.mock.calls.map(([url]) => String(url))).toEqual(
      parent ? [`${lexml}${urn}`, `${lexml}${parent}`] : [`${lexml}${urn}`],
    );
  },
);

it.each([
  [article, articlePage + row('Nome Uniforme', journal)],
  [article, articlePage.replace('Artigo', 'Livro')],
  [article, articlePage.replace('2019', '2018')],
  [article, articlePage.replace('/urn/', 'https://example.org/urn/')],
  [article, articlePage.replace(journal, book)],
  [article, articlePage.replace('<b>', '<i>')],
  [article, articlePage.replace('&nbsp;</div>', 'Referência</div>')],
  [article, articlePage.replace('Título', 'Autor')],
  [article.replace('artigo.revista', 'outro'), articlePage],
  [article.replace('bibliotecas', 'arquivo'), articlePage],
  [chapter, chapterPage.replace('comparativa:', 'errada:')],
  [article, articlePage.replace(journal, `${journal}?x`)],
  [journal, journalPage.replace('000558867', '000558868')],
  [journal, journalPage.replace('Revista', 'Livro')],
  [journal, journalPage.replace('2000, 1999', '2000')],
  [journal, journalPage.replace('2000, 1999', '1989 [2000, 1999, ..., 1990, 1989]')],
  [chapter, chapterPage, bookPage.replace('coletivo', 'individual')],
  [chapter, chapterPage, bookPage.replace('capitulosLivroConteudo', 'unrelated')],
  [article, articlePage, journalPage.replace('2001137432', '1001137432')],
  [article, articlePage, journalPage.replace('Considerações', 'Dados')],
  [article, articlePage, journalPage.replace(journal, book)],
  [article, articlePage, journalPage.replace('Revista', 'Livro')],
  [article, articlePage, journalPage.replace('2000, 1999', '2000')],
  [article, articlePage, journalPage + row('Nome Uniforme', book)],
  [article, articlePage, journalPage.replace('artigosRevistaAnoConteudo', 'other')],
  [
    article,
    articlePage,
    edition('1999', journal) + journalPage.replace(journal, journal.replace('558867', '558868')),
  ],
  [
    article,
    articlePage,
    journalPage.replace(`/urn/${article}`, `https://example.org/urn/${article}`),
  ],
  [article, articlePage, missPage('Ausente', journal)],
  [article, articlePage, null],
] as const)('leaves unverifiable %s unavailable (case %#)', async (...[urn, page, parentPage]) => {
  fetchUpstream.mockResolvedValueOnce(new Response(page));
  if (parentPage !== undefined)
    fetchUpstream.mockResolvedValueOnce(
      new Response(parentPage, { status: parentPage ? 200 : 404 }),
    );
  await expect(ficha(urn, new AbortController().signal)).resolves.toEqual({
    status: 'unavailable',
    urn,
    url: `${lexml}${urn}`,
    reason: 'upstream_response_invalid',
  });
  expect(fetchUpstream).toHaveBeenCalledTimes(parentPage === undefined ? 1 : 2);
});

it.each([
  '1999;',
  '1999;1/2',
  '1999;1#x',
  '1999;1%20',
  '19;1',
  '1999;1@2',
  '1999;1;2',
  '1999;-2',
  '1999;1\n',
])('never dispatches a malformed parent ending in %j', async (suffix) => {
  fetchUpstream.mockResolvedValueOnce(new Response(articlePage.replace('1999;000558867', suffix)));
  await expect(ficha(article, new AbortController().signal)).resolves.toMatchObject({
    status: 'unavailable',
    reason: 'upstream_response_invalid',
  });
  expect(fetchUpstream).toHaveBeenCalledTimes(1);
});

/** Trimmed from LexML's ficha for PL 4060/2012 (PLC 53/2018), which names the bill in both houses. */
const billFicha = `<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd"><html xmlns="http://www.w3.org/1999/xhtml" lang="pt-BR" xml:lang="pt-BR"><head xtf:noindex="yes"><meta content="text/html; charset=UTF-8" http-equiv="Content-Type" /><title>[ Projeto de Lei (CD) nº 4060/2012 &gt; Projeto de Lei da Câmara nº 53/2018 &gt; Veto nº 33/2018 : Lei nº 13.709 de 14/08/2018 ] - [ PL 4060/2012 &gt; PLC 53/2018 &gt; VET 33/2018 : LEI-13709-2018-08-14 ] - 4060/12 :: Proposições Legislativas::Projeto de Lei 4060/2012 (Federal::Legislativo::Câmara dos Deputados - Brasil) :: </title></head><body xtf:noindex="yes"><div id="container"><div class="panel panel-default"><div class="panel-body"><div class="list-group"><div class="list-group-item"><div class="row"><div class="col-xs-12 col-sm-12 col-md-1 col-lg-1 text-right"><strong>Localidade</strong></div><div class="col-xs-12 col-sm-12 col-md-11 col-lg-11 text-left">Brasil</div></div></div><div class="list-group-item"><div class="row"><div class="col-xs-12 col-sm-12 col-md-1 col-lg-1 text-right"><strong>Autoridade</strong></div><div class="col-xs-12 col-sm-12 col-md-11 col-lg-11 text-left">Câmara dos Deputados</div></div></div><div class="list-group-item"><div class="row"><div class="col-xs-12 col-sm-12 col-md-1 col-lg-1 text-right"><strong>Ementa</strong></div><div class="col-xs-12 col-sm-12 col-md-11 col-lg-11 text-left">Dispõe sobre a proteção de dados pessoais e altera a Lei nº 12.965, de 23 de abril de 2014.</div></div></div><div class="list-group-item"><div class="row"><div class="col-xs-12 col-sm-12 col-md-1 col-lg-1 text-right"><strong>Nome Uniforme</strong></div><div class="col-xs-12 col-sm-12 col-md-11 col-lg-11 text-left">${camaraBill}</div></div></div><div class="list-group-item"><div class="row"><div class="col-xs-12 col-sm-12 col-md-1 col-lg-1 text-right"><strong>Nome Uniforme</strong></div><div class="col-xs-12 col-sm-12 col-md-11 col-lg-11 text-left">${senadoBill}</div></div></div><div class="list-group-item"><div class="row"><div class="col-xs-12 col-sm-12 col-md-1 col-lg-1 text-right"><strong>Mais detalhes</strong></div><div class="col-xs-12 col-sm-12 col-md-11 col-lg-11 text-left"><a target="_blank" class="noprint" href="http://www.camara.gov.br/proposicoesWeb/fichadetramitacao?idProposicao=548066">Câmara dos Deputados</a></div></div></div></div></div></div></div></body></html>`;

it.each([
  [
    'an URN outside the LexML vocabulary',
    'urn:lex:br:presidente.republica:mensagem.veto.parcial:2018-08-14;451',
    'A urn informada é inválida segundo o atual vocabulário do LexML.',
  ],
  [
    'a valid URN without a document',
    'urn:lex:br:federal:lei:2018-08-14;99999',
    'O documento solicitado não pôde de ser encontrado, embora a urn informada possa ser válida.',
  ],
])('reports the HTTP 200 resolver page for %s as not found', async (_case, urn, message) => {
  fetchUpstream.mockResolvedValueOnce(
    new Response(missPage(message, urn), {
      headers: { 'content-type': 'text/html;charset=UTF-8' },
    }),
  );
  await expect(ficha(urn, new AbortController().signal)).resolves.toEqual({
    status: 'not_found',
    urn,
    url: `${lexml}${urn}`,
  });
});

it.each([camaraBill, senadoBill])(
  'accepts a ficha that lists %s among several uniform names',
  async (urn) => {
    fetchUpstream.mockResolvedValueOnce(new Response(billFicha));
    const result = await ficha(urn, new AbortController().signal);
    expect(result).toMatchObject({
      status: 'available',
      urn,
      url: `${lexml}${urn}`,
      camara_url: 'http://www.camara.gov.br/proposicoesWeb/fichadetramitacao?idProposicao=548066',
      doctrine: { columns: [], rows: [], offset: 0, total: 0 },
    });
    expect(result).toHaveProperty('fields', [
      { label: 'Localidade', value: 'Brasil', links: [] },
      { label: 'Autoridade', value: 'Câmara dos Deputados', links: [] },
      {
        label: 'Ementa',
        value:
          'Dispõe sobre a proteção de dados pessoais e altera a Lei nº 12.965, de 23 de abril de 2014.',
        links: [],
      },
      { label: 'Nome Uniforme', value: camaraBill, links: [] },
      { label: 'Nome Uniforme', value: senadoBill, links: [] },
      {
        label: 'Mais detalhes',
        value: 'Câmara dos Deputados',
        links: [
          {
            label: 'Câmara dos Deputados',
            url: 'http://www.camara.gov.br/proposicoesWeb/fichadetramitacao?idProposicao=548066',
          },
        ],
      },
    ]);
  },
);

it('treats a ficha that names other URNs as an invalid response', async () => {
  const urn = 'urn:lex:br:federal:lei:2018-08-14;13709';
  fetchUpstream.mockResolvedValueOnce(new Response(billFicha));
  await expect(ficha(urn, new AbortController().signal)).resolves.toEqual({
    status: 'unavailable',
    urn,
    url: `${lexml}${urn}`,
    reason: 'upstream_response_invalid',
  });
});

it('requests joint authorities with literal LexML separators', async () => {
  const urn =
    'urn:lex:br:senado.federal;presidente,camara.deputados;presidente:ato.conjunto:2019-09-26;1';
  fetchUpstream.mockResolvedValueOnce(new Response(null, { status: 404 }));
  await expect(ficha(urn, new AbortController().signal)).resolves.toMatchObject({
    status: 'not_found',
  });
  expect(String(fetchUpstream.mock.calls[0]?.[0])).toBe(`${lexml}${urn}`);
});

/** A body that stays open until the request signal aborts, as fetch does for a stalled stream. */
function stalledBody() {
  const started = Promise.withResolvers<void>();
  fetchUpstream.mockImplementationOnce(async (_url, init) => {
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
  });
  return started.promise;
}

/** Replace transport timers with signals that fire only when the test expires them. */
function manualTimers() {
  const timers = new Map<number, AbortController>();
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    const controller = new AbortController();
    timers.set(ms, controller);
    return controller.signal;
  });
  return (ms: number) =>
    timers.get(ms)?.abort(new DOMException('The operation timed out.', 'TimeoutError'));
}

it.each(['caller', 'deadline', 'budget'])('stops a stalled parent on %s abort', async (source) => {
  const expire = manualTimers();
  const caller = new AbortController();
  const deadline = new AbortController();
  fetchUpstream.mockResolvedValueOnce(new Response(articlePage));
  const started = stalledBody();
  const pending = ficha(article, caller.signal, 0, 10, deadline.signal);
  await started;
  if (source === 'caller') {
    caller.abort();
    await expect(pending).rejects.toBe(caller.signal.reason);
  } else {
    if (source === 'deadline') deadline.abort();
    else expire(6_500);
    await expect(pending).resolves.toEqual({
      status: 'unavailable',
      urn: article,
      url: `${lexml}${article}`,
      reason: 'upstream_timeout',
    });
  }
  expect(fetchUpstream).toHaveBeenCalledTimes(2);
});

it('settles a stalled body as a timeout when the shared lookup deadline expires', async () => {
  manualTimers();
  const urn = 'urn:lex:br;sao.paulo:estadual:lei:2011-12-26;14662';
  const deadline = new AbortController();
  const started = stalledBody();
  const pending = ficha(urn, new AbortController().signal, 0, 10, deadline.signal);
  await started;
  deadline.abort(new DOMException('The operation timed out.', 'TimeoutError'));
  await expect(pending).resolves.toEqual({
    status: 'unavailable',
    urn,
    url: `${lexml}${urn}`,
    reason: 'upstream_timeout',
  });
  expect(fetchUpstream).toHaveBeenCalledTimes(1);
});

it('settles a stalled body as a timeout when the LexML request budget expires', async () => {
  const expire = manualTimers();
  const urn = 'urn:lex:br;sao.paulo:estadual:lei:2011-12-26;14662';
  const started = stalledBody();
  const pending = ficha(urn, new AbortController().signal, 0, 10, new AbortController().signal);
  await started;
  expire(6_500);
  await expect(pending).resolves.toEqual({
    status: 'unavailable',
    urn,
    url: `${lexml}${urn}`,
    reason: 'upstream_timeout',
  });
});

/**
 * Freeze the clock past every earlier request and read once, so the next read waits out LexML's
 * 5 s spacing. `request()` enters that wait synchronously, so it is pending when `ficha` returns.
 * The frozen value stays 5 s behind the next spacing slot, so later tests' clock reaches it.
 */
async function readBeforeSpacing() {
  clockMs += 10_000;
  vi.mocked(performance.now).mockReturnValue(clockMs);
  fetchUpstream.mockResolvedValueOnce(new Response(null, { status: 404 }));
  await ficha('urn:lex:br:federal:lei:2018-08-14;99999', new AbortController().signal);
}

/** Settle within the current task: a spacing wait that ignored its signal would still be pending. */
function settledInTask<T>(pending: Promise<T>) {
  return Promise.race([
    pending,
    new Promise<never>((_, reject) => setImmediate(() => reject(new Error('still waiting')))),
  ]);
}

it('ends a LexML spacing wait as a timeout when the shared lookup deadline expires', async () => {
  manualTimers();
  await readBeforeSpacing();
  const urn = 'urn:lex:br;sao.paulo:estadual:lei:2011-12-26;14662';
  const deadline = new AbortController();
  const pending = ficha(urn, new AbortController().signal, 0, 10, deadline.signal);
  deadline.abort(new DOMException('The operation timed out.', 'TimeoutError'));
  await expect(settledInTask(pending)).resolves.toEqual({
    status: 'unavailable',
    urn,
    url: `${lexml}${urn}`,
    reason: 'upstream_timeout',
  });
  expect(fetchUpstream).toHaveBeenCalledTimes(1);
});

it('propagates an abort of `signal`, such as a call deadline, during a LexML spacing wait', async () => {
  manualTimers();
  await readBeforeSpacing();
  const caller = new AbortController();
  const cancelled = new DOMException('The operation timed out.', 'TimeoutError');
  const pending = ficha(
    'urn:lex:br;sao.paulo:estadual:lei:2011-12-26;14662',
    caller.signal,
    0,
    10,
    new AbortController().signal,
  );
  caller.abort(cancelled);
  await expect(settledInTask(pending)).rejects.toBe(cancelled);
  expect(fetchUpstream).toHaveBeenCalledTimes(1);
});

it('propagates caller cancellation during a stalled body instead of degrading it', async () => {
  manualTimers();
  const caller = new AbortController();
  const cancelled = new DOMException('Test cancelled', 'AbortError');
  const started = stalledBody();
  const pending = expect(
    ficha(
      'urn:lex:br:senado.federal:projeto.lei;plc:2018;53',
      caller.signal,
      0,
      10,
      new AbortController().signal,
    ),
  ).rejects.toBe(cancelled);
  await started;
  caller.abort(cancelled);
  await pending;
  expect(fetchUpstream).toHaveBeenCalledTimes(1);
});
