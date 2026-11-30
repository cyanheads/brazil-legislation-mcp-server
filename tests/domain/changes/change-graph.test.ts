/** @fileoverview Classification completeness and hierarchical ordering of recorded provisions. */
import { expect, it } from 'vitest';
import { actClass, projectChanges } from '../../../src/domain/changes/change-graph.js';
import { parseProvision } from '../../../src/domain/citations/provision.js';
import type { NormRecord } from '../../../src/services/senado/types.js';

const record: NormRecord = {
  id: '1',
  type_name: 'Lei',
  name: 'Lei de teste',
  date_signed: '1990-01-02',
  nicknames: [],
  stf_ruling: false,
  catalogo: [],
  classes: [],
  indexacao: [],
  publications: [],
  provision_references: [],
  observed_at: '2026-01-01T00:00:00Z',
  relations: [
    {
      act_id: '2',
      act_name: 'Instrumento sem classificação',
      direction: 'changed_by',
      kind: 'Alteração',
      items: ['IX', 'IV', 'V'].map((n) => ({ dispositivo: `Art. 1, ${n}`, action: 'Alteração' })),
    },
  ],
};
it('distinguishes complementary law from law and missing identification from other known act types', () => {
  expect(actClass('Lei Complementar nº 101')).toBe('complementary_law');
  expect(actClass('Instrumento sem classificação')).toBe('unclassified');
  expect(actClass('Instrumento com sigla', 'AAA')).toBe('other');
});
it('counts unclassified acts before class selection and orders equivalent inciso dialects numerically', () => {
  const filtered = projectChanges(
    record,
    { direction: 'both', view: 'by_act', act_classes: ['law'] },
    new Map(),
  );
  expect(filtered).toMatchObject({ rows: [], unclassified_count: 1 });
  const article = projectChanges(
    record,
    { direction: 'changed_by', view: 'by_article' },
    new Map(),
  );
  expect(article).toMatchObject({
    rows: [{ address: 'Art. 1º, IV' }, { address: 'Art. 1º, V' }, { address: 'Art. 1º, IX' }],
  });
});

it('uses explicit Senado caput placement without attributing the paragraph sibling', () => {
  const [edge] = record.relations;
  if (!edge) throw new Error('Expected a fixture relation');
  const provision = parseProvision('Art. 23, caput');
  if (!provision) throw new Error('Expected a valid fixture address');
  const graph = projectChanges(
    {
      ...record,
      relations: [
        {
          ...edge,
          items: ['Art. 23, caput, Inciso 2', 'Art. 23, § 1, Inciso 2'].map((dispositivo) => ({
            dispositivo,
            action: 'Alteração',
          })),
        },
      ],
    },
    { direction: 'changed_by', view: 'by_act' },
    new Map(),
    provision,
  );
  expect(graph.rows).toMatchObject([
    {
      items: [{ address: 'Art. 23, II', senado_address: 'Art. 23, caput, Inciso 2' }],
    },
  ]);
});
