/** Planalto publication identity through official epigraph markup and the HTTP boundary. */
import { afterEach, expect, it, vi } from 'vitest';
import type { NormRecord } from '@/services/senado/types.js';
import { readPlanalto } from '@/services/text/planalto.js';

const record: NormRecord = {
  id: '33382036',
  type: 'LEI-n',
  type_name: 'Lei Numerada',
  number: '14133',
  name: 'Lei nº 14.133 de 01/04/2021',
  date_signed: '2021-04-01',
  nicknames: [],
  stf_ruling: false,
  catalogo: [],
  classes: [],
  indexacao: [],
  publications: [],
  provision_references: [],
  observed_at: '2026-11-30T00:00:00Z',
  relations: [],
};
const url = 'https://www.planalto.gov.br/ccivil_03/_ato2019-2022/2021/lei/l14133.htm';

afterEach(() => vi.unstubAllGlobals());

it('requires visible legislative text after matching the epigraph', async () => {
  vi.stubGlobal(
    'fetch',
    () =>
      new Response(
        '<html><h1>LEI Nº 14.133, DE 1º DE ABRIL DE 2021</h1><p><strike>Art. 1º. Wording removed.</strike></p></html>',
        { headers: { 'content-type': 'text/html; charset=utf-8' } },
      ),
  );
  const notes: string[] = [];
  expect(await readPlanalto(record, false, notes, new AbortController().signal)).toBeUndefined();
  expect(notes).toContainEqual(expect.stringContaining('no recognizable legal article structure'));
});

it('preserves the existing compiled Civil Code candidate', async () => {
  publication('LEI Nº 10.406, DE 10 DE JANEIRO DE 2002');
  const served = await readPlanalto(
    { ...record, number: '10406', date_signed: '2002-01-10' },
    false,
    [],
    new AbortController().signal,
  );
  expect(served?.url).toBe('https://www.planalto.gov.br/ccivil_03/leis/2002/l10406compilada.htm');
});

it.each([
  [
    'LEI',
    '10406',
    '2002-01-10',
    'LEI Nº 10.406, DE 10 DE JANEIRO DE 2002',
    'leis/2002/l10406.htm',
    'leis/2002/l10406compilada.htm',
  ],
  [
    'LEI',
    '8078',
    '1990-09-11',
    'LEI Nº 8.078, DE 11 DE SETEMBRO DE 1990',
    'leis/l8078.htm',
    'leis/l8078compilado.htm',
  ],
  [
    'DEL',
    '2848',
    '1940-12-07',
    'DECRETO-LEI Nº 2.848, DE 7 DE DEZEMBRO DE 1940',
    'decreto-lei/del2848.htm',
    'decreto-lei/del2848compilado.htm',
  ],
])(
  'tries the annotated text before the compiled %s %s only for historical reads',
  async (type, number, date_signed, heading, annotated, compiled) => {
    const mock = publication(heading);
    const norm = { ...record, type, number, date_signed };
    const signal = new AbortController().signal;
    expect((await readPlanalto(norm, true, [], signal))?.url).toBe(
      `https://www.planalto.gov.br/ccivil_03/${annotated}`,
    );
    mock.mockReturnValueOnce(new Response('<h1>Lei errada</h1><p>Art. 1º Outro texto.</p>'));
    const notes: string[] = [];
    expect((await readPlanalto(norm, true, notes, signal))?.url).toBe(
      `https://www.planalto.gov.br/ccivil_03/${compiled}`,
    );
    expect(notes).toContainEqual(expect.stringContaining('did not attest'));
    expect((await readPlanalto(norm, false, [], signal))?.url).toBe(
      `https://www.planalto.gov.br/ccivil_03/${compiled}`,
    );
  },
);

