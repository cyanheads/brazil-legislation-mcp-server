/** @fileoverview Common MCP selector, source provenance and continuation contracts. */
import { createHash } from 'node:crypto';
import { z } from '@cyanheads/mcp-ts-core';
import { conflict, invalidParams } from '@cyanheads/mcp-ts-core/errors';
import type { resolveRequest } from '../../domain/citations/resolve.js';
import { normSummarySchema } from '../../services/senado/types.js';

export const annotations = {
  readOnlyHint: true,
  openWorldHint: true,
} as const;
export const normInput = z
  .string()
  .trim()
  .min(1)
  .describe(
    'Senado ID, work-level LexML URN (no @, $ or ~ suffix), Portuguese citation, or nickname such as LGPD.',
  );
export const optionalText = z.preprocess(
  (v) => (typeof v === 'string' && !v.trim() ? undefined : v),
  z.string().trim().optional(),
);
export const fields = z.record(z.string(), z.unknown());
export const publicationVersionSchema = z.enum([
  'as_published',
  'consolidated',
  'translation',
  'publication',
]);

/** Map a Senado publication kind to the version it advertises. */
export function publicationVersion(kind?: string): z.infer<typeof publicationVersionSchema> {
  if (kind === 'ATMVA' || kind === 'ATMVACD') return 'consolidated';
  if (kind === 'ATMVATRA') return 'translation';
  if (kind === 'PUB') return 'as_published';
  return 'publication';
}

export const coverageSchema = z
  .object({
    indexed_year_from: z
      .int()
      .optional()
      .describe('Earliest indexed signature year when the index contains records.'),
    indexed_year_to: z
      .int()
      .optional()
      .describe('Latest indexed signature year when the index contains records.'),
    last_complete_sweep: z
      .string()
      .optional()
      .describe('Time of the last complete index sweep, when one has completed.'),
    last_refresh: z
      .string()
      .optional()
      .describe('Time of the latest completed refresh, when available.'),
    observed_stf_years: z
      .array(z.int())
      .describe('Indexed signature years in which STF rulings were observed.'),
    ready: z.boolean().describe('Whether the index can answer searches.'),
    status: z
      .enum(['pending', 'in_progress', 'complete', 'error', 'unavailable'])
      .describe('Current condition of the local index.'),
    total: z
      .int()
      .nonnegative()
      .optional()
      .describe('Number of indexed norms if the index is readable.'),
    verified_floor: z.int().describe('Earliest signature year verified in the Senado sweep.'),
  })
  .describe('Coverage and readiness of the local federal legislation index.');
const link = z
  .object({
    label: z.string().describe('Published link text.'),
    url: z.string().describe('Source URL.'),
  })
  .describe('Labeled source link.');
const fichaField = z
  .object({
    label: z.string().describe('Portuguese field label from the LexML record.'),
    value: z.string().describe('Field value as displayed in the LexML record.'),
    links: z.array(link).describe('Links associated with the field.'),
  })
  .describe('One labeled field in the LexML record.');
export const lexmlResult = z
  .object({
    status: z
      .enum(['available', 'not_found', 'unavailable'])
      .describe('Whether LexML returned metadata for the exact URN.'),
    urn: z.string().describe('URN looked up in LexML.'),
    url: z.string().describe('LexML record URL for the requested URN.'),
    reason: z
      .string()
      .optional()
      .describe('Source failure reason when LexML metadata is unavailable.'),
    fields: z
      .array(fichaField)
      .optional()
      .describe('Available LexML metadata fields in source order.'),
    bill_of_origin: fichaField.optional().describe('Projeto de Origem, the originating bill.'),
    camara_url: z
      .string()
      .optional()
      .describe('Link to Câmara dos Deputados when present in the record.'),
    doctrine: z
      .object({
        columns: z.array(z.string()).describe('Portuguese doctrine table column labels.'),
        rows: z
          .array(
            z
              .object({
                values: z.array(z.string()).describe('Cell values in source order.'),
                links: z.array(link).describe('Links associated with the row.'),
              })
              .describe('One work and its provision reference as listed by LexML.'),
          )
          .describe('Doctrine entries on this page.'),
        offset: z.int().nonnegative().describe('Zero-based doctrine offset.'),
        total: z.int().nonnegative().describe('Total number of doctrine rows before paging.'),
        next_offset: z
          .int()
          .nonnegative()
          .optional()
          .describe('Doctrine offset to request when more rows remain.'),
      })
      .optional()
      .describe('Paged Doutrina Referenciada from LexML.'),
  })
  .describe('Exact-URN LexML metadata or an availability result.');
