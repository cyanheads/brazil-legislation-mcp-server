/** @fileoverview Projects Senado relation edges into amendment history and dated text evidence. */
import type { NormRecord, NormSummary, RawRelation } from '../../services/senado/types.js';
import { type ProvisionAddress, parseProvision } from '../citations/provision.js';

/** Recorded item actions used to identify changes to wording. Interpretation and veto are distinct. */
export const textChangingActions = [
  'Alteração',
  'Acréscimo',
  'Revogação',
  'Revogação de Parte do Texto',
  'Renumeração',
  'Encerramento de Vigência',
  'Declarado Não Recepcionado pela Constituição',
] as const;
const wording: ReadonlySet<string> = new Set(textChangingActions);
const order = new Intl.Collator('pt-BR', { numeric: true });

const classes = [
  [
    'stf_ruling',
    /^(?:ADI|ADCon|ADO|ADPF)$/u,
    /^Acórdão (?:da|na) (?:Ação (?:Direta de Inconstitucionalidade|Declaratória de Constitucionalidade)|Arguição de Descumprimento de Preceito Fundamental)/iu,
  ],
  ['provisional_measure', /^MPV(?:-|$)/u, /^Medida Provisória\b/iu],
  ['veto_message', /^MSV/u, /^Mensagem de Veto\b/iu],
  ['constitutional_amendment', /^(?:EMC|EMR|ECR)(?:-|$)/u, /^Emenda Constitucional\b/iu],
  ['legislative_decree', /^DLG(?:-|$)/u, /^Decreto Legislativo\b/iu],
  ['decree_law', /^DEL(?:-|$)/u, /^Decreto[- ]Lei\b/iu],
  ['decree', /^DEC(?:-|$)/u, /^Decreto\b/iu],
  ['complementary_law', /^LCP(?:-|$)/u, /^Lei Complementar\b/iu],
  ['law', /^(?:LEI|LDL)(?:-|$)/u, /^Lei\b/iu],
  ['resolution', /^(?:RSF|RCD|RCN)(?:-|$)/u, /^Resolução\b/iu],
] as const;

export function actClass(
  name: string,
  sigla?: string,
): (typeof classes)[number][0] | 'other' | 'unclassified' {
  return (
    classes.find(([, type, title]) => (sigla ? type.test(sigla) : title.test(name)))?.[0] ??
    (sigla ? 'other' : 'unclassified')
  );
}

export function summarizeChanges(edges: RawRelation[]) {
  const groups = new Map<
    string,
    {
      direction: RawRelation['direction'];
      kind: string;
      count: number;
      newest?: { id: string; name: string; date: string };
    }
  >();
  for (const edge of edges) {
    const key = JSON.stringify([edge.direction, edge.kind]);
    const group = groups.get(key) ?? { direction: edge.direction, kind: edge.kind, count: 0 };
    group.count++;
    if (edge.date_signed && (!group.newest || group.newest.date < edge.date_signed)) {
      group.newest = { id: edge.act_id, name: edge.act_name, date: edge.date_signed };
    }
    groups.set(key, group);
  }
  return [...groups.values()];
}

/** Dates describe the related acts recorded after the source date, independent of legal effect. */
export function changesAfter(record: NormRecord, date: string) {
  return record.relations
    .flatMap((edge) => {
      const actDate = edge.date_published ?? edge.date_signed;
      if (edge.direction !== 'changed_by' || !actDate || actDate <= date) return [];
      const items = edge.items.filter((item) => wording.has(item.action));
      return items.length
        ? [
            {
              id: edge.act_id,
              name: edge.act_name,
              date: actDate,
              date_basis: edge.date_published ? 'publication' : 'signature',
              provisions: items,
            },
          ]
        : [];
    })
    .sort((a, b) => b.date.localeCompare(a.date));
}

/** A same-day conflict or a later amendment prevents inferring that an absent provision was revoked. */
export function revokingAct(record: NormRecord, address: string, date: string) {
  const key = parseProvision(address)?.key;
  if (!key) return;
  const history = record.relations
    .flatMap((edge) => {
      const day = edge.date_published ?? edge.date_signed;
      if (edge.direction !== 'changed_by' || !day || day > date) return [];
      return edge.items
        .filter((i) => wording.has(i.action) && parseProvision(i.dispositivo)?.key === key)
        .map((i) => ({ id: edge.act_id, name: edge.act_name, date: day, action: i.action }));
    })
    .sort((a, b) => b.date.localeCompare(a.date));
  const last = history[0];
  if (
    last?.action !== 'Revogação' ||
    history.some((i) => i.date === last.date && i.action !== last.action)
  )
    return;
  return { id: last.id, name: last.name, date: last.date };
}

