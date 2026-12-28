/** @fileoverview Reads official legislative text or a selected article with source provenance. */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { resolve } from '../../../domain/citations/resolve.js';
import { readText, textRequestSchema } from '../../../services/text/text-service.js';
import { annotations, jsonContent, missFields, normInput, selectorMiss } from '../contracts.js';

const language = z.enum(['pt', 'en', 'fr']);
const edition = z.enum(['consolidated', 'as_published', 'publication', 'as_of']);
const versionFields = {
  valid_from: z.iso
    .date()
    .optional()
    .describe('Inclusive start of the recorded wording interval, independent of legal effect.'),
  valid_to: z.iso
    .date()
    .optional()
    .describe('Inclusive end of this recorded interval when bounded.'),
  amended_by: z
    .object({
      name: z.string().optional().describe('Act or decision as identified by Normas.leg.br.'),
      url: z.string().optional().describe('Normas.leg.br reference for this amendment.'),
    })
    .optional()
    .describe('Source of this version when identified by Congresso Nacional.'),
  note: z
    .string()
    .optional()
    .describe('Publisher notes on the recorded wording, article before caput when both differ.'),
  relation_notes: z
    .array(z.string())
    .optional()
    .describe('Senado notes on this amendment, including any commencement exceptions.'),
};
const datedAct = z.object({
  id: z.string().describe('Senado norm ID of the related act.'),
  name: z.string().describe('Portuguese title of the related act.'),
  date: z.string().describe('Recorded date used to compare this act with the edition.'),
});
const laterAct = datedAct.extend({
  date_basis: z
    .enum(['publication', 'signature'])
    .describe('Recorded date used for this comparison.'),
  relation_note: z.string().optional().describe('Senado note on the act’s relation to this norm.'),
});
const wholeNormAct = datedAct.extend({
  date: z.string().optional().describe('Publication date, otherwise signature date, if recorded.'),
  date_basis: z
    .enum(['publication', 'signature', 'unknown'])
    .describe('Which recorded date supports date, or unknown when the act is undated.'),
  kind: z.string().describe('Exact Portuguese relation kind recorded by Senado.'),
  note: z
    .string()
    .optional()
    .describe('Senado note on this relation, such as a later effective date.'),
});
const itemFields = {
  dispositivo: z.string().describe('Original Portuguese provision address as recorded by Senado.'),
  action: z.string().describe('Exact Portuguese action label.'),
  note: z.string().optional().describe('Portuguese note on the action when recorded.'),
};
export const getText = tool('brlaw_get_text', {
  description:
    'Read consolidated or as-published federal legislation, including available translations. Use as_of with provisions for dated wording where Normas.leg.br has version history. Select an exact publication ID from brlaw_get_norm. For whole-document reads, text over 24,000 characters returns an outline. Pass its section IDs back with the same edition, or select provisions by address. Verify the served edition and source date. Check measure_outcome for provisional measures and later_changes on each article. Page acts_after_source with acts_offset.',
  annotations,
  errors: [
    {
      reason: 'invalid_as_of',
      code: JsonRpcErrorCode.InvalidParams,
      thrownBy: 'service',
      when: 'The requested date falls outside the signature-to-today range or the request lacks a provision or combines incompatible editions.',
      recovery:
        'Supply articles or a provision in norm, use a date from signature through today, and omit version, publication_id, sections, include_superseded and translations.',
    },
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
      when: 'Senado or Normas.leg.br limits requests during resolution or retrieval.',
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
        'normas_leg',
        'publication',
      ])
      .optional()
      .describe('Publisher and kind of selected text.'),
    url: z.string().optional().describe('URL of the actual text read.'),
    publication_id: z.string().optional().describe('Senado publication record identifier.'),
    source_date: z.string().optional().describe('Date of the source used for comparison.'),
    source_date_basis: z
      .enum([
        'official_publication',
        'senado_publication_record',
        'planalto_last_modified',
        'as_of',
      ])
      .optional()
      .describe('Publisher metadata or the requested as_of date used for comparison.'),
    observed_at: z.string().optional().describe('Time this text was retrieved.'),
    truncated: z
      .boolean()
      .optional()
      .describe(
        'For served text, whether remaining_articles or acts_after_source.next_offset identifies more results to request.',
      ),
    acts_after_source: z
      .object({
        status: z
          .enum(['known', 'unknown'])
          .describe('Whether the served text has a date that can be compared.'),
        reason: z.string().optional().describe('Why a date comparison is unavailable.'),
        total: z
          .int()
          .nonnegative()
          .optional()
          .describe('Act entries after selection filtering, before paging.'),
        next_offset: z
          .int()
          .positive()
          .optional()
          .describe('Next acts_offset when more entries remain.'),
        other_act_count: z
          .int()
          .nonnegative()
          .optional()
          .describe(
            'Count of distinct acts omitted from filtered reads because they affect only other placed provisions. For full history call brlaw_get_changes.',
          ),
        acts: z
          .array(
            laterAct
              .extend({
                provisions: z
                  .array(
                    z
                      .object({
                        ...itemFields,
                        address: z
                          .string()
                          .optional()
                          .describe('Normalized address when the placement can be parsed.'),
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
            'Later acts, newest first. When all article selections have later_changes, only whole-norm acts and unplaced items remain here.',
          ),
      })
      .optional()
      .describe(
        'Later recorded changes, or the reason comparison is unavailable. Compare publication first, then signature. For as_of compare signature first, then publication.',
      ),
    measure_outcome: wholeNormAct
      .extend({
        outcome: z
          .enum(['expired', 'rejected', 'converted', 'prejudiced'])
          .describe('Disposition of this provisional measure recorded by Senado.'),
      })
      .optional()
      .describe(
        'Latest recorded outcome of a provisional measure, regardless of the served edition.',
      ),
    norm_revocation: wholeNormAct
      .optional()
      .describe(
        'Act Senado records as revoking the whole norm permanently or by consolidation, whatever the source date. Absent when none is recorded, or when a restoration dated on or after it, or undated, cancels it. Provisional, conditional and partial revocations are not counted, so absence does not show the norm in force.',
      ),
    notices: z
      .array(z.string())
      .optional()
      .describe('Source, translation, republication, pagination and whole-norm evidence notices.'),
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
            ...versionFields,
            descendants: z
              .array(
                z
                  .object({
                    address: z.string().describe('Address of the included child provision.'),
                    ...versionFields,
                  })
                  .describe('Provenance for a child included in the selected text.'),
              )
              .optional()
              .describe('Child version intervals and notes in reading order.'),
            status: z
              .enum(['found', 'revoked', 'not_found', 'ambiguous'])
              .describe(
                'Outcome on the requested date or edition. With or without include_superseded, status uses the active text of the served edition.',
              ),
            markdown: z
              .string()
              .optional()
              .describe(
                'Selected official text as Markdown, or a surviving publisher note for a revoked provision. With include_superseded, a revoked or not_found provision may also carry struck wording from Planalto.',
              ),
            separate_texts: z
              .array(
                z
                  .object({
                    section_id: z
                      .string()
                      .describe('Containing section ID for the same edition and markup option.'),
                    heading: z.string().describe('Heading from the publication outline.'),
                    markdown: z.string().describe('Wording in this numbered text.'),
                  })
                  .describe('One occurrence in a separately numbered text.'),
              )
              .optional()
              .describe(
                'Instead of joined markdown when numbering restarts in the same scope, in page order.',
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
                laterAct
                  .extend({
                    ...itemFields,
                    address: z.string().describe('Normalized address of the recorded change.'),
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
                'Changes for a known scope and date. Senado may leave the numbered text unspecified when an address repeats. Check acts_after_source for later whole-norm acts.',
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
    if (!hit.found) return selectorMiss(hit);
    const request =
      hit.provision && !input.sections && !input.articles
        ? { ...input, articles: [hit.provision] }
        : input;
    const text = await readText(hit.record, request, ctx.signal);
    return {
      found: true,
      norm_id: hit.record.id,
      ...text,
      ...(text.kind !== 'unavailable' && {
        truncated:
          (text.kind === 'selected' && Boolean(text.remaining_articles?.length)) ||
          (text.acts_after_source.status === 'known' &&
            text.acts_after_source.next_offset !== undefined),
      }),
    };
  },
  format: jsonContent,
});