function publication(epigraph: string) {
  const fetchMock = vi.fn(
    () =>
      new Response(
        `<html><body><h1>${epigraph}</h1><p>Art. 1º. Publicação original.</p></body></html>`,
        { headers: { 'content-type': 'text/html; charset=utf-8' } },
      ),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

it.each([
  [
    'DEC',
    '3048',
    '1999-05-06',
    'Decreto nº 3.048',
    'DECRETO No 3.048, DE 6 DE MAIO DE 1999.',
    'decreto/d3048compilado.htm',
  ],
  [
    'DEC',
    '678',
    '1992-11-06',
    'Decreto nº 678',
    'DECRETO No 678, DE 6 DE NOVEMBRO DE 1992',
    'decreto/d0678.htm',
  ],
  [
    'DEC',
    '3724',
    '2001-01-10',
    'Decreto nº 3.724',
    'DECRETO Nº 3.724, DE 10 DE JANEIRO DE 2001.',
    'decreto/2001/d3724.htm',
  ],
  [
    'LEI',
    '605',
    '1949-01-05',
    'Lei nº 605',
    'LEI Nº 605, DE 5 DE JANEIRO DE 1949.',
    'leis/l0605.htm',
  ],
  [
    'LEI',
    '10257',
    '2001-07-10',
    'Lei nº 10.257',
    'LEI No 10.257, DE 10 DE JULHO DE 2001.',
    'leis/leis_2001/l10257.htm',
  ],
  [
    'LEI',
    '10520',
    '2002-07-17',
    'Lei nº 10.520',
    'LEI No 10.520, DE 17 DE JULHO DE 2002.',
    'leis/2002/l10520.htm',
  ],
  [
    'MPV',
    '2226',
    '2001-09-04',
    'Medida Provisória nº 2.226 de 04/09/2001',
    'MEDIDA PROVISÓRIA No 2.226, DE 4 DE SETEMBRO DE 2001.',
    'mpv/2226.htm',
  ],
  [
    'MPV',
    '2178',
    '2001-08-24',
    'Medida Provisória nº 2.178-36 de 24/08/2001',
    'MEDIDA PROVISÓRIA No 2.178-36, DE 24 DE AGOSTO DE 2001.',
    'mpv/2178-36.htm',
  ],
  [
    'MPV',
    '2200',
    '2001-08-24',
    'Medida Provisória nº 2.200-2 de 24/08/2001',
    'MEDIDA PROVISÓRIA No 2.200-2, DE 24 DE AGOSTO DE 2001.',
    'mpv/antigas_2001/2200-2.htm',
  ],
])(
  'serves the historical edition at %s %s (%s)',
  async (type, number, date_signed, name, epigraph, path) => {
    const expected = new URL(path, 'https://www.planalto.gov.br/ccivil_03/').href;
    const attempts: string[] = [];
    vi.stubGlobal('fetch', (url: URL) => {
      attempts.push(url.href);
      // The uncompiled decree is also available and must not mask the compiled edition.
      if (
        url.href !== expected &&
        !(path.endsWith('d3048compilado.htm') && url.href.endsWith('/d3048.htm'))
      ) {
        return new Response(null, { status: 404 });
      }
      return new Response(`<html><h1>${epigraph}</h1><p>Art. 1º. Texto da edição.</p></html>`, {
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    });
    const served = await readPlanalto(
      { ...record, type, number, date_signed, name },
      false,
      [],
      new AbortController().signal,
    );
    expect(served?.url).toBe(expected);
    if (path.includes('antigas_2001'))
      expect(attempts[0]).toBe('https://www.planalto.gov.br/ccivil_03/mpv/2200-2.htm');
  },
);

it.each([
  ['2.200-2', 'MEDIDA PROVISÓRIA No 2.200-1, DE 24 DE AGOSTO DE 2001.'],
  ['2.200-2', 'MEDIDA PROVISÓRIA No 2.200, DE 24 DE AGOSTO DE 2001.'],
  ['2.200', 'MEDIDA PROVISÓRIA No 2.200-2, DE 24 DE AGOSTO DE 2001.'],
  ['2.200-2', 'MEDIDA PROVISÓRIA No 2.201-2, DE 24 DE AGOSTO DE 2001.'],
  ['2.200-2', 'DECRETO No 2.200-2, DE 24 DE AGOSTO DE 2001.'],
])('rejects a different act or reissue at a historical URL', async (printed, epigraph) => {
  publication(epigraph);
  const notes: string[] = [];
  const served = await readPlanalto(
    {
      ...record,
      type: 'MPV',
      number: '2200',
      name: `Medida Provisória nº ${printed} de 24/08/2001`,
      date_signed: '2001-08-24',
    },
    false,
    notes,
    new AbortController().signal,
  );
  expect(served).toBeUndefined();
  expect(notes).toContainEqual(
    expect.stringContaining('did not attest the requested norm identity'),
  );
});

it.each(['1º', '1°', '2º'])('verifies preexisting Planalto epigraph spelling %s', async (day) => {
  publication(`LEI Nº 14.133, DE ${day} DE ABRIL DE 2021`);
  const date_signed = day.startsWith('2') ? '2021-04-02' : record.date_signed;
  const notes: string[] = [];
  const served = await readPlanalto(
    { ...record, date_signed },
    false,
    notes,
    new AbortController().signal,
  );
  expect(served?.url).toBe(url);
  expect(notes).toEqual([]);
});

it('verifies the HTML superscript spelling on the first day for the matching norm only', async () => {
  const fetchMock = publication('LEI N<sup>o</sup> 14.133, DE 1<sup>o</sup> DE ABRIL DE 2021');
  const notes: string[] = [];
  const signal = new AbortController().signal;
  const served = await readPlanalto(record, false, notes, signal);
  expect(served?.parsed.blocks).toContainEqual(
    expect.objectContaining({ markdown: 'Art. 1º. Publicação original.' }),
  );
  expect(fetchMock.mock.calls).toMatchObject([[new URL(url), expect.anything()]]);
  expect(notes).toEqual([]);
  const wrongDate = await readPlanalto(
    { ...record, date_signed: '2021-04-02' },
    false,
    notes,
    signal,
  );
  expect(wrongDate).toBeUndefined();
  expect(notes).toEqual([expect.stringContaining('did not attest the requested norm identity')]);
});
