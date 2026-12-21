/** @fileoverview Resolves Brazilian legal citations and extracts trailing provision addresses. */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { lookupCitations, lookupDeadlineMs } from '../../../domain/citations/resolve.js';
import { normSummarySchema } from '../../../services/senado/types.js';
import { annotations, fields, jsonContent, lexmlResult, missFields } from '../contracts.js';

const deadlineSeconds = lookupDeadlineMs / 1_000;

export const lookupCitation = tool('brlaw_lookup_citation', {
  description: `Resolve Portuguese legal citations, nicknames and LexML URNs in input order. Indexed summaries include coverage. Use the returned Senado ID and provision with brlaw_get_text. State and municipal URNs return outside_base. A federal URN Senado lacks returns outside_base unless LexML also reports it missing, in which case it returns not_found. Check lexml.status for available metadata, not_found, or unavailable with a reason if the record could not be read or verified. Inputs the ${deadlineSeconds}-second call deadline reaches before they resolve, and any after the first 25, return in unprocessed for a follow-up call.`,
  annotations,
  input: z.object({
    citations: z
      .array(z.string())
      .min(1)
      .describe(
        `Citation strings such as Lei 13.709/2018, art. 7º, I, ADI 6587, art. 5º da CF, art. 10 do ADCT, or CPC/2015. Resolves up to the first 25 within the ${deadlineSeconds}-second call deadline and lists the rest in unprocessed.`,
      ),
  }),
  output: z.object({
    results: z
      .array(
        z
          .object({
            ...missFields,
            lexml: lexmlResult
              .extend({
                // A record here: under results[], the typed rows[].links[] fields exceed the format-parity linter's depth limit.
                doctrine: fields
                  .optional()
                  .describe(
                    'Paged LexML doctrine table with columns, rows, total, offset and next_offset.',
                  ),
              })
              .optional()
              .describe('Exact-URN LexML metadata or an availability result.'),
            input: z.string().describe('Original citation as submitted.'),
            source: z
              .literal('index')
              .optional()
              .describe('The completed local index supplied this match or candidate list.'),
            coverage: z
              .object({
                indexed_year_from: z
                  .number()
                  .int()
                  .optional()
                  .describe('Earliest indexed signature year in this snapshot.'),
                indexed_year_to: z
                  .number()
                  .int()
                  .optional()
                  .describe('Latest indexed signature year in this snapshot.'),
                last_complete_sweep: z.iso
                  .datetime()
                  .describe('When the index last completed a historical sweep.'),
                last_refresh: z.iso
                  .datetime()
                  .optional()
                  .describe('When the most recent completed index sync finished.'),
              })
              .optional()
              .describe('Coverage of the same index snapshot that supplied the results.'),
            status: z
              .enum(['found', 'ambiguous', 'not_found', 'outside_base', 'unavailable'])
              .describe('Resolution outcome for this citation.'),
            norm: normSummarySchema
              .optional()
              .describe('Federal norm when the citation resolves uniquely.'),
          })
          .describe('Resolution of one input citation.'),
      )
      .describe(
        'Per-input resolution status, parsed components, norm summary, or recovery details.',
      ),
    unprocessed: z
      .array(z.string())
      .describe(
        `Inputs this call did not resolve, in input order: those the ${deadlineSeconds}-second call deadline reached before or during their lookup, then any after the first 25. Submit them in a follow-up call.`,
      ),
  }),
  handler: (input, ctx) => lookupCitations(input.citations, ctx.signal),
  format: jsonContent,
});
