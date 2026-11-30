/** @file src/services/senado/norm-metadata.ts — Senado publication and legislative relation decoding. */
import { z } from 'zod';
import { collection, dateSigned, digits, nonblank, optional } from './decode.js';
import type { ProvisionReference, Publication, RawRelation, RelationItem } from './types.js';

const text = optional(nonblank);
const date = optional(dateSigned);
const id = optional(digits);
const timestamp = optional(z.iso.datetime({ offset: true }));
const officialUrl = z.preprocess((value) => {
  if (typeof value !== 'string' || !/^https?:\/\//iu.test(value.trim())) return;
  const url = URL.parse(value.trim());
  return url && !url.username && !url.password ? url.href : undefined;
}, z.string().optional());

/** Publication portal URL using validated numeric record and binary identifiers. */
export function publicationUrl(normId: string, binaryId: string): string {
  return `https://legis.senado.leg.br/norma/${normId}/publicacao/${binaryId}`;
}

export const publications = collection(
  'publicacao',
  z.object({
    id: digits,
    idBinario: id,
    tipo: nonblank,
    dispositivo: nonblank,
    temTexto: optional(z.enum(['S', 'N'])),
    siglaFonte: text,
    fonte: text,
    data: date,
    pagina: text,
    coluna: text,
    urlPubOficial: officialUrl,
    dataAtualizacao: timestamp,
    mime: text,
  }),
);

/** Preserve the publication record separately from its HTML binary and official source. */
export function normalizePublication(
  row: z.infer<typeof publications>[number],
  normId: string,
): Publication {
  const binaryId = row.idBinario;
  const hasText = row.temTexto === 'S' && binaryId !== undefined;
  const language =
    row.tipo === 'ATMVATRA'
      ? /\[Inglês\]/iu.test(row.dispositivo)
        ? 'en'
        : /\[Francês\]/iu.test(row.dispositivo)
          ? 'fr'
          : undefined
      : undefined;
  return {
    publication_id: row.id,
    kind: row.tipo,
    description: row.dispositivo,
    has_text: hasText,
    ...(binaryId !== undefined && { binary_id: binaryId }),
    ...(hasText && { html_url: publicationUrl(normId, binaryId) }),
    ...(language && { language }),
    ...(row.fonte && { publisher: row.fonte }),
    ...(row.siglaFonte && { publisher_code: row.siglaFonte }),
    ...(row.data && { date: row.data }),
    ...(row.pagina && { page: row.pagina }),
    ...(row.coluna && { column: row.coluna }),
    ...(row.urlPubOficial && { official_url: row.urlPubOficial }),
    ...(row.dataAtualizacao && { record_updated_at: row.dataAtualizacao }),
    ...(row.mime && { mime: row.mime }),
  };
}

const relationItem = z
  .object({
    dispositivo: nonblank,
    comentario: nonblank,
    nota: text,
  })
  .transform(
    ({ dispositivo, comentario, nota }): RelationItem => ({
      dispositivo,
      action: comentario,
      ...(nota && { note: nota }),
    }),
  );

const relationMetadata = z.object({
  datAssinatura: date,
  datapub: date,
  comentario: nonblank,
  nota: text,
  itens: collection('item', relationItem),
  edicao: id,
  tipoEdicao: text,
  nomePub: text,
  pagina: text,
  coluna: text,
  urlPubOficial: officialUrl,
  docComplementar: id,
  nomeDocComplementar: text,
});

function relation(
  row: z.infer<typeof relationMetadata>,
  direction: RawRelation['direction'],
  actId: string,
  actName: string,
): RawRelation {
  const publication = {
    ...(row.edicao && { id: row.edicao }),
    ...(row.tipoEdicao && { kind_code: row.tipoEdicao }),
    ...(row.nomePub && { name: row.nomePub }),
    ...(row.pagina && { page: row.pagina }),
    ...(row.coluna && { column: row.coluna }),
    ...(row.urlPubOficial && { official_url: row.urlPubOficial }),
  };
  return {
    direction,
    act_id: actId,
    act_name: actName,
    kind: row.comentario,
    items: row.itens,
    ...(row.datAssinatura && { date_signed: row.datAssinatura }),
    ...(row.datapub && { date_published: row.datapub }),
    ...(row.nota && { note: row.nota }),
    ...(Object.keys(publication).length > 0 && { publication }),
    ...(row.docComplementar && {
      complementary_act: {
        id: row.docComplementar,
        ...(row.nomeDocComplementar && { name: row.nomeDocComplementar }),
      },
    }),
  };
}

export const vides = collection(
  'vide',
  relationMetadata
    .extend({
      codnormaposterior: digits,
      nomeNormaPosterior: nonblank,
    })
    .transform((row) => relation(row, 'changed_by', row.codnormaposterior, row.nomeNormaPosterior)),
);

export const edivs = collection(
  'ediv',
  relationMetadata
    .extend({
      codnormaAnterior: digits,
      nomeNormaAnterior: nonblank,
    })
    .transform((row) => relation(row, 'changes', row.codnormaAnterior, row.nomeNormaAnterior)),
);

export const disps = collection(
  'disp',
  z.object({
    codItemDocumento: digits,
    nomeDispositivo: nonblank,
    refs: collection(
      'ref',
      z.object({
        codNormaPosterior: digits,
        dispositivo: nonblank,
        comentario: nonblank,
        nota: text,
      }),
    ),
  }),
).transform((rows): ProvisionReference[] =>
  rows.flatMap((row) =>
    row.refs.map((reference) => ({
      provision_id: row.codItemDocumento,
      dispositivo: row.nomeDispositivo,
      act_id: reference.codNormaPosterior,
      act_name: reference.dispositivo,
      action: reference.comentario,
      ...(reference.nota && { note: reference.nota }),
    })),
  ),
);
