/** @file tests/services/senado/provision-refs.test.ts — Reconciles Senado's two relation collections. */
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, expect, it, vi } from 'vitest';
import { getChanges } from '@/mcp-server/tools/definitions/get-changes.tool.js';
import { mergeProvisionReferences } from '@/services/senado/provision-refs.js';

const title = 'Lei nº 13.709 de 14/08/2018';
const permanent = 'Declaração de Alteração Permanente';
const other = 'Declaração de Legislação Correlata';
const existingTitle = 'Lei nº 13.853 de 08/07/2019';
const datedTitle = 'Lei nº 14.001 de 23/05/2020';

function provision(id: string, label: string, refs: object | object[]) {
  return { codItemDocumento: id, nomeDispositivo: `${label} [${title}]`, refs: { ref: refs } };
}

function ref(id: string, name: string, action: string, note?: string, kind = permanent) {
  return {
    codNormaPosterior: id,
    dispositivo: name,
    comentario: `${action} (${kind})`,
    ...(note && { nota: note }),
  };
}

afterEach(() => vi.unstubAllGlobals());

it.each([
  [
    'Medida Provisória nº 2.226 de 04/09/2001',
    [
      ['2.226-0 de 04/09/2001', true],
      ['2.226-1 de 04/09/2001', false],
      ['2.226-0 de 03/09/2001', false],
      ['2.220-0 de 04/09/2001', false],
    ],
  ],
  [
    'Medida Provisória nº 2.226-1 de 04/09/2001',
    [
      ['2226-1 de 04/09/2001', true],
      ['2.226-0 de 04/09/2001', false],
      ['2.226 de 04/09/2001', false],
    ],
  ],
] as const)('matches only the equivalent MP identity for %s', (normName, qualifiers) => {
  const references = qualifiers.map(([qualifier], i) => ({
    provision_id: String(i),
    dispositivo: `Art. 2, caput [Medida Provisória nº ${qualifier}]`,
    act_id: '17728053',
    act_name: 'Lei nº 13.467 de 13/07/2017',
    action: 'Revogação',
  }));
  const [relation] = mergeProvisionReferences([], references, normName);
  expect(relation?.items).toEqual(
    references.map(({ dispositivo }, i) =>
      qualifiers[i]?.[1]
        ? { dispositivo: 'Art. 2, caput', source_address: dispositivo, action: 'Revogação' }
        : { dispositivo, action: 'Revogação' },
    ),
  );
  expect(mergeProvisionReferences([], [...references, ...references], normName)).toEqual([
    relation,
  ]);
});

