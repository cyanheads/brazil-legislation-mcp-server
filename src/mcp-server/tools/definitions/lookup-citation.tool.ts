/** @fileoverview Resolves Brazilian legal citations and extracts trailing provision addresses. */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { lookupCitations } from '../../../domain/citations/resolve.js';
import { normSummarySchema } from '../../../services/senado/types.js';
import { annotations, fields, jsonContent, lexmlResult, missFields } from '../contracts.js';

export const lookupCitation = tool('brlaw_lookup_citation', {
  description:
    'Resolve Portuguese legal citations, nicknames and LexML URNs in input order. Use the returned Senado ID and provision with brlaw_get_text. A non-federal URN can return LexML metadata only.',
  annotations,
  errors: [
    {
      reason: 'invalid_selector',
      code: JsonRpcErrorCode.InvalidParams,
      thrownBy: 'service',
      when: 'A citation component is outside Senado’s accepted range.',
      recovery: 'Check four-digit signature years and retry with valid citations.',
    },
  ],
  input: z.object({
    citations: z
      .array(z.string())
      .min(1)
      .describe(
        'Citation strings such as Lei 13.709/2018, art. 7º, I or ADI 6587. Resolves the first 25 and lists any remaining inputs.',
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
                doctrine: fields
                  .optional()
                  .describe(
                    'Paged LexML doctrine table with columns, rows, total, offset and next_offset.',
                  ),
              })
              .optional()
              .describe('Exact-URN LexML metadata or an availability result.'),
            input: z.string().describe('Original citation as submitted.'),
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
      .describe('Inputs after the first 25, preserved for a follow-up call.'),
  }),
  handler: (input, ctx) => lookupCitations(input.citations, ctx.signal),
  format: jsonContent,
});
