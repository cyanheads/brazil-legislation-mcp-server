/** src/services/text/dated-evidence.ts — Compare Senado relations with a single served edition. */
import { changesAfter, provisionRelation } from '../../domain/changes/change-graph.js';
import { type ProvisionAddress, parseProvision } from '../../domain/citations/provision.js';
import type { NormRecord } from '../senado/types.js';

type PageInput = { acts_limit?: number | undefined; acts_offset?: number | undefined };

/** Match against the full history before paging the remaining norm-wide evidence. */
export function datedEvidence(
  record: NormRecord,
  date: string | undefined,
  priority: 'publication' | 'signature' = 'publication',
) {
  const acts = (date ? changesAfter(record, date, priority) : []).map(({ provisions, ...act }) => ({
    act,
    items: provisions.map(({ dispositivo, source_address, action, note }) => ({
      provision: parseProvision(dispositivo),
      dispositivo,
      item: {
        dispositivo: source_address ?? dispositivo,
        action,
        ...(note !== undefined && { note }),
      },
    })),
  }));

  function forProvision(scoped: ProvisionAddress | undefined) {
    if (!date || scoped?.components[0]?.kind !== 'article') return {};
    const later_changes = acts.flatMap(({ act, items }) =>
      items.flatMap(({ provision, dispositivo, item }) => {
        if (!provision) return [];
        const relation = provisionRelation(scoped, provision, dispositivo, record.type === 'ADCT');
        if (!relation) return [];
        return [
          {
            ...act,
            ...item,
            address: provision.address,
            ...(relation === 'enclosing' && { scope: relation }),
          },
        ];
      }),
    );
    return { later_changes };
  }

  function page(
    { acts_limit = 25, acts_offset = 0 }: PageInput,
    notices: string[],
    selections?: readonly ({ input: string } & ReturnType<typeof forProvision>)[],
  ) {
    if (!date)
      return {
        status: 'unknown' as const,
        reason: 'The served source does not report a comparable date.',
      };
    const limit = Math.min(acts_limit, 200);
    if (limit < acts_limit)
      notices.push('The maximum acts_limit is 200. Returning up to 200 acts.');
    const filtered = selections?.every((selection) => selection.later_changes !== undefined);
    const shown = new Set(
      selections?.flatMap((selection) => selection.later_changes?.map((change) => change.id) ?? []),
    );
    const remaining = acts.flatMap(({ act, items }) => {
      const provisions = items.flatMap(({ provision, item }) => {
        if (filtered && provision) return [];
        return [{ ...item, ...(provision && { address: provision.address }) }];
      });
      if (!provisions.length && items.length) return [];
      shown.add(act.id);
      return [{ ...act, provisions }];
    });
    const other = filtered ? new Set(acts.map(({ act }) => act.id)).size - shown.size : 0;
    if (other)
      notices.push(
        `For the full history, including ${other} other acts, call brlaw_get_changes with norm "${record.id}".`,
      );
    const end = acts_offset + limit;
    return {
      status: 'known' as const,
      total: remaining.length,
      ...(filtered && { other_act_count: other }),
      ...(end < remaining.length && { next_offset: end }),
      acts: remaining.slice(acts_offset, end),
    };
  }
  return { forProvision, page };
}

/** Per-selection evidence is absent when the date or scope is unknown. */
export type SelectionEvidence = ReturnType<ReturnType<typeof datedEvidence>['forProvision']>;