it('adds missing provisions and reference-only acts once, preserving raw labels and known dates on both surfaces', async () => {
  const fixture = {
    id: '91287',
    identificacao: {
      tipo: 'LEI-n',
      descricao: 'Lei Numerada',
      numero: '13709',
      norma: 'LEI-13709-2018-08-14',
      normaNome: title,
      dataassinatura: '14/08/2018',
    },
    vides: {
      vide: [
        {
          codnormaposterior: '31172769',
          nomeNormaPosterior: existingTitle,
          datAssinatura: '08/07/2019',
          datapub: '09/07/2019',
          comentario: permanent,
          nota: 'Nota da relação',
          nomePub: 'Publicação Original',
          itens: { item: { dispositivo: 'Art. 26, § 1º, II', comentario: 'Alteração' } },
        },
        {
          codnormaposterior: '31172769',
          nomeNormaPosterior: existingTitle,
          comentario: other,
          datAssinatura: '08/07/2019',
        },
      ],
    },
    edivs: {
      ediv: {
        codnormaAnterior: '30000001',
        nomeNormaAnterior: datedTitle,
        comentario: permanent,
      },
    },
    disps: {
      disp: [
        provision('9', 'Art. 26, § 1, Inciso 2', ref('31172769', existingTitle, 'Alteração')),
        provision('10', 'Art. 26, § 1, Inciso 3', [
          ref('31172769', existingTitle, 'Acréscimo', 'Nota do dispositivo'),
          ref('31172769', existingTitle, 'Acréscimo', 'Nota do dispositivo'),
          ref('30000001', datedTitle, 'Alteração'),
        ]),
        provision('11', 'Art. 26, § 1º, IV', ref('30000001', datedTitle, 'Alteração')),
        provision(
          '12',
          'Ementa',
          ref('30000002', 'Ato sem data', 'Dispositivo Correlato', undefined, other),
        ),
      ],
    },
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: URL) => {
      expect(url.pathname).toBe('/dadosabertos/legislacao/91287.json');
      return Response.json({ DetalheDocumento: { documentos: { documento: fixture } } });
    }),
  );
  const result = await runToolContract(getChanges, {
    norm: fixture.id,
    direction: 'both',
    limit: 20,
  });
  expect(result.isError).not.toBe(true);
  expect(result.structuredContent).toMatchObject({
    total: 5,
    rows: expect.arrayContaining([
      {
        act_id: '31172769',
        act_name: existingTitle,
        direction: 'changed_by',
        kind: permanent,
        date_signed: '2019-07-08',
        date_published: '2019-07-09',
        note: 'Nota da relação',
        publication: { name: 'Publicação Original' },
        act_class: 'law',
        items: [
          {
            address: 'Art. 26, § 1º, II',
            senado_address: 'Art. 26, § 1º, II',
            action: 'Alteração',
            changes_text: true,
          },
          {
            address: 'Art. 26, § 1º, III',
            senado_address: `Art. 26, § 1, Inciso 3 [${title}]`,
            action: 'Acréscimo',
            note: 'Nota do dispositivo',
            changes_text: true,
          },
        ],
      },
      expect.objectContaining({
        act_id: '30000001',
        act_name: datedTitle,
        direction: 'changed_by',
        kind: permanent,
        date_signed: '2020-05-23',
        items: [
          expect.objectContaining({ address: 'Art. 26, § 1º, III', action: 'Alteração' }),
          expect.objectContaining({ address: 'Art. 26, § 1º, IV', action: 'Alteração' }),
        ],
      }),
      expect.objectContaining({ act_id: '30000001', direction: 'changes', items: [] }),
      expect.objectContaining({ act_id: '31172769', kind: other, items: [] }),
      expect.objectContaining({
        act_id: '30000002',
        direction: 'changed_by',
        items: [
          expect.objectContaining({
            address: `Ementa [${title}]`,
            action: 'Dispositivo Correlato',
            changes_text: false,
          }),
        ],
      }),
    ]),
  });
  const shape = getChanges.output.parse(result.structuredContent);
  const undated = shape.rows?.find((row) => 'act_id' in row && row.act_id === '30000002');
  expect(undated).not.toHaveProperty('date_signed');
  expect(undated).not.toHaveProperty('date_published');
  const [content] = result.content;
  if (content?.type !== 'text') throw new Error('Expected JSON text content.');
  expect(JSON.parse(content.text)).toEqual(JSON.parse(JSON.stringify(result.structuredContent)));

  const filter = { norm: fixture.id, view: 'by_article' as const, actions: ['Acréscimo'] };
  const grouped = await runToolContract(getChanges, { ...filter, limit: 201 });
  expect(grouped.structuredContent).toMatchObject({
    total: 1,
    limit: 200,
    rows: [
      {
        address: 'Art. 26, § 1º, III',
        acts: [expect.objectContaining({ act_id: '31172769' })],
      },
    ],
  });
  const empty = await runToolContract(getChanges, { ...filter, offset: 1 });
  expect(empty.structuredContent).toMatchObject({ total: 1, offset: 1, rows: [] });
  for (const page of [grouped, empty]) {
    const [block] = page.content;
    if (block?.type !== 'text') throw new Error('Expected JSON text content.');
    expect(JSON.parse(block.text)).toEqual(JSON.parse(JSON.stringify(page.structuredContent)));
  }
});
