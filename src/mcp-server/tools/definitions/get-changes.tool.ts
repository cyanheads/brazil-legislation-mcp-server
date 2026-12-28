/** @fileoverview Pages the provision-level relations between federal norms and judicial decisions. */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { changePage, projectChanges } from '../../../domain/changes/change-graph.js';
import { resolveChangeLabels } from '../../../domain/changes/filter-labels.js';
import { parseRequest, resolveRequest } from '../../../domain/citations/resolve.js';
import { mirror } from '../../../services/mirror/mirror.js';
import { getReferenceSnapshot } from '../../../services/mirror/reference.js';
import {
  annotations,
  dateRange,
  jsonContent,
  missFields,
  normInput,
  pageInfo,
  pageInput,
  pageOutput,
  selectorMiss,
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
            changes_text: z
              .boolean()
              .describe(
                'Whether the recorded action is evidence of a text change or loss of force.',
              ),
            scope: z
              .literal('enclosing')
              .optional()
              .describe(
                'The item is recorded on an enclosing provision and may be relevant to the selection. Its placement alone establishes no change to the selection.',
              ),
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
    'Trace acts affecting a federal norm or a selected provision, or earlier norms it changed. Group by act or provision, filter by dates, STF ruling class or Senado action, and continue with next_offset.',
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
      reason: 'invalid_change_direction',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'A provision is supplied for outgoing or bidirectional history.',
      recovery: 'Use direction changed_by for provision history, or pass the norm alone.',
    },
    {
      reason: 'invalid_change_action',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'An item action label is unknown or has multiple case- or accent-insensitive matches.',
      recovery: 'Call brlaw_list_reference with topic actions for exact Senado action labels.',
    },
    {
      reason: 'invalid_relation_kind',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'A relation label is unknown or has multiple case- or accent-insensitive matches.',
      recovery: 'Call brlaw_list_reference with topic relations for exact Senado relation labels.',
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
    norm: normInput.describe(
      'Senado ID, work-level LexML URN (no @, $ or ~ suffix), Portuguese citation, or nickname such as LGPD. For changed_by, optionally append one provision such as Art. 55, Anexo 2 or Anexo 2 Art. 2. Bare articles exclude annexes.',
    ),
    direction: directionSchema
      .default('changed_by')
      .describe(
        'changed_by for later acts affecting this norm, changes for earlier affected norms, or both.',
      ),
    view: viewSchema
      .default('by_act')
      .describe(
        'by_act groups by related act. by_article groups by affected norm and provision, with each act linked to its page’s relations by index.',
      ),
    actions: z
      .array(z.string())
      .optional()
      .describe(
        'Portuguese item action labels from brlaw_list_reference, such as Revogação. Exact spelling wins, otherwise case and accents are ignored for unique matches.',
      ),
    relation_kinds: z
      .array(z.string())
      .optional()
      .describe(
        'Portuguese relation labels from brlaw_list_reference. Exact spelling wins, otherwise case and accents are ignored for unique matches.',
      ),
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
    provision: z.string().optional().describe('Canonical provision selected for incoming history.'),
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
    relations: z
      .array(act.omit({ items: true }).describe('Metadata for one distinct relation on this page.'))
      .optional()
      .describe(
        'Only for by_article. Distinct relations in order of first appearance on this page.',
      ),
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
                acts: z
                  .array(
                    z
                      .object({
                        relation: z
                          .int()
                          .nonnegative()
                          .describe('Zero-based index in this page’s relations.'),
                        items: act.shape.items,
                      })
                      .describe('Actions attributed to one relation.'),
                  )
                  .describe('Acts affecting this provision or whole norm.'),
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
    ctx.signal.throwIfAborted();
    const request = parseRequest(input.norm, true);
    const { provisionAddress: provision } = request;
    if (provision && input.direction !== 'changed_by')
      throw ctx.fail('invalid_change_direction', 'A provision can only scope changed_by history.');
    const { provisionAddress: _, ...hit } = await resolveRequest(request, ctx.signal);
    if (!hit.found) return selectorMiss(hit);
    const { norm: _norm, limit, offset, page_token, ...filters } = input;
    const record = hit.record;
    const selection = { ...filters };
    if (filters.actions?.length || filters.relation_kinds?.length) {
      const ref = await getReferenceSnapshot();
      for (const [field, topic, observed] of [
        [
          'actions',
          'actions',
          () => record.relations.flatMap((edge) => edge.items.map((item) => item.action)),
        ],
        ['relation_kinds', 'relations', () => record.relations.map((edge) => edge.kind)],
      ] as const) {
        const requested = filters[field];
        if (!requested?.length) continue;
        const match = resolveChangeLabels(requested, ref[topic], observed());
        if (!match.valid) {
          const label = JSON.stringify(match.label);
          const message = match.candidates.length
            ? `Ambiguous ${field} label ${label}. Use an exact spelling: ${match.candidates.join(', ')}.`
            : `Unknown ${field} label ${label}.`;
          if (field === 'actions') throw ctx.fail('invalid_change_action', message);
          throw ctx.fail('invalid_relation_kind', message);
        }
        selection[field] = match.labels;
      }
    }
    const relations = record.relations.filter(
      (e) => filters.direction === 'both' || e.direction === filters.direction,
    );
    const ids = [...new Set(relations.map((e) => e.act_id))];
    const identities = new Map((await mirror.getByIds(ids, ctx.signal)).map((r) => [r.id, r]));
    const {
      rows: all,
      unclassified_count,
      omittedUnplaced,
      annexSelectors,
    } = projectChanges(record, selection, identities, provision);
    const filter_may_exclude_unclassified = Boolean(
      unclassified_count &&
        filters.act_classes?.length &&
        !filters.act_classes.includes('unclassified'),
    );
    const rows = all.slice(offset, offset + Math.min(limit, 200));
    const notices = [];
    if (omittedUnplaced)
      notices.push(
        'This scoped history excludes whole-norm relations or unplaced provision items. Request the norm alone to review all recorded changes.',
      );
    for (const selector of annexSelectors)
      notices.push(`For separate annex history with these filters, use norm "${selector}".`);
    if (
      all.length === 0 &&
      (filters.actions?.length ||
        filters.relation_kinds?.length ||
        filters.act_classes?.length ||
        filters.date_from ||
        filters.date_to)
    )
      notices.push(
        annexSelectors.length
          ? 'No changes matched the active filters outside annexes. Broaden or remove the filters to search this provision again.'
          : 'No changes matched the active filters. Broaden or remove the filters and retry.',
      );
    return {
      found: true,
      norm_id: record.id,
      ...(provision && { provision: provision.address }),
      filters,
      ...changePage(rows, filters.view),
      unclassified_count,
      filter_may_exclude_unclassified,
      ...pageInfo(
        { limit, offset, page_token },
        [
          'brlaw_get_changes',
          record.id,
          filters,
          all,
          unclassified_count,
          ...(provision ? [provision.key, omittedUnplaced, ...annexSelectors] : []),
        ],
        all.length,
        rows.length,
        notices,
      ),
    };
  },
  format: jsonContent,
});
