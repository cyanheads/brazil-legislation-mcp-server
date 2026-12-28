/**
 * @fileoverview Annex amendments and revocations stay within their recorded scope.
 * @module tests/services/text/annex-evidence.test
 */
import { afterEach, expect, it, vi } from 'vitest';
import { projectChanges, revokingAct } from '@/domain/changes/change-graph.js';
import { parseProvision } from '@/domain/citations/provision.js';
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

it('keeps named annexes and bare scopes separate', () => {
  expect(parseProvision('Anexo A')?.key).toBe('/annex:A');
  expect(parseProvision('Anexo B')?.key).toBe('/annex:B');
  expect(parseProvision('Anexo')?.key).toBe('/annex:');
  expect(parseProvision('Anexo 2 - caput')?.key).toBe('/annex:2/caput:');
});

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

it.each(['by_article', 'by_act'] as const)(
  'matches Roman scopes and whole annexes in %s',
  (view) => {
    for (const name of ['Anexo II', 'Anexo II Art. 2']) {
      const selector = parseProvision(name);
      expect(selector).toBeDefined();
      expect(
        projectChanges(record, { direction: 'changed_by', view }, new Map(), selector).rows,
      ).toHaveLength(1);
    }
    expect(revokingAct(record, 'Anexo II, Art. 2', '2024-01-01', { printed: false })?.act.id).toBe(
      '123',
    );
  },
);

it('reads exactly one annex and carries matching evidence across numeral systems', async () => {
  const html = `<meta charset="utf-8"><p>LEI Nº 13.709, DE 14 DE AGOSTO DE 2018</p>
    <p>Art. 2º Texto principal.</p>
    <p>ANEXO II - Tabela</p><p>Art. 2º Original.</p>
    <p>ANEXO II-A</p><p>Art. 2º Inserido.</p>
    <p>ANEXO II-AB</p><p>Art. 2º Outro.</p>
    <p>ANEXO ÚNICO</p><p>Art. 2º Único.</p>`;
  vi.stubGlobal(
    'fetch',
    async () =>
      new Response(html, {
        headers: { 'Last-Modified': 'Sat, 01 Jan 2022 12:00:00 GMT' },
      }),
  );
  const articles = [
    'Anexo 2',
    'Anexo 2-A',
    'Anexo II-AB',
    'Anexo 2 Art. 2',
    'Anexo 2-A Art. 2',
    'Anexo',
    'Anexo unico, Art. 2',
  ];
  const result = await readText(record, { articles }, new AbortController().signal);
  expect(result).toMatchObject({
    selections: [
      { address: 'Anexo II', markdown: expect.stringMatching(/Original\.$/) },
      { address: 'Anexo II-A', markdown: expect.stringMatching(/Inserido\.$/) },
      { address: 'Anexo II-AB', markdown: expect.stringMatching(/Outro\.$/) },
      { address: 'ANEXO II, Art. 2º', later_changes: [{ id: '123' }] },
      { address: 'ANEXO II-A, Art. 2º', later_changes: [] },
      { address: 'Anexo ÚNICO' },
      { address: 'ANEXO ÚNICO, Art. 2º', later_changes: [] },
    ],
  });
});
