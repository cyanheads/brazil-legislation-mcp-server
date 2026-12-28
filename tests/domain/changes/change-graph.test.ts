/** @fileoverview Classification completeness and hierarchical ordering of recorded provisions. */
import { expect, it } from 'vitest';
import {
  actClass,
  changesAfter,
  measureOutcome,
  normRevocation,
  projectChanges,
  provisionRelation,
  revokingAct,
} from '../../../src/domain/changes/change-graph.js';
import { parseProvision } from '../../../src/domain/citations/provision.js';
import { referenceBundle } from '../../../src/services/senado/reference-bundle.js';
import type { NormRecord } from '../../../src/services/senado/types.js';

/** The served text prints the provision under test in some form. */
const inText = { printed: true };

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
  expect(revokingAct(history, 'Art. 1', '2025-01-01', inText)).toBeUndefined();
  expect(revokingAct(history, 'Art. 1', '2025-01-02', inText)).toEqual({
    basis: 'provision',
    act: { id: '2', name: 'Lei de teste', date: '2025-01-02' },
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
  for (const address of ['Art. 55-B', 'Art. 55-B, caput'])
    expect(revokingAct(history, address, '2022-10-26', inText)).toMatchObject({
      basis: 'provision',
      act: { id: '36512455' },
    });
  for (const address of ['Art. 55-A', 'Art. 55-B, § 1', 'Art. 55-B, inciso 1', 'ADCT, Art. 55-B'])
    expect(revokingAct(history, address, '2026-04-23', inText)).toBeUndefined();
  for (const date_published of ['2022-10-26', '2022-10-27']) {
    const conflict = {
      ...revocation,
      date_published,
      act_id: '3',
      items: [{ dispositivo: 'Art. 55-B', action: 'Revigoração' }],
    };
    expect(
      revokingAct(
        { ...record, relations: [revocation, conflict] },
        'Art. 55-B',
        '2026-04-23',
        inText,
      ),
    ).toBeUndefined();
  }
});
/**
 * Senado labels for a penalty line, an infraction line and a caput-only qualifier below an inciso
 * or alínea, against every selector that could claim them. Each line belongs to its owner, its
 * owner's caput selection and its enclosing provisions, never to a sibling below the owner.
 */
it.each([
  [
    'Art. 180, Pena/Penalidade  ',
    [
      ['Art. 180', 'descendant'],
      ['Art. 180, caput', 'descendant'],
      ['Art. 180, pena', 'same'],
      ['Art. 180, § 1º', undefined],
      ['Art. 180, I', undefined],
      ['Art. 180, alínea a', undefined],
      ['Art. 180, infração', undefined],
      ['Art. 180-A', undefined],
      ['ADCT, Art. 180', undefined],
    ],
  ],
  [
    'Art. 146-A, caput, Pena/Penalidade  ',
    [
      ['Art. 146-A', 'descendant'],
      ['Art. 146-A, caput', 'descendant'],
      ['Art. 146-A, Pena', 'same'],
      ['Art. 146-A, Parágrafo único', undefined],
    ],
  ],
  [
    'Art. 180, § 1, Pena  ',
    [
      ['Art. 180', 'descendant'],
      ['Art. 180, § 1º', 'descendant'],
      ['Art. 180, § 1º, caput', 'descendant'],
      ['Art. 180, § 1º, pena', 'same'],
      ['Art. 180, caput', undefined],
      ['Art. 180, pena', undefined],
      ['Art. 180, § 2º', undefined],
      ['Art. 180, § 1º, I', undefined],
    ],
  ],
  [
    'Art. 165-C, Infração  ',
    [
      ['Art. 165-C', 'descendant'],
      ['Art. 165-C, caput', 'descendant'],
      ['Art. 165-C, infração', 'same'],
      ['Art. 165-C, pena', undefined],
      ['Art. 165-C, I', undefined],
    ],
  ],
  [
    'Art. 12, § 4, Inciso 2, apenas o Caput  ',
    [
      ['Art. 12', 'descendant'],
      ['Art. 12, § 4º', 'descendant'],
      ['Art. 12, § 4º, II', 'descendant'],
      ['Art. 12, § 4º, II, caput', 'same'],
      ['Art. 12, § 4º, II, alínea a', undefined],
      ['Art. 12, § 4º, caput', undefined],
      ['Art. 12, § 4º, I', undefined],
    ],
  ],
  [
    'Art. 231, caput, Inciso 2, Alínea c, apenas o Caput  ',
    [
      ['Art. 231, II', 'descendant'],
      ['Art. 231, II, alínea c', 'descendant'],
      ['Art. 231, II, alínea c, caput', 'same'],
      ['Art. 231, II, alínea c, item 1', undefined],
      ['Art. 231, II, alínea b', undefined],
    ],
  ],
] as const)('places the Senado item %s only under its owner', (label, selectors) => {
  const actual = parseProvision(label);
  if (!actual) throw new Error(`Expected ${label} to parse`);
  for (const [selector, relation] of selectors) {
    const wanted = parseProvision(selector);
    if (!wanted) throw new Error(`Expected ${selector} to parse`);
    expect(provisionRelation(wanted, actual, label, false), selector).toBe(relation);
  }
});