export interface ChangeFilters {
  act_classes?: string[] | undefined;
  actions?: string[] | undefined;
  date_from?: string | undefined;
  date_to?: string | undefined;
  direction: RawRelation['direction'] | 'both';
  relation_kinds?: string[] | undefined;
  view: 'by_act' | 'by_article';
}

function containsProvision(
  wanted: ProvisionAddress,
  actual: ProvisionAddress,
  source: string,
  standaloneAdct: boolean,
): boolean {
  // A standalone annex is parsed as a component while its internal articles use a scope.
  if (
    !wanted.scope &&
    wanted.components.length === 1 &&
    wanted.components[0]?.kind === 'annex' &&
    actual.scope === wanted.address.toUpperCase()
  )
    return true;
  const wantedScope = standaloneAdct && wanted.scope === 'ADCT' ? undefined : wanted.scope;
  const actualScope = standaloneAdct && actual.scope === 'ADCT' ? undefined : actual.scope;
  return (
    wantedScope === actualScope &&
    wanted.components.every((part, index) => {
      const candidate = actual.components[index];
      if (!candidate) return false;
      // The canonical parser omits caput before a child component.
      if (part.kind === 'caput' && /\bcaput\b/iu.test(source)) return true;
      return part.kind === candidate.kind && part.value === candidate.value;
    })
  );
}

/** Groups outgoing provisions under their actual target and scopes only placed incoming items. */
export function projectChanges(
  record: NormRecord,
  filters: ChangeFilters,
  identities: Map<string, NormSummary>,
  provision?: ProvisionAddress,
) {
  const unclassified = new Set<string>();
  let omittedUnplaced = false;
  const byAct = record.relations
    .flatMap((edge) => {
      if (filters.direction !== 'both' && filters.direction !== edge.direction) return [];
      if (filters.date_from && (!edge.date_signed || edge.date_signed < filters.date_from))
        return [];
      if (filters.date_to && (!edge.date_signed || edge.date_signed > filters.date_to)) return [];
      if (filters.relation_kinds?.length && !filters.relation_kinds.includes(edge.kind)) return [];
      const sigla = identities.get(edge.act_id)?.type;
      const classification = actClass(edge.act_name, sigla);
      const includesClass =
        !filters.act_classes?.length || filters.act_classes.includes(classification);
      // Outgoing provision addresses belong to the related act.
      const standaloneAdct = record.type === 'ADCT' && edge.direction === 'changed_by';
      if (provision && !edge.items.length && !filters.actions?.length)
        omittedUnplaced ||= includesClass;
      const items = edge.items
        .filter((i) => !filters.actions?.length || filters.actions.includes(i.action))
        .flatMap((item) => {
          const address = parseProvision(item.dispositivo);
          if (provision) {
            if (!address) {
              omittedUnplaced ||= includesClass;
              return [];
            }
            if (!containsProvision(provision, address, item.dispositivo, standaloneAdct)) return [];
          }
          return [
            {
              address: address?.address ?? item.source_address ?? item.dispositivo,
              senado_address: item.source_address ?? item.dispositivo,
              action: item.action,
              changes_text: wording.has(item.action),
              ...(item.note && { note: item.note }),
            },
          ];
        });
      if ((provision || filters.actions?.length) && items.length === 0) return [];
      if (classification === 'unclassified') unclassified.add(edge.act_id);
      if (!includesClass) return [];
      return [{ ...edge, ...(sigla && { sigla }), act_class: classification, items }];
    })
    .sort(
      (a, b) =>
        (b.date_signed ?? '').localeCompare(a.date_signed ?? '') ||
        a.direction.localeCompare(b.direction) ||
        order.compare(a.act_id, b.act_id),
    );
  const summary = { unclassified_count: unclassified.size, omittedUnplaced };
  if (filters.view === 'by_act') return { rows: byAct, ...summary };
  type Act = (typeof byAct)[number];
  const groups = new Map<
    string,
    { norm_id: string; address: string | null; acts: Act[]; sort: string }
  >();
  for (const act of byAct) {
    const normId = act.direction === 'changed_by' ? record.id : act.act_id;
    const add = (address: string | null, sort: string, items: Act['items']) => {
      const parsed = address ? parseProvision(address) : undefined;
      const key = JSON.stringify([normId, parsed?.key ?? address]);
      const group = groups.get(key) ?? {
        norm_id: normId,
        address,
        sort: parsed?.key ?? sort,
        acts: [],
      };
      group.acts.push({ ...act, items });
      groups.set(key, group);
    };
    if (!act.items.length) add(null, '', []);
    for (const [address, items] of Map.groupBy(act.items, (item) => item.address))
      add(address, items[0]?.senado_address ?? address, items);
  }
  const rows = [...groups.values()]
    .sort((a, b) => order.compare(a.norm_id, b.norm_id) || order.compare(a.sort, b.sort))
    .map(({ sort: _, ...group }) => group);
  return { rows, ...summary };
}