export const parsedSelector = z
  .object({
    kind: z
      .enum(['id', 'urn', 'nickname', 'citation', 'invalid'])
      .describe('Recognized selector form.'),
    id: z.string().optional().describe('Direct Senado ID.'),
    urn: z.string().optional().describe('Brazilian LexML URN as looked up, lowercased.'),
    outside: z
      .boolean()
      .optional()
      .describe(
        'Whether the URN names a state or municipal jurisdiction, answered from LexML metadata without a Senado lookup.',
      ),
    nickname: z.string().optional().describe('Portuguese nickname.'),
    type: z.string().optional().describe('Senado type code.'),
    number: z.string().optional().describe('Cited norm number.'),
    reissue: z
      .string()
      .optional()
      .describe('Reissue suffix of a provisional measure, such as 2 in MP 2.200-2.'),
    years: z.array(z.int()).optional().describe('Candidate signature years.'),
    date: z.iso.date().optional().describe('Cited signature date.'),
    sequence: z
      .string()
      .optional()
      .describe('Sequence from an unnumbered citation when specified.'),
    reason: z.string().optional().describe('Parser reason when the selector is invalid.'),
  })
  .describe('Components recognized in the supplied selector.');
export const missFields = {
  found: z.boolean().describe('Whether the selector resolved to one federal norm.'),
  reason: z
    .string()
    .optional()
    .describe('Reason for an unresolved selector or unavailable result.'),
  guidance: z.string().optional().describe('How to refine or retry the lookup.'),
  candidates: z
    .array(normSummarySchema)
    .optional()
    .describe('Possible matches when the selector is ambiguous.'),
  parsed: parsedSelector.optional(),
  provision: z.string().optional().describe('Provision parsed from the citation.'),
  metadata_only: z
    .boolean()
    .optional()
    .describe('Only LexML metadata can be requested for this URN outside the Senado base.'),
};

/** Text and history retain the resolution outcome but leave LexML records to the metadata tools. */
export function selectorMiss(
  hit: Extract<Awaited<ReturnType<typeof resolveRequest>>, { found: false }>,
) {
  if (!('lexml' in hit)) return hit;
  const { lexml, ...miss } = hit;
  if (miss.reason !== 'outside_base') return miss;
  const status =
    lexml.status === 'unavailable'
      ? 'LexML could not be verified. '
      : lexml.status === 'not_found'
        ? 'LexML did not find this URN. '
        : '';
  return {
    ...miss,
    guidance: `${status}Use brlaw_get_norm or brlaw_lookup_citation to check LexML metadata for this URN.`,
  };
}

export const pageInput = {
  limit: z
    .int()
    .positive()
    .default(25)
    .describe('Requested page size. Defaults to 25 and clamps to 200.'),
  offset: z
    .int()
    .nonnegative()
    .default(0)
    .describe('Zero-based offset. Pass next_offset to continue.'),
  page_token: optionalText.describe(
    'Optional token from the previous page to verify that its result set is unchanged.',
  ),
};
export const pageOutput = {
  total: z.int().nonnegative().describe('Total matching rows before paging.'),
  offset: z.int().nonnegative().describe('Zero-based offset of this page.'),
  limit: z.int().positive().describe('Effective maximum number of rows on this page.'),
  truncated: z.boolean().describe('Whether matching rows remain after this page.'),
  next_offset: z
    .int()
    .nonnegative()
    .optional()
    .describe('Offset for the next page when more rows exist.'),
  page_token: z.string().optional().describe('Result-set token for the next request.'),
  notices: z
    .array(z.string())
    .describe('Page-size adjustments, source constraints or search guidance.'),
};

/** Hash the result-set identity independently of the requested window. */
export function pageToken(identity: unknown): string {
  return createHash('sha256').update(JSON.stringify(identity)).digest('base64url');
}

/** Binds continuation only to query identity and source generation, independent of the requested window. */
export function pageInfo(
  input: { limit: number; offset: number; page_token?: string | undefined },
  identity: unknown,
  total: number,
  count: number,
  notices: string[] = [],
) {
  const token = pageToken(identity);
  if (input.page_token && input.page_token !== token)
    throw conflict('The result set or filters changed. Restart at offset 0.', {
      reason: 'page_changed',
    });
  const limit = Math.min(input.limit, 200);
  if (input.limit > limit)
    notices.push(`Requested limit ${input.limit} exceeds the maximum page size; applied ${limit}.`);
  return {
    total,
    offset: input.offset,
    limit,
    truncated: input.offset + count < total,
    ...(count && input.offset + count < total
      ? { next_offset: input.offset + count, page_token: token }
      : {}),
    notices,
  };
}

export function dateRange(from?: string, to?: string) {
  if (from && to && from > to)
    throw invalidParams('The start date must be on or before the end date.', {
      reason: 'invalid_range',
    });
}

export function jsonContent(result: unknown) {
  return [{ type: 'text' as const, text: JSON.stringify(result) }];
}
