/** @fileoverview Projects Senado relation edges into amendment history and dated text evidence. */
import type { NormRecord, NormSummary, RawRelation } from '../../services/senado/types.js';
import {
  componentValue,
  formatProvision,
  type ProvisionAddress,
  parseProvision,
  scopeKey,
} from '../citations/provision.js';

/** Recorded item actions used as evidence of text changes or loss of force. */
export const textChangingActions = [
  'Alteração',
  'Acréscimo',
  'Revogação',
  'Revogação de Parte do Texto',
  'Renumeração',
  'Encerramento de Vigência',
  'Declarado Não Recepcionado pela Constituição',
  'Supressão',
  'Revogação por consolidação',
  'Revogação com ressalva',
  'Alteração de Parte do Texto',
  'Retificação com sentido de alteração',
  'Retificação de Texto',
  'Revigoração',
  'Revigoração de Parte do Texto',
  'Revigoração Temporária',
  'Revigorado Temporariamente',
  'Restauração de Texto',
  'Restaura',
  'Repristinação',
  'Renomeado',
  'Rótulo Renomeado',
  'Reposicionada',
  'Restauração de Numeração',
  'Vigência Encerrada',
  'Não Recepcionado pela Constituição',
  'Parte de Texto Não Recepcionado pela Constituição',
  'Parte do Texto Declarado Não Recepcionado pela Constituição',
] as const;
const wording: ReadonlySet<string> = new Set(textChangingActions);
const explicitRevocations: ReadonlySet<string> = new Set([
  'Revogação',
  'Revogação por consolidação',
]);
/**
 * Relation kinds that revoke the whole norm outright; Senado records them without provision items.
 * Conditional, partial, provisional, vetoed and contrary-provision revocations are not counted.
 */
const wholeNormRevocations: ReadonlySet<string> = new Set([
  'Declaração de Revogação Permanente da Norma no Todo',
  'Declaração de Revogação por Consolidação da Norma no Todo',
  'Declaração de Revogação Provisória com Efeito de Revogação Permanente da Norma no Todo',
]);
/** Relation kinds that restore the whole norm, cancelling an earlier revocation in full. */
const wholeNormRestorations: ReadonlySet<string> = new Set([
  'Declaração de Revigoração Permanente da Norma no Todo',
  'Declaração de Revigoração Provisória da Norma no Todo',
  'Declaração de Revigoração Temporária da Norma no Todo',
  'Declaração de Repristinação',
  'Declaração de Restabelecimento de Efeitos da Norma no Todo',
  'Declaração de Retirada de Efeito de Declaração de Revogação da Norma no Todo',
]);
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

const outcomes = new Map<string, 'expired' | 'rejected' | 'converted' | 'prejudiced'>([
  ['Declaração de Vigência Encerrada', 'expired'],
  ['Declaração de Rejeição', 'rejected'],
  ['Declaração de Conversão em Lei', 'converted'],
  ['Declaração de Conversão em Lei com Alteração', 'converted'],
  ['Declaração de Conversão em Lei sem Alteração', 'converted'],
  ['Declaração de Prejudicialidade', 'prejudiced'],
]);

function outcomeOf(record: NormRecord, edge: RawRelation) {
  if (!record.type?.startsWith('MPV') || edge.direction !== 'changed_by') return;
  return outcomes.get(edge.kind);
}

function wholeNormAct(edge: RawRelation) {
  const day = edge.date_published ?? edge.date_signed;
  return {
    id: edge.act_id,
    name: edge.act_name,
    ...(day && { date: day }),
    date_basis: edge.date_published
      ? ('publication' as const)
      : edge.date_signed
        ? ('signature' as const)
        : ('unknown' as const),
    kind: edge.kind,
    ...(edge.note && { note: edge.note }),
  };
}

/** Latest recorded disposition of an MP, independent of its text and revocation history. */
export function measureOutcome(record: NormRecord) {
  if (!record.type?.startsWith('MPV')) return;
  return record.relations
    .flatMap((edge) => {
      const outcome = outcomeOf(record, edge);
      return outcome ? [{ ...wholeNormAct(edge), outcome }] : [];
    })
    .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '') || order.compare(a.id, b.id))[0];
}

