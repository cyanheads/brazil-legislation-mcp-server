/**
 * @fileoverview Annex amendments and revocations stay within their recorded scope.
 * @module tests/services/text/annex-evidence.test
 */
import { afterEach, expect, it, vi } from 'vitest';
import { revokingAct } from '@/domain/changes/change-graph.js';
import type { NormRecord } from '@/services/senado/types.js';
import { readText } from '@/services/text/text-service.js';

const record: NormRecord = {
  id: '27457334',
  type: 'LEI-n',
  type_name: 'Lei Numerada',
  number: '13709',
  date_signed: '2018-08-14',
  name: 'Lei nº 13.709 de 14/08/2018',
  nicknames: [],
  stf_ruling: false,
  indexacao: [],
  classes: [],
  catalogo: [],
  publications: [],
  relations: [
    {
      direction: 'changed_by',
      act_id: '123',
      act_name: 'Lei de teste',
      kind: 'Declaração de Revogação Permanente',
      date_signed: '2023-01-01',
      items: [{ dispositivo: 'Anexo 2 Art. 2 ', action: 'Revogação' }],
    },
  ],
  provision_references: [],
  observed_at: '2026-11-30T00:00:00.000Z',
};

afterEach(() => vi.unstubAllGlobals());

it('separates later changes to the same article number in different scopes', async () => {
  const html = `<meta charset="utf-8"><p>LEI Nº 13.709, DE 14 DE AGOSTO DE 2018</p>
    <p>Art. 2º Texto principal.</p><p>Art. 3º Outro.</p>
    <p>ANEXO 2</p><p>Art. 2º Texto do anexo.</p>`;
  vi.stubGlobal(
    'fetch',
    async () =>
      new Response(html, {
        headers: { 'Last-Modified': 'Sat, 01 Jan 2022 12:00:00 GMT' },
      }),
  );
  const articles = ['Texto principal, Art. 2', 'Anexo 2 Art. 2'];
  expect(await readText(record, { articles }, new AbortController().signal)).toMatchObject({
    kind: 'selected',
    selections: [
      { status: 'found', later_changes: [] },
      { status: 'found', later_changes: [{ address: 'ANEXO 2, Art. 2º', id: '123' }] },
    ],
  });
});

it('requires the exact annex for revocation evidence', () => {
  const revoked = (address: string) =>
    revokingAct(record, address, '2024-01-01', { printed: false });
  expect(revoked('Art. 2')).toBeUndefined();
  expect(revoked('Anexo 1, Art. 2')).toBeUndefined();
  expect(revoked('Anexo 2, Art. 2')).toMatchObject({ basis: 'provision', act: { id: '123' } });
});
