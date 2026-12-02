/** @fileoverview Classification completeness and hierarchical ordering of recorded provisions. */
import { expect, it } from 'vitest';
import {
  actClass,
  changesAfter,
  projectChanges,
  revokingAct,
} from '../../../src/domain/changes/change-graph.js';
import { parseProvision } from '../../../src/domain/citations/provision.js';
import { referenceBundle } from '../../../src/services/senado/reference-bundle.js';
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

it('classifies every bundled action and applies the classification to dated evidence', () => {
  const changes = [
    'Acréscimo',
    'Alteração',
    'Alteração de Parte do Texto',
    'Declarado Não Recepcionado pela Constituição',
    'Encerramento de Vigência',
    'Não Recepcionado pela Constituição',
    'Parte de Texto Não Recepcionado pela Constituição',
    'Parte do Texto Declarado Não Recepcionado pela Constituição',
    'Renomeado',
    'Renumeração',
    'Reposicionada',
    'Repristinação',
    'Restaura',
    'Restauração de Numeração',
    'Restauração de Texto',
    'Retificação com sentido de alteração',
    'Retificação de Texto',
    'Revigorado Temporariamente',
    'Revigoração',
    'Revigoração Temporária',
    'Revigoração de Parte do Texto',
    'Revogação',
    'Revogação com ressalva',
    'Revogação de Parte do Texto',
    'Revogação por consolidação',
    'Rótulo Renomeado',
    'Supressão',
    'Vigência Encerrada',
  ];
  const other = [
    'Acréscimo Vetado',
    'Adiamento de Início de Vigência',
    'Alteração Implícita de Texto',
    'Alteração Indireta de Texto',
    'Alteração Vetada',
    'Aprovado',
    'CD',
    'Com Novo Tratamento Provisório da Matéria',
    'Com Novo Tratamento da Matéria',
    'Declara Constitucionalidade de',
    'Declara Constitucionalidade de Parte de Texto de',
    'Declaração de Inconstitucionalidade',
    'Declaração de Inconstitucionalidade Parcial sem Redução do Texto',
    'Declaração de Inconstitucionalidade de Parte do Texto',
    'Declaração de Insubsistência',
    'Declaração de Interpretação conforme a Constituição',
    'Detalhe de Declaração Informativa',
    'Detalhe de Declaração de Alteração',
    'Dispositivo Correlato',
    'Dispositivo Declarado Constitucional',
    'Dispositivo Declarado Inconstitucional por Omissão',
    'Dispositivo Declarado Inconstitucional sem Pronúncia de Nulidade',
    'Dispositivo Recepcionado pela Constituição',
    'Dispositivo Regulamentado',
    'Dispositivo com Competência Delegada',
    'Dispositivo com Parte de Texto Declarado Constitucional',
    'Inconstitucionalidade Parcial sem Redução de Texto de',
    'Inconstitucionalidade de',
    'Inconstitucionalidade de Parte de Texto de',
    'Inconstitucionalidade por Omissão de',
    'Inconstitucionalidade sem Pronúncia de Nulidade de',
    'Interpretação conforme a Constituição de',
    'Legislação Citada',
    'Perda de Eficácia',
    'Perda de Eficácia de Parte do Texto',
    'Prorrogação de Prazo',
    'Prorrogação de Prazo de',
    'Prorrogação de Vigência',
    'Ratificado',
    'Ratificado Provisoriamente',
    'Reabertura de Prazo',
    'Recepcionado pela Constituição',
    'Regulamentado',
    'Regulamentado Provisoriamente',
    'Regulamento Aprovado',
    'Renovação de Prazo',
    'Ressalva',
    'Revogação Condicionada',
    'Revogação Vetada',
    'Revogação das disposições em contrário',
    'Revogação de Parte do Texto Vetada',
    'Revogação vetada',
    'Suspensão',
    'Suspensão Temporária',
    'Suspensão Temporária de',
    'Suspensão de',
    'Suspensão de Execução por Inconstitucionalidade',
    'Suspensão de Parte de Texto de',
    'Suspensão de Parte do Texto',
    'Veto',
    'Veto de Parte do Texto',
    'Vide',
    'Vigência Determinada',
  ];
  const actions = [...changes, ...other];
  expect([...new Set(referenceBundle.actions.map(({ label }) => label))].sort()).toEqual(
    actions.toSorted(),
  );
  const history: NormRecord = {
    ...record,
    relations: [
      {
        act_id: '2',
        act_name: 'Lei de teste',
        date_signed: '2025-01-01',
        direction: 'changed_by',
        kind: 'Alteração',
        items: actions.map((action) => ({ dispositivo: 'Art. 1', action })),
      },
    ],
  };
  const { rows } = projectChanges(history, { direction: 'changed_by', view: 'by_act' }, new Map());
  const items = rows.flatMap((row) => ('items' in row ? row.items : []));
  expect(items.map(({ changes_text }) => changes_text)).toEqual(
    actions.map((_, i) => i < changes.length),
  );
  expect(
    changesAfter(history, '2024-12-31').flatMap((act) => act.provisions.map((item) => item.action)),
  ).toEqual(changes);
  expect(changesAfter(history, '2025-01-01')).toEqual([]);
});