/** Edition comparisons use publication first, version intervals use signature first. */
export function changesAfter(
  record: NormRecord,
  date: string,
  priority: 'publication' | 'signature' = 'publication',
) {
  const revokedInFull = record.relations.some(
    (edge) => edge.direction === 'changed_by' && wholeNormRevocations.has(edge.kind),
  );
  return record.relations
    .flatMap((edge) => {
      const publication = edge.date_published && (priority === 'publication' || !edge.date_signed);
      const actDate = publication ? edge.date_published : edge.date_signed;
      if (edge.direction !== 'changed_by' || !actDate || actDate <= date) return [];
      const items = edge.items.filter((item) => wording.has(item.action));
      const wholeNorm =
        outcomeOf(record, edge) ||
        wholeNormRevocations.has(edge.kind) ||
        (revokedInFull && wholeNormRestorations.has(edge.kind));
      return items.length || wholeNorm
        ? [
            {
              id: edge.act_id,
              name: edge.act_name,
              date: actDate,
              date_basis: publication ? ('publication' as const) : ('signature' as const),
              ...(edge.note && { relation_note: edge.note }),
              provisions: items,
            },
          ]
        : [];
    })
    .sort((a, b) => b.date.localeCompare(a.date));
}

/**
 * The latest revocation of the whole norm, on or before `date` when given, unless a restoration not
 * provably earlier cancels it. An undated revocation is reported without a date, and never as of one.
 */
export function normRevocation(record: NormRecord, date?: string) {
  const events = record.relations.flatMap((edge) => {
    const revokes = wholeNormRevocations.has(edge.kind);
    if (edge.direction !== 'changed_by' || !(revokes || wholeNormRestorations.has(edge.kind)))
      return [];
    const day = edge.date_published ?? edge.date_signed;
    if (date && (day ? day > date : revokes)) return [];
    return [{ edge, day, revokes }];
  });
  const [last] = events
    .filter((event) => event.revokes)
    .sort(
      (a, b) =>
        (b.day ?? '').localeCompare(a.day ?? '') || order.compare(a.edge.act_id, b.edge.act_id),
    );
  if (
    !last ||
    events.some((event) => !event.revokes && (!event.day || !last.day || event.day >= last.day))
  )
    return;
  return wholeNormAct(last.edge);
}

/**
 * A same-day conflict or a later amendment prevents inferring that an absent provision was revoked.
 * The provision's own items decide first (`basis: 'provision'`). A revocation in full of the norm
 * (`basis: 'norm'`) applies when they decide nothing and none of them is dated on or after it, and
 * only to a provision the norm is known to hold: `printed` in the served text in any form, struck
 * wording included, or carrying its own items by `date`. An address the norm never had stays
 * unrevoked.
 */
export function revokingAct(
  record: NormRecord,
  address: string,
  date: string,
  { printed }: { printed: boolean },
): { basis: 'provision' | 'norm'; act: { id: string; name: string; date: string } } | undefined {
  const wanted = parseProvision(address);
  if (!wanted) return;
  const standaloneAdct = record.type === 'ADCT';
  const key = formatProvision(wanted.components, provisionScope(wanted.scope, standaloneAdct)).key;
  const history = record.relations
    .flatMap((edge) => {
      const day = edge.date_published ?? edge.date_signed;
      if (edge.direction !== 'changed_by' || !day || day > date) return [];
      return edge.items
        .filter((item) => {
          if (!wording.has(item.action)) return false;
          const actual = parseProvision(item.dispositivo);
          if (!actual) return false;
          const scope = provisionScope(actual.scope, standaloneAdct);
          if (formatProvision(actual.components, scope).key === key) return true;
          return (
            !actual.caputOnly &&
            actual.components.at(-1)?.kind === 'caput' &&
            formatProvision(actual.components.slice(0, -1), scope).key === key
          );
        })
        .map((i) => ({ id: edge.act_id, name: edge.act_name, date: day, action: i.action }));
    })
    .sort((a, b) => b.date.localeCompare(a.date));
  const last = history[0];
  if (
    last &&
    explicitRevocations.has(last.action) &&
    !history.some((i) => i.date === last.date && i.action !== last.action)
  )
    return { basis: 'provision', act: { id: last.id, name: last.name, date: last.date } };
  if (!printed && !last) return;
  const whole = normRevocation(record, date);
  if (!whole?.date || (last && last.date >= whole.date)) return;
  return { basis: 'norm', act: { id: whole.id, name: whole.name, date: whole.date } };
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

/** Map explicit main-text aliases and unqualified standalone ADCT addresses to their source scope. */
export function provisionScope(
  scope: string | undefined,
  standaloneAdct: boolean,
): string | undefined {
  if (scope === 'CF' || scope === 'TEXTO PRINCIPAL') return undefined;
  return scopeKey(scope) ?? (standaloneAdct ? 'ADCT' : undefined);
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
    scopeKey(actual.scope) === scopeKey(wanted.address.toUpperCase())
  )
    return true;
  const wantedScope = provisionScope(wanted.scope, standaloneAdct);
  const actualScope = provisionScope(actual.scope, standaloneAdct);
  return (
    wantedScope === actualScope &&
    wanted.components.every((part, index) => {
      const candidate = actual.components[index];
      if (!candidate) return false;
      // The text prints an owner's penalty or infraction line right after its caput.
      if (
        part.kind === 'caput' &&
        (candidate.kind === 'penalty' || candidate.kind === 'infraction')
      )
        return true;
      // Senado can place an inciso under the article caput, which the canonical address omits.
      if (
        part.kind === 'caput' &&
        index === 1 &&
        candidate.kind !== 'paragraph' &&
        /\bcaput\b/iu.test(source)
      )
        return true;
      return part.kind === candidate.kind && componentValue(part) === componentValue(candidate);
    })
  );
}

