/** @fileoverview Pages the provision-level relations between federal norms and judicial decisions. */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { projectChanges } from '../../../domain/changes/change-graph.js';
import { resolve } from '../../../domain/citations/resolve.js';
import { mirror } from '../../../services/mirror/mirror.js';
import {
  annotations,
  dateRange,
  jsonContent,
  missFields,
  normInput,
  pageInfo,
  pageInput,
  pageOutput,
} from '../contracts.js';

const directions = ['changed_by', 'changes'] as const;
const directionSchema = z.enum([...directions, 'both']);
const viewSchema = z.enum(['by_act', 'by_article']);
const actClassSchema = z.enum([
  'stf_ruling',
  'law',
  'complementary_law',
  'decree',
  'decree_law',
  'provisional_measure',
  'veto_message',
  'resolution',
  'constitutional_amendment',
  'legislative_decree',
  'other',
  'unclassified',
]);
const act = z
  .object({
    direction: z
      .enum(directions)
      .describe('Whether this act affects the selected norm or is affected by it.'),
    act_id: z.string().describe('Senado norm ID of the related act.'),
    act_name: z.string().describe('Portuguese title of the related act.'),
    date_signed: z.string().optional().describe('Signature date when recorded.'),
    date_published: z.string().optional().describe('Publication date when recorded.'),
    kind: z.string().describe('Portuguese relation label from Senado.'),
    note: z.string().optional().describe('Portuguese note on the relationship when recorded.'),
    publication: z
      .object({
        id: z.string().optional().describe('Senado publication ID when recorded.'),
        kind_code: z.string().optional().describe('Senado publication kind when recorded.'),
        name: z.string().optional().describe('Publication label when recorded.'),
        page: z.string().optional().describe('Printed page when recorded.'),
        column: z.string().optional().describe('Printed column when recorded.'),
        official_url: z
          .string()
          .optional()
          .describe('Recorded official publication URL when available.'),
      })
      .optional()
      .describe('Publication metadata attached to the related act.'),
    complementary_act: z
      .object({
        id: z.string().describe('Senado norm ID of the companion act.'),
        name: z
          .string()
          .optional()
          .describe('Portuguese title of the companion act when recorded.'),
      })
      .optional()
      .describe('Companion act identified by the Senado relation.'),
    sigla: z.string().optional().describe('Senado type code of the related act when available.'),
    act_class: actClassSchema.describe(
      'Legislative or judicial class of the related act, or unclassified when evidence is insufficient.',
    ),
    items: z
      .array(
        z
          .object({
            address: z
              .string()
              .describe(
                'Normalized provision address when recognized, otherwise the source address.',
              ),
            senado_address: z
              .string()
              .describe('Original Portuguese provision address as recorded by Senado.'),
            action: z.string().describe('Exact Portuguese item action label.'),
            changes_text: z.boolean().describe('Whether the recorded action changes wording.'),
            note: z
              .string()
              .optional()
              .describe('Portuguese note on this provision when recorded.'),
          })
          .describe('A relation affecting one provision.'),
      )
      .describe('Provision actions, empty for a whole-norm relation.'),
  })
  .describe('One related act and its recorded provision actions.');

