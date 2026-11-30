/** @file src/services/senado/norm-record.ts — Normalization of the list and detail envelopes. */
import { z } from 'zod';
import { collection, dateSigned, decode, digits, nonblank, optional } from './decode.js';
import { disps, edivs, normalizePublication, publications, vides } from './norm-metadata.js';
import { mergeProvisionReferences } from './provision-refs.js';
import { invalidResponse } from './request.js';
import type { NormRecord, NormSummary } from './types.js';

const stfTypes = new Set(['ADCon', 'ADI', 'ADO', 'ADPF']);
const identity = z.object({
  tipo: optional(nonblank),
  descricao: nonblank,
  numero: optional(digits),
  sequencia: optional(digits),
  norma: nonblank,
  normaNome: nonblank,
  dataassinatura: dateSigned,
  anoassinatura: optional(z.string().regex(/^\d{4}$/u)),
  apelido: optional(nonblank),
});

export function normalizeNumber(number: string): string {
  return number.replaceAll('.', '').replace(/^0+(?=\d)/u, '');
}

function normalizeNicknames(source: string | undefined, normKey: string): string[] {
  const parts = source?.split(',').map((part) => part.trim()) ?? [];
  if (parts[0] === normKey) parts.shift();
  const aliases = new Set<string>();
  for (const alias of parts) {
    if (!alias) continue;
    aliases.add(alias);
    for (const match of alias.matchAll(/\(([\p{Lu}][\p{Lu}\d-]+)\)/gu)) {
      if (match[1]) aliases.add(match[1]);
    }
  }
  return [...aliases];
}

function summary(
  row: z.infer<typeof identity>,
  id: string,
  ementa: string | undefined,
): NormSummary {
  return {
    id,
    type_name: row.descricao,
    date_signed: row.dataassinatura,
    name: row.normaNome,
    nicknames: normalizeNicknames(row.apelido, row.norma),
    stf_ruling: row.tipo !== undefined && stfTypes.has(row.tipo),
    ...(row.tipo !== undefined && { type: row.tipo }),
    ...(ementa !== undefined && { ementa }),
    ...(row.numero !== undefined && { number: normalizeNumber(row.numero) }),
    ...(row.sequencia !== undefined && { sequence: normalizeNumber(row.sequencia) }),
  };
}

const summaryRow = identity
  .extend({ id: digits, ementa: optional(nonblank) })
  .transform((row, ctx) => {
    if (!row.anoassinatura || row.anoassinatura !== row.dataassinatura.slice(0, 4)) {
      ctx.addIssue({ code: 'custom', message: 'Invalid signature year.' });
      return z.NEVER;
    }
    return summary(row, row.id, row.ementa);
  });
const listEnvelope = z.object({
  ListaDocumento: z.object({ documentos: collection('documento', summaryRow) }),
});

const detailRow = z.object({
  id: digits,
  identificacao: identity.extend({ urlDocumento: optional(z.url({ protocol: /^https?$/u })) }),
  ementa: optional(nonblank),
  observacao: optional(nonblank),
  indexacao: collection('frase', nonblank),
  classes: collection('classe', nonblank),
  catalogo: collection('frase', nonblank),
  dataAtualizacao: optional(z.iso.datetime({ offset: true })),
  publicacoes: publications,
  vides,
  edivs,
  disps,
});
const detailEnvelope = z.object({
  DetalheDocumento: z.object({ documentos: collection('documento', detailRow) }),
});

/** A repeated ID may occur in lists, but each occurrence must describe the same normalized record. */
export function deduplicate<T extends NormSummary>(rows: T[]): T[] {
  const unique = new Map<string, T>();
  for (const row of rows) {
    const existing = unique.get(row.id);
    if (!existing) unique.set(row.id, row);
    else if (JSON.stringify(existing) !== JSON.stringify(row)) throw invalidResponse('senado');
  }
  return [...unique.values()];
}

export function decodeList(json: unknown): NormSummary[] {
  return deduplicate(decode(listEnvelope, json).ListaDocumento.documentos);
}

export function decodeDetail(json: unknown, observedAt: string): NormRecord[] {
  const rows = decode(detailEnvelope, json).DetalheDocumento.documentos;
  return deduplicate(
    rows.map((row): NormRecord => {
      const url = row.identificacao.urlDocumento;
      const urn = url && new URL(url).searchParams.get('urn');
      return {
        ...summary(row.identificacao, row.id, row.ementa),
        ...(url && { url }),
        ...(urn && { urn }),
        ...(row.observacao && { observacao: row.observacao }),
        ...(row.dataAtualizacao && { record_updated_at: row.dataAtualizacao }),
        indexacao: row.indexacao,
        classes: row.classes,
        catalogo: row.catalogo,
        publications: row.publicacoes.map((publication) =>
          normalizePublication(publication, row.id),
        ),
        relations: [
          ...mergeProvisionReferences(row.vides, row.disps, row.identificacao.normaNome),
          ...row.edivs,
        ],
        provision_references: row.disps,
        observed_at: observedAt,
      };
    }),
  );
}
