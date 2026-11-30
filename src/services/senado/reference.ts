/** @file src/services/senado/reference.ts — Bundled and live Senado reference vocabularies. */
import { z } from 'zod';
import { collection, decode, digits, nonblank, optional, parseJson } from './decode.js';
import { referenceBundle } from './reference-bundle.js';
import { invalidResponse, request } from './request.js';

const vocabularyEntry = z.object({
  code: digits,
  label: nonblank,
  iri: z.url({ protocol: /^https?$/u }),
  instantiable: z.boolean(),
  parent_code: digits.optional(),
  sigla: nonblank.optional(),
});
export type VocabularyEntry = z.infer<typeof vocabularyEntry>;

export const referenceSnapshotSchema = z.object({
  source: z.enum(['bundle', 'live']),
  observed_at: z.iso.datetime(),
  types: z.array(vocabularyEntry).min(1),
  publications: z.array(vocabularyEntry).min(1),
  relations: z.array(vocabularyEntry).min(1),
  actions: z.array(vocabularyEntry).min(1),
});
export type ReferenceSnapshot = z.infer<typeof referenceSnapshotSchema>;

/** Last complete vocabularies shipped with the server. */
export const bundledReference = referenceSnapshotSchema.parse(referenceBundle);

const rawEntry = z
  .object({
    Codigo: digits,
    Descricao: nonblank,
    IRI: z.url({ protocol: /^https?$/u }),
    Instanciavel: z.enum(['0', '1']),
    CodigoPai: optional(digits),
    Sigla: optional(nonblank),
  })
  .transform(
    ({ Codigo, Descricao, IRI, Instanciavel, CodigoPai, Sigla }): VocabularyEntry => ({
      code: Codigo,
      label: Descricao,
      iri: IRI,
      instantiable: Instanciavel === '1',
      ...(CodigoPai !== undefined && { parent_code: CodigoPai }),
      ...(Sigla !== undefined && { sigla: Sigla }),
    }),
  );

const lookups = {
  types: ['dados/ListaTiposDocumento.json', 'TiposDocumento', 'TipoDocumento'],
  publications: ['dados/ListaTiposAtoPublicacao.json', 'TiposAtoPublicacao', 'TipoDocumento'],
  relations: ['legislacao/tiposVide.json', 'TiposDeclaracao', 'TipoDeclaracao'],
  actions: [
    'legislacao/tiposdeclaracao/detalhe.json',
    'TiposDeclaracaoDetalhe',
    'TipoDeclaracaoDetalhe',
  ],
} as const;

async function fetchVocabulary(key: keyof typeof lookups, signal: AbortSignal) {
  const [path, group, element] = lookups[key];
  const url = new URL(`https://legis.senado.leg.br/dadosabertos/${path}`);
  const response = await request('senado', url, signal, {
    accept: 'application/json',
    refresh: true,
  });
  if (response.status !== 200) throw invalidResponse('senado');
  const envelope = `Lista${group}`;
  const schema = z.object({ [envelope]: z.object({ [group]: collection(element, rawEntry) }) });
  const rows = decode(schema, parseJson(response.body))[envelope]?.[group];
  if (!rows?.length) throw invalidResponse('senado');
  return rows;
}

let liveSnapshot: ReferenceSnapshot | undefined;

/** Read the latest complete snapshot. Refresh fetches and validates all four vocabularies before replacing it. */
export async function reference(
  signal: AbortSignal,
  options?: { refresh?: boolean },
): Promise<ReferenceSnapshot> {
  signal.throwIfAborted();
  if (!options?.refresh) return liveSnapshot ?? bundledReference;
  const pending = new AbortController();
  const combined = AbortSignal.any([signal, pending.signal]);
  const requests = [
    fetchVocabulary('types', combined),
    fetchVocabulary('publications', combined),
    fetchVocabulary('relations', combined),
    fetchVocabulary('actions', combined),
  ] as const;
  try {
    const [types, publications, relations, actions] = await Promise.all(requests);
    liveSnapshot = {
      source: 'live',
      observed_at: new Date().toISOString(),
      types,
      publications,
      relations,
      actions,
    };
    return liveSnapshot;
  } catch (error) {
    pending.abort();
    await Promise.allSettled(requests);
    throw error;
  }
}

/** Include the requested sigla and every descendant identified by code, keeping alternate parents. */
export function expandTypeFamily(
  sigla: string,
  entries: VocabularyEntry[] = (liveSnapshot ?? bundledReference).types,
): string[] {
  const codes = new Set(
    entries.filter((entry) => entry.sigla === sigla).map((entry) => entry.code),
  );
  const siglas = new Set([sigla]);
  for (const code of codes) {
    for (const entry of entries) {
      if (entry.code !== code && entry.parent_code !== code) continue;
      codes.add(entry.code);
      if (entry.sigla) siglas.add(entry.sigla);
    }
  }
  return [...siglas];
}

/** Select a parent sigla for a detail route when concrete types use the parent there. */
export function typedRouteSigla(sigla: string): string {
  const entries = (liveSnapshot ?? bundledReference).types;
  const parent = entries.find((entry) => entry.sigla === sigla && entry.parent_code)?.parent_code;
  const parentSigla = entries.find((entry) => entry.code === parent)?.sigla;
  return parentSigla && sigla.startsWith(`${parentSigla}-`) ? parentSigla : sigla;
}
