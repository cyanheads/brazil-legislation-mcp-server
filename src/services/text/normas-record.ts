/** src/services/text/normas-record.ts — Validate the version tree published by Congresso Nacional. */
import { z } from 'zod';
import { elements, nonblank } from '../senado/decode.js';
import { invalidResponse, request } from '../senado/request.js';
import { lexUrnPattern } from '../senado/senado-service.js';
import type { NormRecord } from '../senado/types.js';

const origin = 'https://normas.leg.br';
const portalLink = z.url().refine((value) => {
  const url = URL.parse(value);
  return url?.origin === origin && !url.username && !url.password;
});
const amendment = z
  .object({
    name: nonblank.optional(),
    '@id': portalLink.optional(),
  })
  .refine((value) => value.name || value['@id']);

const date = z.iso.date();
const version = z
  .object({
    legislationDate: date,
    temporalCoverage: z.string().optional(),
    legislationType: z.string().optional(),
    legislationIdentifier: z.string().optional(),
    name: z.string().optional(),
    text: z.string().optional(),
    publisherNote: z.string().optional(),
    legislationConsolidates: amendment.optional(),
  })
  .transform((value, ctx) => {
    const { temporalCoverage, legislationDate, ...rest } = value;
    if (temporalCoverage === undefined) return { ...rest, from: legislationDate };
    const [from, to, ...extra] = temporalCoverage.split('/');
    if (
      from !== legislationDate ||
      !to ||
      extra.length ||
      !date.safeParse(to).success ||
      to < from
    ) {
      ctx.addIssue({ code: 'custom', message: 'Invalid version interval.' });
      return z.NEVER;
    }
    return { ...rest, from, to };
  });

export type RecordedVersion = z.infer<typeof version>;
const partFields = z.object({
  legislationIdentifier: z.string().optional(),
  legislationType: z
    .union([nonblank, z.object({ '@id': nonblank })])
    .transform((value) =>
      typeof value === 'string'
        ? value.toLocaleLowerCase('pt-BR')
        : value['@id'].slice(value['@id'].lastIndexOf(':') + 1),
    ),
  workExample: elements(version),
});
export type NormasPart = z.infer<typeof partFields> & { hasPart: NormasPart[] };

const part: z.ZodType<NormasPart> = partFields.extend({
  get hasPart(): z.ZodType<NormasPart[]> {
    return elements(part);
  },
});

const document = z.object({
  legislationIdentifier: nonblank,
  legislationDate: date,
  inLanguage: z.literal('pt'),
  license: z.literal('https://creativecommons.org/licenses/by/4.0/'),
  hasPart: elements(part),
});

function decode(bytes: Uint8Array) {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw invalidResponse('normas_leg');
  }
  const result = document.safeParse(value);
  if (!result.success) throw invalidResponse('normas_leg');
  return result.data;
}

/** A corrected or republished version can use a different fragment under the same work. */
function verifyWork(parts: NormasPart[], urn: string) {
  for (const node of parts) {
    if (
      node.legislationIdentifier !== undefined &&
      !node.legislationIdentifier.startsWith(`${urn}!`)
    )
      throw invalidResponse('normas_leg');
    for (const row of node.workExample) {
      if (
        row.legislationIdentifier !== undefined &&
        !row.legislationIdentifier.startsWith(`${urn}@${row.from}!`)
      )
        throw invalidResponse('normas_leg');
    }
    verifyWork(node.hasPart, urn);
  }
}

/** Fetch an exact work. Metadata-only records and missing URNs cannot supply dated wording. */
export async function normasRecord(record: NormRecord, signal: AbortSignal) {
  const { urn } = record;
  if (!urn || !lexUrnPattern.test(urn)) return;
  const url = new URL('/api/public/normas', origin);
  url.searchParams.set('urn', urn);
  url.searchParams.set('tipo_documento', 'maior-detalhe');
  const response = await request('normas_leg', url, signal, { accept: 'application/json' });
  signal.throwIfAborted();
  if (response.status === 404) return;
  const data = decode(response.body);
  if (data.legislationIdentifier !== urn || data.legislationDate !== record.date_signed)
    throw invalidResponse('normas_leg');
  if (!data.hasPart.length) return;
  verifyWork(data.hasPart, urn);
  return {
    parts: data.hasPart,
    url: response.url,
    observed_at: response.observed_at,
    license: data.license,
  };
}