it('treats revocation by consolidation as exact dated revocation evidence', () => {
  const history: NormRecord = {
    ...record,
    relations: [
      {
        act_id: '2',
        act_name: 'Lei de teste',
        date_signed: '2025-01-01',
        date_published: '2025-01-02',
        direction: 'changed_by',
        kind: 'Revogação',
        items: [{ dispositivo: 'Art. 1', action: 'Revogação por consolidação' }],
      },
    ],
  };
  expect(revokingAct(history, 'Art. 1', '2025-01-01')).toBeUndefined();
  expect(revokingAct(history, 'Art. 1', '2025-01-02')).toEqual({
    id: '2',
    name: 'Lei de teste',
    date: '2025-01-02',
  });
});

it('matches a plain caput revocation only to its owner and rejects conflicting evidence', () => {
  const revocation = {
    act_id: '36512455',
    act_name: 'Lei nº 14.460 de 25/10/2022',
    date_published: '2022-10-26',
    direction: 'changed_by',
    kind: 'Alteração',
    items: [
      { dispositivo: 'Art. 55-B, caput', action: 'Revogação' },
      { dispositivo: 'Art. 55-A, apenas o Caput', action: 'Revogação' },
    ],
  } satisfies NormRecord['relations'][number];
  const history = { ...record, relations: [revocation] };
  expect(revokingAct(history, 'Art. 55-B', '2022-10-26')).toMatchObject({ id: '36512455' });
  expect(revokingAct(history, 'Art. 55-B, caput', '2022-10-26')).toMatchObject({ id: '36512455' });
  for (const address of ['Art. 55-A', 'Art. 55-B, § 1', 'Art. 55-B, inciso 1', 'ADCT, Art. 55-B'])
    expect(revokingAct(history, address, '2026-04-23')).toBeUndefined();
  for (const date_published of ['2022-10-26', '2022-10-27']) {
    const conflict = {
      ...revocation,
      date_published,
      act_id: '3',
      items: [{ dispositivo: 'Art. 55-B', action: 'Revigoração' }],
    };
    expect(
      revokingAct({ ...record, relations: [revocation, conflict] }, 'Art. 55-B', '2026-04-23'),
    ).toBeUndefined();
  }
});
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

it('keeps explicitly scoped addresses distinct on the main Constitution', () => {
  const scoped: NormRecord = {
    ...record,
    type: 'CON-v',
    relations: [
      {
        act_id: '2',
        act_name: 'Lei de teste',
        direction: 'changed_by',
        kind: 'Alteração',
        items: [
          { dispositivo: 'Art. 10, II, alínea b', action: 'Alteração' },
          { dispositivo: 'ADCT, Art. 10, II, alínea b', action: 'Alteração' },
        ],
      },
    ],
  };
  const graph = projectChanges(
    scoped,
    { direction: 'both', view: 'by_act' },
    new Map(),
    parseProvision('ADCT, Art. 10'),
  );
  expect(graph.rows).toMatchObject([{ items: [{ address: 'ADCT, Art. 10, II, alínea b' }] }]);
});

it('matches both ADCT address forms on a standalone ADCT without crossing norm boundaries', () => {
  const item = {
    dispositivo: 'Art. 10, II, alínea b',
    source_address:
      'Art. 10, caput, Inciso 2, Alínea b [Ato das Disposições Constitucionais Transitórias]',
    action: 'Dispositivo Correlato',
  };
  const standalone: NormRecord = {
    ...record,
    type: 'ADCT',
    relations: [
      {
        act_id: '2',
        act_name: 'Lei de teste',
        direction: 'changed_by',
        kind: 'Correlação',
        items: [item],
      },
      {
        act_id: '3',
        act_name: 'Constituição',
        direction: 'changes',
        kind: 'Correlação',
        items: [item],
      },
    ],
  };
  const graph = projectChanges(
    standalone,
    { direction: 'both', view: 'by_act' },
    new Map(),
    parseProvision('ADCT, Art. 10'),
  );
  expect(graph.rows).toMatchObject([
    {
      act_id: '2',
      items: [{ address: 'Art. 10, II, alínea b', senado_address: item.source_address }],
    },
  ]);
  const plain = projectChanges(
    standalone,
    { direction: 'changed_by', view: 'by_act' },
    new Map(),
    parseProvision('Art. 10'),
  );
  expect(plain.rows).toEqual(graph.rows);
});

it.each([
  ['RCD', 'Resolução da Câmara dos Deputados', 'resolution'],
  ['RCN', 'Resolução do Congresso Nacional', 'resolution'],
  ['EMR', 'Emenda Constitucional de Revisão', 'constitutional_amendment'],
])(
  'classifies Senado %s consistently with and without an indexed type',
  (type, title, expected) => {
    expect(actClass(title)).toBe(expected);
    expect(actClass(title, type)).toBe(expected);
  },
);