const ctbAct = (
  act_id: string,
  act_name: string,
  [date_signed, date_published]: [string, string],
  dispositivo: string,
  action: string,
): NormRecord['relations'][number] => ({
  act_id,
  act_name,
  date_signed,
  date_published,
  direction: 'changed_by',
  kind: 'Declaração de Alteração Permanente',
  items: [{ dispositivo, action }],
});

/** Lei 9.503/1997 (CTB, Senado 551379, trimmed): Art. 302, § 2 and the 2016 revocation of its penalty. */
const ctbArt302: NormRecord = {
  ...record,
  id: '551379',
  type: 'LEI-n',
  name: 'Lei nº 9.503 de 23/09/1997',
  relations: [
    ctbAct(
      '584782',
      'Lei nº 12.971 de 09/05/2014',
      ['2014-05-09', '2014-05-12'],
      'Art. 302, § 2 ',
      'Acréscimo',
    ),
    ctbAct(
      '602506',
      'Lei nº 13.281 de 04/05/2016',
      ['2016-05-04', '2016-05-05'],
      'Art. 302, § 2, Pena/Penalidade  ',
      'Revogação',
    ),
    ctbAct(
      '26326220',
      'Lei nº 13.546 de 19/12/2017',
      ['2017-12-19', '2017-12-20'],
      'Art. 302, § 2 ',
      'Acréscimo',
    ),
  ],
};

