/** @fileoverview Reads official legislative text or a selected article with source provenance. */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { resolve } from '../../../domain/citations/resolve.js';
import { readText, textRequestSchema } from '../../../services/text/text-service.js';
import { annotations, jsonContent, missFields, normInput } from '../contracts.js';

const language = z.enum(['pt', 'en', 'fr']);
const edition = z.enum(['consolidated', 'as_published', 'publication']);
const datedAct = z.object({
  id: z.string().describe('Senado norm ID of the related act.'),
  name: z.string().describe('Portuguese title of the related act.'),
  date: z
    .string()
    .describe('Recorded publication date, or signature date when publication date is absent.'),
});

export const getText = tool('brlaw_get_text', {
  description:
    'Read consolidated or as-published federal legislation, including available translations. Select an exact publication ID from brlaw_get_norm. Text over 24,000 characters returns an outline: pass its section IDs back with the same edition, or select provisions by address. Inspect the served publication and dated amendment evidence.',
  annotations,
  errors: [
    {
      reason: 'invalid_selector',
      code: JsonRpcErrorCode.InvalidParams,
      thrownBy: 'service',
      when: 'A citation component is outside Senado’s accepted range.',
      recovery: 'Check the four-digit signature year or use a Senado ID.',
    },
    {
      reason: 'publication_language_conflict',
      code: JsonRpcErrorCode.InvalidParams,
      thrownBy: 'service',
      when: 'The requested language differs from the explicit publication’s language.',
      recovery:
        'Omit language to use the publication’s language, or select a different publication ID from brlaw_get_norm.',
    },
    {
      reason: 'upstream_rate_limited',
      code: JsonRpcErrorCode.RateLimited,
      thrownBy: 'service',
      when: 'Senado limits requests during norm resolution.',
      recovery: 'Wait for the source rate limit to clear, then retry the text request.',
      retryable: true,
    },
  ],
  input: textRequestSchema.safeExtend({ norm: normInput }),
  output: z.object({
    ...missFields,
    norm_id: z.string().optional().describe('Resolved Senado ID.'),
    kind: z
      .enum(['whole', 'outline', 'selected', 'unavailable'])
      .optional()
      .describe('Whole text, outline, selected provisions or sections, or an unavailable edition.'),
    requested_version: edition
      .optional()
      .describe('Requested text version. publication means an explicitly selected publication ID.'),
    requested_language: language.optional().describe('Requested language, including the default.'),
    served_version: edition.optional().describe('Actual text version, including any fallback.'),
    served_language: language.optional().describe('Language of the official text.'),
    source: z
      .enum([
        'senado_compilation',
        'camara_compilation',
        'translation',
        'as_published',
        'planalto',
        'publication',
      ])
      .optional()
      .describe('Publisher and kind of selected text.'),
    url: z.string().optional().describe('URL of the actual text read.'),
    publication_id: z.string().optional().describe('Senado publication record identifier.'),
    source_date: z.string().optional().describe('Date of the source used for comparison.'),
    source_date_basis: z
      .enum(['official_publication', 'senado_publication_record', 'planalto_last_modified'])
      .optional()
      .describe('Publisher metadata supporting source_date.'),
    observed_at: z.string().optional().describe('Time this text was retrieved.'),
    acts_after_source: z
      .object({
        status: z
          .enum(['known', 'unknown'])
          .describe('Whether the served text has a date that can be compared.'),
        reason: z.string().optional().describe('Why a date comparison is unavailable.'),
        acts: z
          .array(
            datedAct
              .extend({
                date_basis: z
                  .string()
                  .describe(
                    'publication when a publication date is recorded, signature otherwise.',
                  ),
                provisions: z
                  .array(
                    z
                      .object({
                        dispositivo: z
                          .string()
                          .describe('Original Portuguese provision address as recorded by Senado.'),
                        address: z
                          .string()
                          .optional()
                          .describe('Normalized address when the placement can be parsed.'),
                        action: z.string().describe('Exact Portuguese action label.'),
                        note: z
                          .string()
                          .optional()
                          .describe('Portuguese note on the action when recorded.'),
                      })
                      .describe(
                        'Recorded change affecting a provision’s text, placement or force.',
                      ),
                  )
                  .describe(
                    'Provision-level actions recorded for this act. Empty for an act recorded against the whole norm, such as a revocation or restoration in full.',
                  ),
              })
              .describe('One related act recorded after the served text date.'),
          )
          .optional()
          .describe(
            'Later recorded acts affecting text, placement or force when the edition is dated.',
          ),
      })
      .optional()
      .describe('Later recorded changes, or the reason comparison is unavailable.'),
    norm_revocation: datedAct
      .extend({
        date: z
          .string()
          .optional()
          .describe(
            'Recorded publication date, or signature date when publication date is absent. Omitted when Senado records neither.',
          ),
        date_basis: z
          .enum(['publication', 'signature', 'unknown'])
          .describe('Which recorded date supports date, or unknown when the act is undated.'),
        kind: z.string().describe('Exact Portuguese relation kind recorded by Senado.'),
        note: z
          .string()
          .optional()
          .describe(
            'Portuguese note on the revocation when recorded, such as a later effective date.',
          ),
      })
      .optional()
      .describe(
        'Act Senado records as revoking the whole norm permanently or by consolidation, whatever the source date. Absent when none is recorded, or when a restoration dated on or after it, or undated, cancels it. Provisional, conditional and partial revocations are not counted, so absence does not show the norm in force.',
      ),
    notices: z
      .array(z.string())
      .optional()
      .describe('Source, translation, republication and revocation-in-full notices.'),
    markdown: z
      .string()
      .optional()
      .describe('Complete reformatted official text for a whole-document response.'),
    sections: z
      .array(
        z
          .object({
            id: z.string().describe('Section ID for the same edition in a follow-up request.'),
            heading: z.string().describe('Section heading or generated range label.'),
            estimated_characters: z
              .int()
              .nonnegative()
              .describe('Length of the reformatted section in UTF-16 code units.'),
            articles: z
              .object({
                first: z.string().describe('First article address in this section.'),
                last: z.string().describe('Last article address in this section.'),
              })
              .optional()
              .describe('Article range when the section contains recognized articles.'),
          })
          .describe('One available section of the served edition.'),
      )
      .optional()
      .describe('Available section IDs, headings, article ranges and sizes.'),
    selections: z
      .array(
        z
          .object({
            input: z.string().describe('Section ID or provision address from the request.'),
            status: z
              .enum(['found', 'revoked', 'not_found', 'ambiguous'])
              .describe(
                'Outcome for this section or provision, judged on the current text with or without include_superseded.',
              ),
            markdown: z
              .string()
              .optional()
              .describe(
                'Selected official text as Markdown, or a surviving publisher note for a revoked provision. With include_superseded, a revoked or not_found provision also carries its struck wording.',
              ),
            same_as_selection: z
              .int()
              .positive()
              .optional()
              .describe(
                'One-based position in selections containing the Markdown for this repeated section ID.',
              ),
            address: z.string().optional().describe('Resolved provision address when identified.'),
            reason: z
              .string()
              .optional()
              .describe(
                'Explanation of missing text or explicit revocation, including when only struck wording remains.',
              ),
            candidates: z
              .array(z.string())
              .optional()
              .describe('Qualified provision addresses to disambiguate the selection.'),
            revoking_act: datedAct
              .optional()
              .describe(
                'On a revoked selection, the recorded act revoking the provision on or before the source date, or else the act revoking the whole norm. Printed active wording stays found without it; check norm_revocation.',
              ),
            later_changes: z
              .array(
                datedAct
                  .extend({
                    address: z.string().describe('Normalized address of the recorded change.'),
                    action: z.string().describe('Exact Portuguese action label.'),
                    scope: z
                      .literal('enclosing')
                      .optional()
                      .describe(
                        'The change is recorded on a provision that contains the selection.',
                      ),
                  })
                  .describe('Later recorded action at this provision or a related address.'),
              )
              .optional()
              .describe(
                'Later recorded changes for a provision whose scope and source date are known. Whole-norm acts are listed in acts_after_source, not here.',
              ),
          })
          .describe('Outcome and evidence for one requested section or provision.'),
      )
      .optional()
      .describe('Per-address or section result, text, and supporting evidence.'),
    remaining_articles: z
      .array(z.string())
      .optional()
      .describe('Unprocessed article selectors for another call.'),
    alternatives: z
      .array(
        z
          .object({
            publication_id: z.string().describe('Senado publication ID for a follow-up request.'),
            kind: z.string().describe('Senado publication kind from brlaw_list_reference.'),
            language: language.describe('Publication language.'),
            has_text: z.boolean().describe('Whether the publication record provides a text file.'),
            official_url: z
              .string()
              .optional()
              .describe('Recorded official publication URL when available.'),
            html_url: z.string().optional().describe('Senado HTML text URL when available.'),
          })
          .describe('One publication in the Senado record.'),
      )
      .optional()
      .describe('Other official publications recorded by the Senado.'),
  }),
  async handler(input, ctx) {
    const { provisionAddress: _, ...hit } = await resolve(input.norm, ctx.signal);
    if (!hit.found) return hit;
    const request =
      hit.provision && !input.sections && !input.articles
        ? { ...input, articles: [hit.provision] }
        : input;
    return {
      found: true,
      norm_id: hit.record.id,
      ...(await readText(hit.record, request, ctx.signal)),
    };
  },
  format: jsonContent,
});
