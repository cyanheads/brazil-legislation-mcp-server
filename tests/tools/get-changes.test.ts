/** @fileoverview Exercises change history at the MCP contract and Senado fetch boundaries. */
import type { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const id = '27457334';
const alteration = 'Declaração de Alteração Provisória';
const ordinary = 'Alteração';
const fixture = {
  id,
  identificacao: {
    tipo: 'LEI-n',
    descricao: 'Lei Numerada',
    numero: '13709',
    norma: 'LEI-13709-2018-08-14',
    normaNome: 'Lei nº 13.709 de 14/08/2018',
    dataassinatura: '14/08/2018',
  },
  vides: {
    vide: [
      {
        codnormaposterior: '30762959',
        nomeNormaPosterior: 'Medida Provisória nº 869 de 27/12/2018',
        datAssinatura: '27/12/2018',
        comentario: alteration,
        itens: {
          item: [
            { dispositivo: 'Art. 26, § 1, Inciso 2', comentario: ordinary },
            { dispositivo: 'Art. 55', comentario: 'Revogação' },
            { dispositivo: 'Art. 26-A', comentario: 'Revogação Vetada' },
            { dispositivo: 'Art. 26 do ADCT', comentario: 'Revogação vetada' },
            { dispositivo: 'Anexo I, Art. 26', comentario: 'Ação exclusiva da fonte' },
            { dispositivo: 'Arts. 26 a 28', comentario: ordinary },
          ],
        },
      },
      {
        codnormaposterior: '30762960',
        nomeNormaPosterior: 'Ato sem classe conhecida',
        comentario: 'Relação exclusiva da fonte',
      },
    ],
  },
  edivs: {
    ediv: {
      codnormaAnterior: '613730',
      nomeNormaAnterior: 'Lei nº 12.965 de 23/04/2014',
      comentario: alteration,
      itens: { item: { dispositivo: 'Art. 26', comentario: ordinary } },
    },
  },
};

let tool: typeof import('@/mcp-server/tools/definitions/get-changes.tool.js').getChanges;
let mirror: typeof import('@/services/mirror/mirror.js').mirror;

beforeEach(async () => {
  vi.resetModules();
  // A file cannot hold a legislation database or refreshed reference snapshot.
  vi.stubEnv('BRLAW_DATA_DIR', new URL(import.meta.url).pathname);
  ({ getChanges: tool } = await import('@/mcp-server/tools/definitions/get-changes.tool.js'));
  ({ mirror } = await import('@/services/mirror/mirror.js'));
});

afterEach(async () => {
  await mirror.close();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function network(record: unknown = fixture, norm = id) {
  const fetch = vi.fn((url: URL) => {
    if (url.href !== `https://legis.senado.leg.br/dadosabertos/legislacao/${norm}.json`)
      throw new Error(`Unexpected URL: ${url.href}`);
    return Response.json({ DetalheDocumento: { documentos: { documento: record } } });
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

function text(result: Awaited<ReturnType<typeof runToolContract>>) {
  const [block] = result.content;
  expect(result.content).toHaveLength(1);
  if (block?.type !== 'text') throw new Error('Expected one text block');
  return block.text;
}

async function call(input: z.input<typeof tool.input>) {
  const result = await runToolContract(tool, input);
  expect(result.isError, text(result)).not.toBe(true);
  expect(JSON.parse(text(result))).toEqual(JSON.parse(JSON.stringify(result.structuredContent)));
  return tool.output.parse(result.structuredContent);
}

it('preserves whole-norm edges, unparsed source addresses and outgoing ownership in norm-only calls', async () => {
  network();
  const page = await call({ norm: id, direction: 'both', view: 'by_article', actions: [] });
  expect(page).toMatchObject({
    total: 8,
    unclassified_count: 1,
    notices: [],
    relations: [
      { direction: 'changes', act_id: '613730' },
      { kind: 'Relação exclusiva da fonte' },
      { kind: alteration, act_id: '30762959' },
    ],
    rows: expect.arrayContaining([
      {
        norm_id: '613730',
        address: 'Art. 26',
        acts: [{ relation: 0, items: [expect.objectContaining({ action: ordinary })] }],
      },
      {
        norm_id: id,
        address: null,
        acts: [{ items: [], relation: 1 }],
      },
      {
        norm_id: id,
        address: 'Arts. 26 a 28',
        acts: [
          expect.objectContaining({
            items: [
              {
                address: 'Arts. 26 a 28',
                senado_address: 'Arts. 26 a 28',
                action: ordinary,
                changes_text: true,
              },
            ],
          }),
        ],
      },
    ]),
  });
  expect(await call({ norm: id, actions: ['Acréscimo'] })).toMatchObject({ total: 0, rows: [] });
});

it('shares identical metadata across groups while keeping every distinct relation of an act', async () => {
  const edge = {
    ...fixture.vides.vide[0],
    itens: {
      item: [
        { dispositivo: 'Art. 1', comentario: ordinary },
        { dispositivo: 'Art. 2', comentario: ordinary },
      ],
    },
  };
  network({
    ...fixture,
    vides: {
      vide: [
        edge,
        { ...edge, nota: 'Texto.' },
        { ...edge, pagina: '12' },
        { ...edge, comentario: 'Declaração de Legislação Correlata' },
      ],
    },
  });
  const ungrouped = await call({ norm: id });
  expect(ungrouped).not.toHaveProperty('relations');
  const grouped = await call({ norm: id, view: 'by_article' });
  expect(grouped.relations).toMatchObject([
    { kind: alteration },
    { note: 'Texto.' },
    { publication: { page: '12' } },
    { kind: 'Declaração de Legislação Correlata' },
  ]);
  expect(grouped.rows).toHaveLength(2);
  for (const row of grouped.rows ?? []) {
    if (!('acts' in row)) throw new Error('Expected grouped rows.');
    expect(row.acts.map((a) => a.relation)).toEqual([0, 1, 2, 3]);
    for (const ref of row.acts) {
      expect(Object.keys(ref).sort()).toEqual(['items', 'relation']);
      const full = ungrouped.rows?.[ref.relation];
      if (!full || !('items' in full)) throw new Error('Missing relation.');
      const { items, ...metadata } = full;
      expect(grouped.relations?.[ref.relation]).toEqual(metadata);
      expect(ref.items).toEqual(items.filter((item) => item.address === row.address));
    }
  }
});

it('keeps omitted and empty history filters equivalent', async () => {
  network();
  const input = { norm: id, direction: 'both', limit: 1 } as const;
  const omitted = await call(input);
  const filters = { actions: [], relation_kinds: [], act_classes: [] };
  const empty = await call({ ...input, ...filters });
  expect(empty).toMatchObject({ total: omitted.total, rows: omitted.rows, filters });
  expect(empty.next_offset).toBe(1);
  expect(empty.page_token).toEqual(expect.any(String));
  expect(
    await call({ ...input, ...filters, offset: 1, page_token: empty.page_token }),
  ).toMatchObject({
    total: 3,
    next_offset: 2,
  });
});

it('includes enclosing evidence without assigning caput actions to a sibling', async () => {
  const caput = 'Art. 11, § 4, apenas o Caput  ';
  const sources = [
    'Art. 11',
    'Art. 11, caput',
    caput,
    'Art. 11, § 4, Inciso 1, alínea a, item 2',
    'Art. 11, § 4, Inciso 2',
    'Art. 11, § 3',
    'ADCT, Art. 11, § 4',
    'Arts. 10 a 11',
  ];
  network({
    ...fixture,
    vides: {
      vide: [
        {
          ...fixture.vides.vide[0],
          itens: { item: sources.map((dispositivo) => ({ dispositivo, comentario: ordinary })) },
        },
      ],
    },
  });
  const norm = `${id}, Art. 11, § 4`;
  expect(await call({ norm })).toMatchObject({
    rows: [
      {
        items: [
          { address: 'Art. 11', scope: 'enclosing' },
          { address: 'Art. 11, § 4º, caput', senado_address: caput },
          { address: 'Art. 11, § 4º, I, alínea a, item 2' },
          { address: 'Art. 11, § 4º, II' },
        ],
      },
    ],
    notices: [expect.stringContaining('unplaced')],
  });
  const input = { norm, view: 'by_article', limit: 1 } as const;
  const first = await call(input);
  expect(first).toMatchObject({
    total: 4,
    rows: [{ address: 'Art. 11', acts: [{ items: [{ scope: 'enclosing' }] }] }],
    next_offset: 1,
    truncated: true,
  });
  expect(await call({ ...input, offset: 1, page_token: first.page_token })).toMatchObject({
    rows: [{ address: 'Art. 11, § 4º, caput' }],
    next_offset: 2,
  });
  expect(await call({ ...input, offset: 4, page_token: first.page_token })).toMatchObject({
    total: 4,
    rows: [],
    truncated: false,
  });
  expect(await call({ norm: `${norm}, I, alínea a` })).toMatchObject({
    rows: [
      {
        items: [
          { address: 'Art. 11', scope: 'enclosing' },
          { address: 'Art. 11, § 4º, I, alínea a, item 2' },
        ],
      },
    ],
  });
  expect(await call({ norm: `${norm}, caput` })).toMatchObject({
    rows: [
      {
        items: [
          { address: 'Art. 11', scope: 'enclosing' },
          { address: 'Art. 11, § 4º, caput', senado_address: caput },
        ],
      },
    ],
  });
  expect(await call({ norm, actions: ['Supressão'] })).toMatchObject({ total: 0, rows: [] });
  await failure(
    { norm, direction: 'changes' },
    JsonRpcErrorCode.InvalidParams,
    'invalid_change_direction',
    'changed_by',
  );
});

it('normalizes a qualified outgoing MP provision under the affected act', async () => {
  const name = 'Medida Provisória nº 2.226 de 04/09/2001';
  const address = 'Art. 2, caput [Medida Provisória nº 2.226-0 de 04/09/2001]';
  network({
    ...fixture,
    edivs: {
      ediv: {
        codnormaAnterior: '559133',
        nomeNormaAnterior: name,
        comentario: alteration,
        itens: { item: { dispositivo: address, comentario: 'Revogação' } },
      },
    },
  });
  expect(await call({ norm: id, direction: 'changes', view: 'by_article' })).toMatchObject({
    total: 1,
    rows: [
      {
        norm_id: '559133',
        address: 'Art. 2º, caput',
        acts: [{ items: [{ senado_address: address }] }],
      },
    ],
  });
});

async function failure(
  input: z.input<typeof tool.input>,
  code: number,
  reason: string | undefined,
  hint: string,
) {
  const result = await runToolContract(tool, input);
  expect(result.isError, text(result)).toBe(true);
  expect(result.structuredContent).toMatchObject({
    error: { code, ...(reason && { data: { reason } }) },
  });
  expect(text(result)).toContain(hint);
  return result;
}

it('routes bare queries only to matching annex histories after every filter', async () => {
  const source = 'Anexo 1 Art. 337, § 3 ';
  const address = 'ANEXO 1, Art. 337, § 3º';
  network({
    ...fixture,
    vides: {
      vide: {
        ...fixture.vides.vide[0],
        itens: {
          item: [
            { dispositivo: source, comentario: ordinary },
            { dispositivo: 'Anexo 1 Art. 337, § 3, Inciso 2', comentario: ordinary },
            { dispositivo: 'Anexo 2 Art. 337, § 5', comentario: 'Revogação' },
            { dispositivo: 'Art. 337, § 5', comentario: ordinary },
            { dispositivo: 'Anexo 3', comentario: ordinary },
            { dispositivo: 'Anexo 2 Art. 645, § 1, apenas o Caput  ', comentario: ordinary },
            { dispositivo: 'Anexo 2 Art. 645, § 1, Inciso 2 ', comentario: ordinary },
          ],
        },
      },
    },
  });
  const norm = `${id}, Art. 337, § 3`;
  const selector = `${id}, ${address}`;
  const bare = await call({ norm });
  expect(bare).toMatchObject({ total: 0, notices: [expect.stringContaining(selector)] });
  expect(bare.notices?.join()).not.toMatch(/ANEXO [23]/);
  expect(await call({ norm, actions: [ordinary], offset: 5, limit: 201 })).toMatchObject({
    total: 0,
    rows: [],
    notices: [
      expect.stringContaining(selector),
      expect.stringContaining('outside annexes'),
      expect.stringContaining('maximum page size'),
    ],
  });
  const exclusions: z.input<typeof tool.input>[] = [
    { norm, actions: ['Revogação'] },
    { norm, act_classes: ['law'] },
    { norm, relation_kinds: ['Declaração de Alteração Permanente'] },
    { norm, date_from: '2018-12-28' },
    { norm, date_to: '2018-12-26' },
  ];
  for (const input of exclusions)
    expect((await call(input)).notices?.join()).not.toContain('ANEXO');
  expect(await call({ norm: selector })).toMatchObject({
    provision: address,
    notices: [],
    rows: [{ items: [{ address, senado_address: source }, { address: `${address}, II` }] }],
  });
  expect(await call({ norm: `${id}, Anexo 1 Art. 337`, view: 'by_article' })).toMatchObject({
    notices: [],
    rows: [
      { address, acts: [{ items: [{ senado_address: source }] }] },
      { address: `${address}, II` },
    ],
  });
  expect(await call({ norm: `Anexo 1 Art. 337, § 3, II do ${id}` })).toMatchObject({
    rows: [{ items: [{ scope: 'enclosing', address }, { address: `${address}, II` }] }],
  });
  expect(await call({ norm: `${id}, Art. 337, § 5` })).toMatchObject({
    rows: [{ items: [{ address: 'Art. 337, § 5º' }] }],
    notices: [expect.stringContaining('ANEXO 2, Art. 337, § 5º')],
  });
  expect(await call({ norm: `${id}, Art. 337, caput` })).toMatchObject({ total: 0, notices: [] });
  expect(await call({ norm: `${id}, Art. 337` })).toMatchObject({
    notices: [
      expect.stringContaining('ANEXO 1, Art. 337'),
      expect.stringContaining('ANEXO 2, Art. 337'),
    ],
  });
  expect(await call({ norm: `${id}, Texto principal, Art. 337` })).toMatchObject({
    total: 1,
    notices: [],
  });
  expect(await call({ norm: `${id}, Anexo 2 Art. 645, § 1, caput` })).toMatchObject({
    rows: [{ items: [{ address: 'ANEXO 2, Art. 645, § 1º, caput' }] }],
  });
  expect(await call({ norm: `${id}, Anexo 2`, view: 'by_article' })).toMatchObject({
    total: 3,
    notices: [],
  });
});

it('scopes incoming changes by component and namespace before grouping and classification', async () => {
  network();
  const article = await call({ norm: `${id}, art. 26`, view: 'by_article' });
  expect(article).toMatchObject({
    provision: 'Art. 26',
    total: 1,
    unclassified_count: 0,
    rows: [
      {
        norm_id: id,
        address: 'Art. 26, § 1º, II',
        acts: [
          { items: [{ address: 'Art. 26, § 1º, II', senado_address: 'Art. 26, § 1, Inciso 2' }] },
        ],
      },
    ],
    notices: [
      expect.stringMatching(/whole-norm.*unplaced/i),
      expect.stringContaining(`${id}, ANEXO I, Art. 26`),
    ],
  });
  expect(await call({ norm: `${id}, art. 55` })).toMatchObject({
    provision: 'Art. 55',
    rows: [{ items: [{ address: 'Art. 55', action: 'Revogação' }] }],
  });
  expect(await call({ norm: `${id}, art. 26 do ADCT` })).toMatchObject({
    provision: 'ADCT, Art. 26',
    rows: [{ items: [{ address: 'ADCT, Art. 26', action: 'Revogação vetada' }] }],
  });
  expect(await call({ norm: `${id}, Anexo I` })).toMatchObject({
    provision: 'Anexo I',
    rows: [{ items: [{ address: 'ANEXO I, Art. 26', action: 'Ação exclusiva da fonte' }] }],
  });
  expect(await call({ norm: `${id}, art. 99` })).toMatchObject({
    provision: 'Art. 99',
    rows: [],
    total: 0,
    unclassified_count: 0,
  });
});

/** Senado detail for the Código Penal, trimmed to the acts that inserted Arts. 359-L to 359-N. */
const insertionVides = [
  {
    codnormaposterior: '34803754',
    datAssinatura: '01/09/2021',
    nomeNormaPosterior: 'Lei nº 14.197 de 01/09/2021',
    comentario: 'Declaração de Alteração Permanente',
    itens: {
      item: [
        { dispositivo: 'Art. 359-L, caput ', comentario: 'Acréscimo' },
        { dispositivo: 'Art. 359-L, Pena  ', comentario: 'Acréscimo' },
        { dispositivo: 'Art. 359-M, caput ', comentario: 'Acréscimo' },
        { dispositivo: 'Art. 359-M, Pena  ', comentario: 'Acréscimo' },
        { dispositivo: 'Art. 359-N, caput ', comentario: 'Acréscimo' },
        { dispositivo: 'Art. 359-N, Pena  ', comentario: 'Acréscimo' },
      ],
    },
  },
  {
    codnormaposterior: '43271992',
    datAssinatura: '08/05/2026',
    nomeNormaPosterior: 'Lei nº 15.402 de 08/05/2026',
    comentario: 'Declaração de Alteração Permanente',
    itens: {
      item: [
        { dispositivo: 'Art. 359-M-A, caput ', comentario: 'Acréscimo' },
        { dispositivo: 'Art. 359-M-B, caput ', comentario: 'Acréscimo' },
      ],
    },
  },
];
const codigoPenal = (vides: typeof insertionVides) => ({
  id: '527942',
  identificacao: {
    tipo: 'DEL',
    descricao: 'Decreto-Lei',
    numero: '2848',
    norma: 'DEL-2848-1940-12-07',
    normaNome: 'Decreto-Lei nº 2.848 de 07/12/1940',
    dataassinatura: '07/12/1940',
  },
  vides: { vide: vides },
});

it.each([
  ['in source order', insertionVides],
  [
    'reversed',
    insertionVides
      .map((vide) => ({ ...vide, itens: { item: [...vide.itens.item].reverse() } }))
      .reverse(),
  ],
])('places chained article insertions under their own articles %s', async (_order, vides) => {
  network(codigoPenal(vides), '527942');
  expect(await call({ norm: '527942, Art. 359-M-A' })).toMatchObject({
    norm_id: '527942',
    provision: 'Art. 359-M-A',
    total: 1,
    rows: [
      {
        act_id: '43271992',
        act_name: 'Lei nº 15.402 de 08/05/2026',
        items: [{ address: 'Art. 359-M-A, caput', action: 'Acréscimo' }],
      },
    ],
  });
  expect(await call({ norm: '527942, Art. 359-M', view: 'by_article' })).toMatchObject({
    provision: 'Art. 359-M',
    total: 2,
    relations: [{ act_id: '34803754' }],
    rows: [
      { address: 'Art. 359-M, caput', acts: [{ relation: 0 }] },
      {
        address: 'Art. 359-M, pena',
        acts: [{ relation: 0, items: [{ senado_address: 'Art. 359-M, Pena  ' }] }],
      },
    ],
  });
});

/** Código Penal detail (Senado 527942, trimmed): the acts recorded against Art. 180. */
const receptacaoVides = [
  {
    codnormaposterior: '43212112',
    datAssinatura: '30/04/2026',
    nomeNormaPosterior: 'Lei nº 15.397 de 30/04/2026',
    comentario: 'Declaração de Alteração Permanente',
    itens: {
      item: [
        { dispositivo: 'Art. 171, § 5, apenas o Caput  ', comentario: 'Revogação' },
        { dispositivo: 'Art. 180, Pena/Penalidade  ', comentario: 'Alteração' },
        { dispositivo: 'Art. 180-A, caput ', comentario: 'Alteração' },
        { dispositivo: 'Art. 180-A, Pena/Penalidade  ', comentario: 'Alteração' },
      ],
    },
  },
  {
    codnormaposterior: '42931693',
    datAssinatura: '24/03/2026',
    nomeNormaPosterior: 'Lei nº 15.358 de 24/03/2026',
    comentario: 'Declaração de Alteração Permanente',
    itens: {
      item: [
        { dispositivo: 'Art. 180, § 5 ', comentario: 'Revogação' },
        { dispositivo: 'Art. 180, § 8 ', comentario: 'Acréscimo' },
      ],
    },
  },
  {
    codnormaposterior: '551302',
    datAssinatura: '24/12/1996',
    nomeNormaPosterior: 'Lei nº 9.426 de 24/12/1996',
    comentario: 'Declaração de Alteração Permanente',
    itens: {
      item: [
        { dispositivo: 'Art. 180 ', comentario: 'Alteração' },
        { dispositivo: 'Art. 180, § 5 ', comentario: 'Alteração' },
      ],
    },
  },
];
const reversedVides = (vides: typeof insertionVides) =>
  vides.map((vide) => ({ ...vide, itens: { item: [...vide.itens.item].reverse() } })).reverse();
const penalty = {
  address: 'Art. 180, pena',
  senado_address: 'Art. 180, Pena/Penalidade  ',
  action: 'Alteração',
  changes_text: true,
};

it.each([
  ['in source order', receptacaoVides],
  ['reversed', reversedVides(receptacaoVides)],
])('places a penalty line under its article and caput only %s', async (_order, vides) => {
  network(codigoPenal(vides), '527942');
  const scoped = await call({ norm: '527942, Art. 180' });
  expect(scoped).toMatchObject({ provision: 'Art. 180', total: 3, notices: [] });
  expect(
    scoped.rows?.map((row) => [
      'act_id' in row && row.act_id,
      'items' in row && row.items.map((item) => item.address).toSorted(),
    ]),
  ).toEqual([
    ['43212112', ['Art. 180, pena']],
    ['42931693', ['Art. 180, § 5º', 'Art. 180, § 8º']],
    ['551302', ['Art. 180', 'Art. 180, § 5º']],
  ]);
  expect(scoped.rows?.[0]).toMatchObject({ items: [penalty] });
  const byArticle = await call({ norm: '527942, Art. 180', view: 'by_article' });
  expect(byArticle.rows?.map((row) => 'address' in row && row.address)).toEqual([
    'Art. 180',
    'Art. 180, § 5º',
    'Art. 180, § 8º',
    'Art. 180, pena',
  ]);
  expect(byArticle.relations?.[2]).toMatchObject({ act_id: '43212112' });
  expect(byArticle.rows?.at(-1)).toMatchObject({
    norm_id: '527942',
    acts: [{ relation: 2, items: [penalty] }],
  });
  expect(await call({ norm: '527942, Art. 180, caput' })).toMatchObject({
    total: 2,
    rows: [
      { act_id: '43212112', items: [penalty] },
      { act_id: '551302', items: [{ address: 'Art. 180', scope: 'enclosing' }] },
    ],
  });
  expect(await call({ norm: '527942, Art. 180, § 5º' })).toMatchObject({
    total: 2,
    rows: [{ act_id: '42931693' }, { act_id: '551302' }],
  });
});

/** Constituição Federal detail (Senado 579494, trimmed): EC 131/2023 on Art. 12, § 4º. */
const ec131 = {
  codnormaposterior: '37686067',
  datAssinatura: '03/10/2023',
  nomeNormaPosterior: 'Emenda Constitucional nº 131 de 03/10/2023',
  comentario: 'Declaração de Alteração Permanente',
  itens: {
    item: [
      { dispositivo: 'Art. 12, § 4, Inciso 1 ', comentario: 'Alteração' },
      { dispositivo: 'Art. 12, § 4, Inciso 2, apenas o Caput  ', comentario: 'Alteração' },
      { dispositivo: 'Art. 12, § 4, Inciso 2, Alínea a ', comentario: 'Revogação' },
      { dispositivo: 'Art. 12, § 4, Inciso 2, Alínea b ', comentario: 'Revogação' },
      { dispositivo: 'Art. 12, § 5 ', comentario: 'Acréscimo' },
    ],
  },
};
const constitution = (vides: (typeof ec131)[]) => ({
  id: '579494',
  identificacao: {
    tipo: 'CON-v',
    descricao: 'Constituição Federal Vigente',
    norma: 'CON-1988-10-05',
    normaNome: 'Constituição da República Federativa do Brasil',
    dataassinatura: '05/10/1988',
  },
  vides: { vide: vides },
});
const incisoCaput = {
  address: 'Art. 12, § 4º, II, caput',
  senado_address: 'Art. 12, § 4, Inciso 2, apenas o Caput  ',
  action: 'Alteração',
  changes_text: true,
};

it.each([
  ['in source order', [ec131]],
  ['reversed', reversedVides([ec131])],
])('keeps the caput-only amendment of an inciso with its owner %s', async (_order, vides) => {
  network(constitution(vides), '579494');
  const norm = '579494, Art. 12, § 4º, II';
  const scoped = await call({ norm });
  expect(scoped).toMatchObject({ total: 1, notices: [], rows: [{ act_id: '37686067' }] });
  const [row] = scoped.rows ?? [];
  expect(row && 'items' in row && row.items.map((item) => item.address).toSorted()).toEqual([
    'Art. 12, § 4º, II, alínea a',
    'Art. 12, § 4º, II, alínea b',
    'Art. 12, § 4º, II, caput',
  ]);
  expect(row).toMatchObject({ items: expect.arrayContaining([incisoCaput]) });
  expect(await call({ norm, view: 'by_article' })).toMatchObject({
    total: 3,
    rows: [
      { address: 'Art. 12, § 4º, II, alínea a' },
      { address: 'Art. 12, § 4º, II, alínea b' },
      { address: 'Art. 12, § 4º, II, caput', acts: [{ items: [incisoCaput] }] },
    ],
  });
  expect(await call({ norm: `${norm}, caput` })).toMatchObject({
    total: 1,
    rows: [{ items: [incisoCaput] }],
  });
  expect(await call({ norm: `${norm}, alínea a` })).toMatchObject({
    rows: [{ items: [{ address: 'Art. 12, § 4º, II, alínea a', action: 'Revogação' }] }],
  });
});

it('validates folded labels independently and preserves exact source spellings', async () => {
  const fetch = network();
  expect(
    await call({
      norm: id,
      actions: ['REVOGACAO'],
      relation_kinds: ['declaracao de alteracao provisoria'],
    }),
  ).toMatchObject({
    total: 1,
    rows: [{ kind: alteration, items: [{ action: 'Revogação' }] }],
  });
  for (const action of ['Revogação Vetada', 'Revogação vetada', 'Ação exclusiva da fonte']) {
    expect(await call({ norm: id, actions: [action] })).toMatchObject({
      rows: [{ items: [{ action }] }],
    });
  }
  expect(await call({ norm: id, relation_kinds: ['Relação exclusiva da fonte'] })).toMatchObject({
    rows: [{ kind: 'Relação exclusiva da fonte' }],
  });
  const unknown = await failure(
    { norm: id, actions: ['Revogação', 'inventado'] },
    JsonRpcErrorCode.InvalidParams,
    'invalid_change_action',
    'brlaw_list_reference',
  );
  expect(unknown.structuredContent).toMatchObject({
    error: { data: { recovery: { hint: expect.stringContaining('actions') } } },
  });
  const collision = await failure(
    { norm: id, actions: ['REVOGACAO VETADA'] },
    JsonRpcErrorCode.InvalidParams,
    'invalid_change_action',
    'Revogação Vetada',
  );
  expect(text(collision)).toContain('Revogação vetada');
  const relation = await failure(
    { norm: id, relation_kinds: ['inventado'] },
    JsonRpcErrorCode.InvalidParams,
    'invalid_relation_kind',
    'brlaw_list_reference',
  );
  expect(relation.structuredContent).toMatchObject({
    error: { data: { recovery: { hint: expect.stringContaining('relations') } } },
  });
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('reports source variants that collide with a folded reference label', async () => {
  const [act] = fixture.vides.vide;
  network({
    ...fixture,
    vides: {
      vide: {
        ...act,
        itens: {
          item: [
            { dispositivo: 'Art. 55', comentario: 'Revogação' },
            { dispositivo: 'Art. 56', comentario: 'REVOGAÇÃO' },
          ],
        },
      },
    },
  });
  const result = await failure(
    { norm: id, actions: ['revogacao'] },
    JsonRpcErrorCode.InvalidParams,
    'invalid_change_action',
    'Revogação',
  );
  expect(text(result)).toContain('REVOGAÇÃO');
  expect(await call({ norm: id, actions: ['REVOGAÇÃO'] })).toMatchObject({
    rows: [{ items: [{ address: 'Art. 56', action: 'REVOGAÇÃO' }] }],
  });
});

it('keeps numbered incisos and items distinct in scope and grouping', async () => {
  const [act] = fixture.vides.vide;
  network({
    ...fixture,
    vides: {
      vide: {
        ...act,
        itens: {
          item: [
            { dispositivo: 'Art. 26, Inciso 4000, Alínea a', comentario: ordinary },
            { dispositivo: 'Art. 26, item 4000', comentario: ordinary },
          ],
        },
      },
    },
  });
  expect(await call({ norm: `${id}, Art. 26, Inciso 4000, alínea a` })).toMatchObject({
    provision: 'Art. 26, Inciso 4000, alínea a',
    total: 1,
    rows: [{ items: [{ senado_address: 'Art. 26, Inciso 4000, Alínea a' }] }],
  });
  expect(await call({ norm: id, view: 'by_article' })).toMatchObject({
    total: 2,
    rows: [{ address: 'Art. 26, Inciso 4000, alínea a' }, { address: 'Art. 26, item 4000' }],
  });
});

it('rejects scoped outgoing directions and invalid page inputs', async () => {
  const fetch = vi.fn(() => new Response(null, { status: 400 }));
  vi.stubGlobal('fetch', fetch);
  for (const direction of ['changes', 'both'] as const) {
    await failure(
      { norm: `${id}, art. 55`, direction },
      JsonRpcErrorCode.InvalidParams,
      'invalid_change_direction',
      'changed_by',
    );
  }
  expect(fetch).not.toHaveBeenCalled();
  await failure({ norm: id, limit: 0 }, JsonRpcErrorCode.InvalidParams, undefined, 'limit');
});

it('accepts padded labels while retaining exact precedence and typed errors for blanks', async () => {
  network();
  expect(
    await call({
      norm: id,
      actions: [' Revogação Vetada '],
      relation_kinds: [' declaracao de alteracao provisoria '],
    }),
  ).toMatchObject({
    total: 1,
    rows: [{ kind: alteration, items: [{ action: 'Revogação Vetada' }] }],
  });
  await failure(
    { norm: id, actions: [' '] },
    JsonRpcErrorCode.InvalidParams,
    'invalid_change_action',
    'brlaw_list_reference',
  );
});

it('explains no-match filters alongside scoped and cap notices', async () => {
  network();
  expect(
    await call({
      norm: `${id}, Art. 99`,
      relation_kinds: [alteration],
      limit: 201,
    }),
  ).toMatchObject({
    total: 0,
    rows: [],
    limit: 200,
    notices: expect.arrayContaining([
      expect.stringMatching(/whole-norm.*unplaced/i),
      expect.stringMatching(/broaden or remove/i),
      expect.stringMatching(/maximum page size/i),
    ]),
  });
});

it('binds continuation to scope even when a narrower provision selects the same rows', async () => {
  const [act] = fixture.vides.vide;
  network({
    ...fixture,
    vides: {
      vide: {
        ...act,
        itens: {
          item: Array.from({ length: 201 }, (_, index) => ({
            dispositivo: `Art. 26, § 1, Inciso ${index + 1}`,
            comentario: ordinary,
          })),
        },
      },
    },
  });
  const input = { norm: `${id}, Art. 26`, view: 'by_article', limit: 250 } as const;
  const page = await call(input);
  expect(page).toMatchObject({
    provision: 'Art. 26',
    total: 201,
    limit: 200,
    next_offset: 200,
    page_token: expect.any(String),
  });
  expect(page.rows).toHaveLength(200);
  expect(page.relations).toMatchObject([{ act_id: '30762959' }]);
  const next = { ...input, offset: 200, page_token: page.page_token };
  expect(await call(next)).toMatchObject({
    rows: [{ address: 'Art. 26, § 1º, CCI', acts: [{ relation: 0 }] }],
    relations: [{ act_id: '30762959' }],
    truncated: false,
  });
  expect(await call({ ...next, offset: 203 })).toMatchObject({
    total: 201,
    rows: [],
    relations: [],
    truncated: false,
    notices: [expect.stringMatching(/maximum page size/i)],
  });
  await failure(
    { ...next, norm: `${id}, Art. 26, § 1` },
    JsonRpcErrorCode.Conflict,
    'page_changed',
    'Restart at offset 0',
  );
});
