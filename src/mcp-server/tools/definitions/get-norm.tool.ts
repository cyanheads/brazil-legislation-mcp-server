/** @fileoverview Retrieves federal norm metadata, publication choices and a dated change summary. */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { summarizeChanges } from '../../../domain/changes/change-graph.js';
import { resolve } from '../../../domain/citations/resolve.js';
import { ficha } from '../../../services/lexml/ficha.js';
import { normSummarySchema } from '../../../services/senado/types.js';
import {
  annotations,
  jsonContent,
  lexmlResult,
  missFields,
  normInput,
  publicationVersion,
  publicationVersionSchema,
} from '../contracts.js';

const publicationSchema = z
  .object({
    publication_id: z
      .string()
      .describe('Senado publication ID for selecting this edition in brlaw_get_text.'),
    binary_id: z
      .string()
      .optional()
      .describe('Identifier of the associated text file when recorded.'),
    kind: z.string().describe('Senado publication kind from brlaw_list_reference.'),
    description: z.string().describe('Publication label in the Senado record.'),
    language: z
      .enum(['en', 'fr'])
      .optional()
      .describe('English or French when the publication is identified as a translation.'),
    publisher: z.string().optional().describe('Publisher name when reported.'),
    publisher_code: z.string().optional().describe('Senado publisher code when reported.'),
    date: z.string().optional().describe('Publication date when reported.'),
    page: z.string().optional().describe('Printed page when reported.'),
    column: z.string().optional().describe('Printed column when reported.'),
    official_url: z
      .string()
      .optional()
      .describe('Recorded official publication URL when available.'),
    has_text: z.boolean().describe('Whether the publication record provides a text file.'),
    html_url: z.string().optional().describe('Senado HTML text URL when available.'),
    record_updated_at: z
      .string()
      .optional()
      .describe('Date of the most recent recorded publication update.'),
    mime: z.string().optional().describe('Media type of the recorded text file, when available.'),
  })
  .describe('One publication in the Senado record.');

export const getNorm = tool('brlaw_get_norm', {
  description:
    'Get one federal norm by Senado ID, URN, citation or nickname. Inspect its ementa (official summary), Senado publications, subject indexing and change counts. Pass publication_id to brlaw_get_text for an exact edition, or request consolidated text to check for a Senado, Câmara or Planalto compilation.',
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
      reason: 'upstream_rate_limited',
      code: JsonRpcErrorCode.RateLimited,
      thrownBy: 'service',
      when: 'Senado limits requests for the norm record.',
      recovery: 'Wait for the source rate limit to clear, then retry the norm lookup.',
      retryable: true,
    },
  ],
  input: z.object({
    norm: normInput,
    include_lexml: z
      .boolean()
      .default(false)
      .describe(
        'Include exact-URN LexML metadata, the bill of origin and doctrine citations when available.',
      ),
    lexml_doctrine_limit: z
      .int()
      .positive()
      .default(10)
      .describe('Maximum LexML doctrine rows on this page. Defaults to 10.'),
    lexml_doctrine_offset: z
      .int()
      .nonnegative()
      .default(0)
      .describe(
        'Zero-based offset in the doctrine table. Continue with lexml.doctrine.next_offset.',
      ),
  }),
  output: z.object({
    ...missFields,
    lexml: lexmlResult.optional(),
    truncated: z
      .boolean()
      .optional()
      .describe(
        'Whether more LexML doctrine rows follow. Present when the requested LexML record is available.',
      ),
    norm: normSummarySchema.optional().describe('Normalized federal norm metadata and aliases.'),
    urn: z.string().optional().describe('LexML Uniform Resource Name.'),
    url: z.string().optional().describe('Official norm record.'),
    observacao: z.string().optional().describe('Senado record note.'),
    indexacao: z.array(z.string()).optional().describe('Subject indexing phrases.'),
    classes: z.array(z.string()).optional().describe('Subject classes.'),
    catalogo: z.array(z.string()).optional().describe('Senado catalog descriptors.'),
    publications: z
      .array(publicationSchema)
      .optional()
      .describe('Official publications including record and text IDs, source dates and URLs.'),
    text_versions: z
      .array(
        z
          .object({
            publication_id: publicationSchema.shape.publication_id,
            version: publicationVersionSchema.describe(
              'Text version represented by this publication.',
            ),
            kind: publicationSchema.shape.kind,
            language: publicationSchema.shape.language,
          })
          .describe('One publication with an associated text file.'),
      )
      .optional()
      .describe(
        'Text-bearing Senado publications available by ID. Consolidated lookup can also check Planalto when a Câmara or Senado compilation is unavailable.',
      ),
    changes_summary: z
      .array(
        z
          .object({
            direction: z
              .enum(['changed_by', 'changes'])
              .describe('Whether the related act affects this norm or is affected by it.'),
            kind: z.string().describe('Portuguese relation label from Senado.'),
            count: z.int().positive().describe('Number of recorded relations in this group.'),
            newest: z
              .object({
                id: z.string().describe('Senado norm ID of the newest related act.'),
                name: z.string().describe('Portuguese title of the related act.'),
                date: z.string().describe('Signature date of the related act.'),
              })
              .optional()
              .describe('Newest related act by signature date, when dates are available.'),
          })
          .describe('Summary for one direction and relation kind.'),
      )
      .optional()
      .describe('Count and newest related act for each direction and relation kind.'),
    record_updated_at: z
      .string()
      .optional()
      .describe('Metadata update date. Later changes to the graph can postdate it.'),
    latest_related_act_date: z
      .string()
      .optional()
      .describe('Newest signature date recorded among related acts.'),
  }),
  async handler(input, ctx) {
    const page = { offset: input.lexml_doctrine_offset, limit: input.lexml_doctrine_limit };
    const { provisionAddress: _, ...result } = await resolve(input.norm, ctx.signal, page);
    if (!result.found)
      return 'lexml' in result && result.lexml.status === 'available'
        ? { ...result, truncated: result.lexml.doctrine.next_offset !== undefined }
        : result;
    const r = result.record;
    const lexml =
      input.include_lexml && r.urn
        ? await ficha(r.urn, ctx.signal, page.offset, page.limit)
        : undefined;
    const dates = r.relations.flatMap((e) => (e.date_signed ? [e.date_signed] : [])).sort();
    return {
      found: true,
      norm: normSummarySchema.parse(r),
      urn: r.urn,
      url: r.url,
      observacao: r.observacao,
      indexacao: r.indexacao,
      classes: r.classes,
      catalogo: r.catalogo,
      publications: r.publications,
      text_versions: r.publications
        .filter((p) => p.has_text)
        .map((p) => ({
          publication_id: p.publication_id,
          version: publicationVersion(p.kind),
          kind: p.kind,
          ...(p.language && { language: p.language }),
        })),
      changes_summary: summarizeChanges(r.relations),
      record_updated_at: r.record_updated_at,
      latest_related_act_date: dates.at(-1),
      ...(result.provision && { provision: result.provision }),
      ...(lexml && { lexml }),
      ...(lexml?.status === 'available' && { truncated: lexml.doctrine.next_offset !== undefined }),
    };
  },
  format: jsonContent,
});