export const getChanges = tool('brlaw_get_changes', {
  description:
    'Trace acts affecting a federal norm, or earlier norms it changed. Group by act or provision, filter by dates, STF ruling class or Senado action, and continue with next_offset.',
  annotations,
  errors: [
    {
      reason: 'invalid_range',
      code: JsonRpcErrorCode.InvalidParams,
      thrownBy: 'service',
      when: 'The start signature date follows the end date.',
      recovery: 'Set date_from on or before date_to.',
    },
    {
      reason: 'invalid_selector',
      code: JsonRpcErrorCode.InvalidParams,
      thrownBy: 'service',
      when: 'A citation component is outside Senado’s accepted range.',
      recovery: 'Check the four-digit signature year or use a Senado ID.',
    },
    {
      reason: 'page_changed',
      code: JsonRpcErrorCode.Conflict,
      thrownBy: 'service',
      when: 'The selected norm, filters or result set changed between pages.',
      recovery: 'Request the first page again without page_token.',
    },
    {
      reason: 'upstream_rate_limited',
      code: JsonRpcErrorCode.RateLimited,
      thrownBy: 'service',
      when: 'Senado limits requests for the norm or a related act.',
      recovery: 'Wait for the source rate limit to clear, then retry the history lookup.',
      retryable: true,
    },
  ],
  input: z.object({
    norm: normInput,
    direction: directionSchema
      .default('changed_by')
      .describe(
        'changed_by for later acts affecting this norm, changes for earlier affected norms, or both.',
      ),
    view: viewSchema
      .default('by_act')
      .describe('by_act groups by related act. by_article groups by affected norm and provision.'),
    actions: z
      .array(z.string())
      .optional()
      .describe('Exact Portuguese item action labels, such as Revogação.'),
    relation_kinds: z
      .array(z.string())
      .optional()
      .describe('Exact Portuguese relation labels from brlaw_list_reference.'),
    act_classes: z
      .array(actClassSchema)
      .optional()
      .describe(
        'Classes of related acts to include. Add unclassified to include acts without enough classification evidence. other covers known classes outside the listed categories.',
      ),
    date_from: z.iso
      .date()
      .optional()
      .describe('Inclusive earliest signature date in YYYY-MM-DD form.'),
    date_to: z.iso
      .date()
      .optional()
      .describe('Inclusive latest signature date in YYYY-MM-DD form.'),
    ...pageInput,
  }),
  output: z.object({
    ...missFields,
    ...z.object(pageOutput).partial().shape,
    norm_id: z.string().optional().describe('Senado ID of the selected norm.'),
    filters: z
      .object({
        direction: directionSchema.describe('Effective relationship direction.'),
        view: viewSchema.describe('Effective grouping of related acts.'),
        actions: z.array(z.string()).optional().describe('Requested Portuguese action labels.'),
        relation_kinds: z
          .array(z.string())
          .optional()
          .describe('Requested Portuguese relation labels.'),
        act_classes: z
          .array(actClassSchema)
          .optional()
          .describe('Requested classes of related acts.'),
        date_from: z.iso.date().optional().describe('Earliest requested signature date.'),
        date_to: z.iso.date().optional().describe('Latest requested signature date.'),
      })
      .optional()
      .describe('Effective direction, view and selection filters.'),
    rows: z
      .array(
        z
          .union([
            act,
            z
              .object({
                norm_id: z.string().describe('Senado ID of the affected norm.'),
                address: z
                  .string()
                  .nullable()
                  .describe('Affected provision address, or null for a whole-norm relation.'),
                acts: z.array(act).describe('Acts affecting this provision or whole norm.'),
              })
              .describe('Related acts grouped by affected norm and provision.'),
          ])
          .describe('One related act or one group of acts for an affected provision.'),
      )
      .optional()
      .describe('Paged relations grouped by act or provision.'),
    unclassified_count: z
      .int()
      .nonnegative()
      .optional()
      .describe(
        'Number of distinct related act IDs without enough classification evidence, after other filters and before the class filter.',
      ),
    filter_may_exclude_unclassified: z
      .boolean()
      .optional()
      .describe(
        'Whether the requested class filter omits candidate acts whose actual class is unknown.',
      ),
  }),
  async handler(input, ctx) {
    dateRange(input.date_from, input.date_to);
    const hit = await resolve(input.norm, ctx.signal);
    if (!hit.found) return hit;
    const { norm: _norm, limit, offset, page_token, ...filters } = input;
    const record = hit.record;
    const relations = record.relations.filter(
      (e) => filters.direction === 'both' || e.direction === filters.direction,
    );
    const ids = [...new Set(relations.map((e) => e.act_id))];
    const identities = new Map((await mirror.getByIds(ids, ctx.signal)).map((r) => [r.id, r]));
    const { rows: all, unclassified_count } = projectChanges(record, filters, identities);
    const filter_may_exclude_unclassified = Boolean(
      unclassified_count &&
        filters.act_classes?.length &&
        !filters.act_classes.includes('unclassified'),
    );
    const rows = all.slice(offset, offset + Math.min(limit, 200));
    return {
      found: true,
      norm_id: record.id,
      filters,
      rows,
      unclassified_count,
      filter_may_exclude_unclassified,
      ...pageInfo(
        { limit, offset, page_token },
        ['brlaw_get_changes', record.id, filters, all, unclassified_count],
        all.length,
        rows.length,
      ),
    };
  },
  format: jsonContent,
});