it('never reads a revoked penalty line as the revocation of its owner', () => {
  for (const relations of [ctbArt302.relations, ctbArt302.relations.toReversed()]) {
    const ctb = { ...ctbArt302, relations };
    for (const owner of ['Art. 302, § 2', 'Art. 302, § 2º, caput', 'Art. 302'])
      expect(revokingAct(ctb, owner, '2016-06-01', inText), owner).toBeUndefined();
    expect(revokingAct(ctb, 'Art. 302, § 2º, pena', '2016-06-01', inText)).toEqual({
      basis: 'provision',
      act: { id: '602506', name: 'Lei nº 13.281 de 04/05/2016', date: '2016-05-05' },
    });
    expect(revokingAct(ctb, 'Art. 302, § 2º, pena', '2016-05-04', inText)).toBeUndefined();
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

const permanentRevocation = 'Declaração de Revogação Permanente da Norma no Todo';
const permanentRevigoration = 'Declaração de Revigoração Permanente da Norma no Todo';
const revokedInFull = [
  permanentRevocation,
  'Declaração de Revogação por Consolidação da Norma no Todo',
  'Declaração de Revogação Provisória com Efeito de Revogação Permanente da Norma no Todo',
];
const restoredInFull = [
  permanentRevigoration,
  'Declaração de Revigoração Provisória da Norma no Todo',
  'Declaração de Revigoração Temporária da Norma no Todo',
  'Declaração de Repristinação',
  'Declaração de Restabelecimento de Efeitos da Norma no Todo',
  'Declaração de Retirada de Efeito de Declaração de Revogação da Norma no Todo',
];
const relationLabels = referenceBundle.relations.map(({ label }) => label);

/** A whole-norm relation as Senado records it: no provision items. */
function wholeNorm(
  kind: string,
  act_id: string,
  dates: { date_signed?: string; date_published?: string },
) {
  return {
    act_id,
    act_name: `Ato ${act_id}`,
    direction: 'changed_by',
    kind,
    items: [],
    ...dates,
  } satisfies NormRecord['relations'][number];
}

/** Lei 7.802/1989 (Senado 549678): its whole-norm relations as recorded. */
const agrotoxicos: NormRecord = {
  ...record,
  id: '549678',
  name: 'Lei nº 7.802 de 11/07/1989',
  date_signed: '1989-07-11',
  relations: [
    {
      act_id: '36695472',
      act_name: 'Lei nº 14.515 de 29/12/2022',
      date_signed: '2022-12-29',
      date_published: '2022-12-30',
      direction: 'changed_by',
      kind: 'Declaração de Ressalva Permanente da Norma no todo',
      items: [],
    },
    {
      act_id: '38039732',
      act_name: 'Lei nº 14.785 de 27/12/2023',
      date_signed: '2023-12-27',
      date_published: '2023-12-28',
      direction: 'changed_by',
      kind: 'Declaração de Convalidação',
      note: 'São convalidados os atos praticados com fundamento na Lei nº 7.802/1989.',
      items: [],
    },
    {
      act_id: '38039732',
      act_name: 'Lei nº 14.785 de 27/12/2023',
      date_signed: '2023-12-27',
      date_published: '2023-12-28',
      direction: 'changed_by',
      kind: permanentRevocation,
      items: [],
    },
  ],
};
const by14785 = { id: '38039732', name: 'Lei nº 14.785 de 27/12/2023', date: '2023-12-28' };
const amendsArt3 = {
  act_id: '9',
  act_name: 'Lei de alteração',
  direction: 'changed_by',
  kind: 'Declaração de Alteração Permanente',
  items: [{ dispositivo: 'Art. 3', action: 'Alteração' }],
} satisfies NormRecord['relations'][number];
const with7802 = (...relations: NormRecord['relations']) => ({
  ...agrotoxicos,
  relations: [...agrotoxicos.relations, ...relations],
});

it('lists an item-less revocation in full recorded after the source date', () => {
  for (const relations of [agrotoxicos.relations, agrotoxicos.relations.toReversed()]) {
    const norm = { ...agrotoxicos, relations };
    expect(changesAfter(norm, '2021-09-30')).toEqual([
      { ...by14785, date_basis: 'publication', provisions: [] },
    ]);
    expect(changesAfter(norm, '2023-12-28')).toEqual([]);
  }
  const signed = wholeNorm(permanentRevocation, '5', { date_signed: '2024-02-01' });
  expect(changesAfter({ ...record, relations: [signed] }, '2024-01-31')).toEqual([
    { id: '5', name: 'Ato 5', date: '2024-02-01', date_basis: 'signature', provisions: [] },
  ]);
  const undated = wholeNorm(permanentRevocation, '6', {});
  expect(changesAfter({ ...record, relations: [undated] }, '1900-01-01')).toEqual([]);
});

it('limits outcomes and their dated evidence to incoming MP dispositions in the Senado vocabulary', () => {
  const allowed = new Map([
    ['Declaração de Rejeição', 'rejected'],
    ['Declaração de Vigência Encerrada', 'expired'],
    ['Declaração de Prejudicialidade', 'prejudiced'],
    ['Declaração de Conversão em Lei', 'converted'],
    ['Declaração de Conversão em Lei com Alteração', 'converted'],
    ['Declaração de Conversão em Lei sem Alteração', 'converted'],
  ]);
  expect(relationLabels).toEqual(expect.arrayContaining([...allowed.keys()]));
  for (const kind of relationLabels) {
    const edge = wholeNorm(kind, '2', { date_signed: '2021-01-02' });
    const norm = { ...record, type: 'MPV-cs', relations: [edge] };
    expect(measureOutcome(norm)?.outcome, kind).toBe(allowed.get(kind));
    expect(measureOutcome({ ...norm, type: 'LEI-n' }), kind).toBeUndefined();
    expect(
      measureOutcome({ ...norm, relations: [{ ...edge, direction: 'changes' }] }),
    ).toBeUndefined();
    const acts = changesAfter(norm, '2021-01-01');
    expect(acts, kind).toHaveLength(allowed.has(kind) || revokedInFull.includes(kind) ? 1 : 0);
  }
});

it('keeps a dated MP outcome separate from provisional revocations and undated evidence', () => {
  const prior = wholeNorm('Declaração de Revogação Provisória da Norma no Todo', '1', {
    date_signed: '2020-06-10',
  });
  const outcome = {
    ...wholeNorm('Declaração de Prejudicialidade', '2', {}),
    note: 'Tramitação encerrada.',
  };
  const norm = { ...record, type: 'MPV-ss', relations: [prior, outcome] };
  expect(normRevocation(norm)).toBeUndefined();
  expect(measureOutcome(norm)).toEqual({
    id: '2',
    name: 'Ato 2',
    kind: outcome.kind,
    note: outcome.note,
    outcome: 'prejudiced',
    date_basis: 'unknown',
  });
  expect(changesAfter(norm, '2000-01-01')).toEqual([]);
  const dated = {
    ...outcome,
    act_id: '3',
    date_signed: '2020-06-11',
    date_published: '2020-06-12',
  };
  for (const relations of [
    [prior, outcome, dated],
    [dated, outcome, prior],
  ]) {
    const mp = { ...norm, relations };
    expect(measureOutcome(mp)).toMatchObject({
      id: '3',
      date_basis: 'publication',
      date: '2020-06-12',
    });
    expect(changesAfter(mp, '2020-06-11')).toMatchObject([
      { id: '3', provisions: [], relation_note: outcome.note },
    ]);
    expect(changesAfter(mp, '2020-06-11', 'signature')).toEqual([]);
    expect(changesAfter(mp, '2020-06-10', 'signature')).toMatchObject([
      { date: '2020-06-11', date_basis: 'signature' },
    ]);
  }
  const published = { ...outcome, date_published: '2020-06-12' };
  expect(
    changesAfter({ ...norm, relations: [published] }, '2020-06-11', 'signature'),
  ).toMatchObject([{ date_basis: 'publication' }]);
});

it('lists exactly the revocation-in-full kinds of the relation vocabulary as item-less acts', () => {
  expect(relationLabels).toEqual(expect.arrayContaining([...revokedInFull, ...restoredInFull]));
  const listed = relationLabels.filter(
    (kind) =>
      changesAfter(
        { ...record, relations: [wholeNorm(kind, '2', { date_published: '2025-01-02' })] },
        '2025-01-01',
      ).length,
  );
  expect(listed.toSorted()).toEqual(revokedInFull.toSorted());
});

it('falls back to a dated revocation in full when the provision’s own items decide nothing', () => {
  const whole = { basis: 'norm', act: by14785 };
  expect(revokingAct(agrotoxicos, 'Art. 3º', '2026-04-23', inText)).toEqual(whole);
  expect(revokingAct(agrotoxicos, 'Art. 3º, § 1º', '2023-12-28', inText)).toEqual(whole);
  const amended = with7802({ ...amendsArt3, date_published: '2000-01-01' });
  expect(revokingAct(amended, 'Art. 3º', '2026-04-23', inText)).toEqual(whole);
  const restored = wholeNorm(permanentRevigoration, '11', { date_published: '2025-01-01' });
  expect(revokingAct(with7802(restored), 'Art. 3º', '2024-12-31', inText)).toEqual(whole);
  /** The provision's own revocation keeps precedence over the later revocation in full. */
  const own = {
    ...amendsArt3,
    act_id: '10',
    act_name: 'Lei revogadora',
    date_published: '2010-05-05',
    items: [{ dispositivo: 'Art. 3', action: 'Revogação' }],
  };
  expect(revokingAct(with7802(own), 'Art. 3º', '2026-04-23', inText)).toEqual({
    basis: 'provision',
    act: { id: '10', name: 'Lei revogadora', date: '2010-05-05' },
  });
});

it('applies a revocation in full only to a provision the text prints or Senado records items for', () => {
  for (const relations of [agrotoxicos.relations, agrotoxicos.relations.toReversed()]) {
    const norm = { ...agrotoxicos, relations };
    expect(revokingAct(norm, 'Art. 99', '2026-04-23', { printed: false })).toBeUndefined();
    expect(revokingAct(norm, 'Art. 99', '2026-04-23', inText)).toEqual({
      basis: 'norm',
      act: by14785,
    });
  }
  const amended = with7802({ ...amendsArt3, date_published: '2000-01-01' });
  expect(revokingAct(amended, 'Art. 3º', '2026-04-23', { printed: false })).toEqual({
    basis: 'norm',
    act: by14785,
  });
  /** An item dated after the source date does not attest the provision as of that date. */
  const later = with7802({ ...amendsArt3, date_published: '2026-05-01' });
  expect(revokingAct(later, 'Art. 3º', '2026-04-23', { printed: false })).toBeUndefined();
  /** The provision's own revocation needs no printed text. */
  const own = {
    ...amendsArt3,
    date_published: '2010-05-05',
    items: [{ dispositivo: 'Art. 99', action: 'Revogação' }],
  };
  expect(revokingAct(with7802(own), 'Art. 99', '2026-04-23', { printed: false })).toEqual({
    basis: 'provision',
    act: { id: '9', name: 'Lei de alteração', date: '2010-05-05' },
  });
});

it('infers no revocation in full past a later provision action, an undated act, or a restoration', () => {
  expect(revokingAct(agrotoxicos, 'Art. 3º', '2023-12-27', inText)).toBeUndefined();
  for (const date_published of ['2023-12-28', '2024-06-01'])
    expect(
      revokingAct(with7802({ ...amendsArt3, date_published }), 'Art. 3º', '2026-04-23', inText),
    ).toBeUndefined();
  const undated = agrotoxicos.relations.map(
    ({ date_signed: _, date_published: __, ...edge }) => edge,
  );
  expect(
    revokingAct({ ...agrotoxicos, relations: undated }, 'Art. 3º', '2026-04-23', inText),
  ).toBeUndefined();
  for (const kind of restoredInFull)
    for (const date_published of ['2023-12-28', '2025-01-01'])
      expect(
        revokingAct(
          with7802(wholeNorm(kind, '11', { date_published })),
          'Art. 3º',
          '2026-04-23',
          inText,
        ),
      ).toBeUndefined();
});

it('classifies every relation kind as a revocation in full, a restoration, or neither', () => {
  const revocation = wholeNorm(permanentRevocation, '1', { date_published: '2020-01-01' });
  const revokes = relationLabels.filter((kind) =>
    normRevocation({
      ...record,
      relations: [wholeNorm(kind, '2', { date_published: '2020-01-01' })],
    }),
  );
  const restores = relationLabels.filter(
    (kind) =>
      !normRevocation({
        ...record,
        relations: [revocation, wholeNorm(kind, '2', { date_published: '2021-01-01' })],
      }),
  );
  const listedBeside = relationLabels.filter(
    (kind) =>
      changesAfter(
        {
          ...record,
          relations: [revocation, wholeNorm(kind, '2', { date_published: '2025-01-02' })],
        },
        '2025-01-01',
      ).length,
  );
  expect(revokes.toSorted()).toEqual(revokedInFull.toSorted());
  expect(restores.toSorted()).toEqual(restoredInFull.toSorted());
  expect(listedBeside.toSorted()).toEqual([...revokedInFull, ...restoredInFull].toSorted());
});

it('reports the latest revocation in full with its recorded date basis and note', () => {
  const lei14133 = {
    ...wholeNorm(permanentRevocation, '33382036', {
      date_signed: '2021-04-01',
      date_published: '2021-04-01',
    }),
    act_name: 'Lei nº 14.133 de 01/04/2021',
    note: 'A revogação entra em vigor em 30/12/2023.',
  };
  const ressalva = wholeNorm('Declaração de Ressalva Permanente da Norma no todo', '30774410', {
    date_published: '2019-01-07',
  });
  const consolidation = wholeNorm(
    'Declaração de Revogação por Consolidação da Norma no Todo',
    '7',
    { date_signed: '2022-05-05' },
  );
  /** A same-day revocation by another act resolves by act ID, whatever the recorded order. */
  const sameDay = wholeNorm(permanentRevocation, '12', { date_published: '2022-05-05' });
  const relations = [ressalva, lei14133, consolidation, sameDay];
  for (const order of [relations, relations.toReversed()]) {
    const norm = { ...record, relations: order };
    expect(normRevocation(norm)).toEqual({
      id: '7',
      name: 'Ato 7',
      date: '2022-05-05',
      date_basis: 'signature',
      kind: 'Declaração de Revogação por Consolidação da Norma no Todo',
    });
    expect(normRevocation(norm, '2022-05-04')).toEqual({
      id: '33382036',
      name: 'Lei nº 14.133 de 01/04/2021',
      date: '2021-04-01',
      date_basis: 'publication',
      kind: permanentRevocation,
      note: 'A revogação entra em vigor em 30/12/2023.',
    });
    expect(normRevocation(norm, '2021-03-31')).toBeUndefined();
  }
  expect(normRevocation({ ...record, relations: [{ ...lei14133, direction: 'changes' }] })).toBe(
    undefined,
  );
  expect(normRevocation(record)).toBeUndefined();
});

it('keeps an undated revocation in full undated and lets only a provably earlier restoration stand', () => {
  const undated = wholeNorm(permanentRevocation, '28', {});
  const dated = wholeNorm(permanentRevocation, '29', { date_published: '2020-06-01' });
  const restoration = (dates: { date_published?: string }) =>
    wholeNorm(permanentRevigoration, '30', dates);
  expect(normRevocation({ ...record, relations: [undated] })).toEqual({
    id: '28',
    name: 'Ato 28',
    date_basis: 'unknown',
    kind: permanentRevocation,
  });
  expect(normRevocation({ ...record, relations: [undated] }, '2030-01-01')).toBeUndefined();
  expect(normRevocation({ ...record, relations: [undated, dated] })).toMatchObject({ id: '29' });
  expect(
    normRevocation({
      ...record,
      relations: [dated, restoration({ date_published: '2020-05-31' })],
    }),
  ).toMatchObject({ id: '29' });
  for (const relations of [
    [dated, restoration({ date_published: '2020-06-01' })],
    [dated, restoration({})],
    [undated, restoration({ date_published: '2019-01-01' })],
  ])
    expect(normRevocation({ ...record, relations })).toBeUndefined();
  /** An undated restoration cannot be placed after a dated revocation, so it cancels as of a date. */
  expect(
    normRevocation({ ...record, relations: [dated, restoration({})] }, '2021-01-01'),
  ).toBeUndefined();
  expect(normRevocation({ ...record, relations: [dated] }, '2021-01-01')).toMatchObject({
    id: '29',
  });
  /** As of a date before the restoration, the revocation stands. */
  const restored = [dated, restoration({ date_published: '2021-01-01' })];
  expect(normRevocation({ ...record, relations: restored })).toBeUndefined();
  expect(normRevocation({ ...record, relations: restored }, '2020-12-31')).toMatchObject({
    id: '29',
  });
});
