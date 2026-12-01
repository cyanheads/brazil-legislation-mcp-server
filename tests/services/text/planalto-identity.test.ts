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