/** Compare recorded placement with a selector within its norm and provision hierarchy. */
export function provisionRelation(
  wanted: ProvisionAddress,
  actual: ProvisionAddress,
  source: string,
  standaloneAdct: boolean,
): 'same' | 'descendant' | 'enclosing' | undefined {
  if (containsProvision(wanted, actual, source, standaloneAdct)) {
    return wanted.components.length === actual.components.length &&
      wanted.components.at(-1)?.kind === actual.components.at(-1)?.kind
      ? 'same'
      : 'descendant';
  }
  if (
    actual.components.at(-1)?.kind !== 'caput' &&
    containsProvision(actual, wanted, wanted.address, standaloneAdct)
  )
    return 'enclosing';
  return undefined;
}

/** Groups outgoing provisions under their actual target and scopes only placed incoming items. */
export function projectChanges(
  record: NormRecord,
  filters: ChangeFilters,
  identities: Map<string, NormSummary>,
  provision?: ProvisionAddress,
) {
  const unclassified = new Set<string>();
  const annexSelectors = new Map<string, string>();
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
          let scope: 'enclosing' | undefined;
          if (provision) {
            if (!address) {
              omittedUnplaced ||= includesClass;
              return [];
            }
            const relation = provisionRelation(
              provision,
              address,
              item.dispositivo,
              standaloneAdct,
            );
            if (!relation) {
              // Retry the same hierarchy match inside the annex solely to offer a selector.
              if (
                includesClass &&
                !provision.scope &&
                provision.components[0]?.kind === 'article' &&
                address.scope?.startsWith('ANEXO') &&
                address.components[0]?.kind === 'article' &&
                provisionRelation(
                  { ...provision, scope: address.scope },
                  address,
                  item.dispositivo,
                  standaloneAdct,
                )
              )
                annexSelectors.set(
                  provisionScope(address.scope, false) ?? address.scope,
                  `${record.id}, ${address.scope}, ${provision.address}`,
                );
              return [];
            }
            if (relation === 'enclosing') scope = relation;
          }
          return [
            {
              address: address?.address ?? item.source_address ?? item.dispositivo,
              senado_address: item.source_address ?? item.dispositivo,
              action: item.action,
              changes_text: wording.has(item.action),
              ...(scope && { scope }),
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
  const summary = {
    unclassified_count: unclassified.size,
    omittedUnplaced,
    annexSelectors: [...annexSelectors.values()],
  };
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
    for (const items of Map.groupBy(
      act.items,
      (item) => parseProvision(item.address)?.key ?? item.address,
    ).values()) {
      const first = items[0];
      if (first) add(first.address, first.senado_address, items);
    }
  }
  const rows = [...groups.values()]
    .sort((a, b) => order.compare(a.norm_id, b.norm_id) || order.compare(a.sort, b.sort))
    .map(({ sort: _, ...group }) => group);
  return { rows, ...summary };
}

/** Factor only the requested page. The complete projection still binds the continuation token. */
export function changePage(
  rows: ReturnType<typeof projectChanges>['rows'],
  view: ChangeFilters['view'],
) {
  type Act = Extract<(typeof rows)[number], { act_id: string }>;
  const relations: Omit<Act, 'items'>[] = [];
  const indexes = new Map<string, number>();
  return {
    rows: rows.map((row) => {
      if (!('acts' in row)) return row;
      const acts = row.acts.map(({ items, ...metadata }) => {
        // A single act can have multiple relation kinds, notes or publications.
        const key = JSON.stringify(metadata);
        let relation = indexes.get(key);
        if (relation === undefined) {
          relation = relations.length;
          indexes.set(key, relation);
          relations.push(metadata);
        }
        return { relation, items };
      });
      return { ...row, acts };
    }),
    ...(view === 'by_article' && { relations }),
  };
}
