/** @file src/services/senado/provision-refs.ts — Merges supplemental provision references into Senado relations. */
import { parseProvision } from '../../domain/citations/provision.js';
import { dateSigned } from './decode.js';
import { datedMpTitleKey } from './mp-reissue.js';
import type { ProvisionReference, RawRelation, RelationItem } from './types.js';

function labelKey(value: string): string {
  return value.normalize('NFC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('pt-BR');
}

function edgeKey(id: string, kind: string): string {
  return JSON.stringify([id, labelKey(kind)]);
}

function itemKey(item: RelationItem): string {
  const parsed = parseProvision(item.dispositivo);
  return JSON.stringify([
    parsed?.key ?? labelKey(item.dispositivo),
    parsed?.caputOnly ?? false,
    labelKey(item.action),
  ]);
}

function datedTitle(title: string): string | undefined {
  const last = /\bde\s+(\d{2}\/\d{2}\/\d{4})\s*$/iu.exec(title)?.[1];
  if (last && [...title.matchAll(/\d{2}\/\d{2}\/\d{4}/gu)].length === 1) {
    const parsed = dateSigned.safeParse(last);
    if (parsed.success) return parsed.data;
  }
  return undefined;
}

function normalizeItem(item: RelationItem, normName: string, mpKey: string | undefined) {
  const qualified = /^(.*?)\s+\[([^[\]]+)\]\s*$/u.exec(item.dispositivo);
  const address = qualified?.[1];
  const qualifier = qualified?.[2];
  if (
    address &&
    qualifier &&
    (labelKey(qualifier) === labelKey(normName) ||
      (mpKey !== undefined && datedMpTitleKey(qualifier) === mpKey))
  )
    return {
      ...item,
      dispositivo: address,
      source_address: item.source_address ?? item.dispositivo,
    };
  return { ...item };
}

/** Normalize outgoing provision labels against the related norm that owns them. */
export function normalizeOutgoingProvisions(relation: RawRelation): RawRelation {
  const mpKey = datedMpTitleKey(relation.act_name);
  return {
    ...relation,
    items: relation.items.map((item) => normalizeItem(item, relation.act_name, mpKey)),
  };
}

function referenceItem(reference: ProvisionReference, normName: string, mpKey: string | undefined) {
  const combined = /^(.*?)\s+\(([^()]+)\)\s*$/u.exec(reference.action);
  const item = normalizeItem(
    {
      dispositivo: reference.dispositivo,
      action: combined?.[1]?.trim() || reference.action,
      ...(reference.note && { note: reference.note }),
    },
    normName,
    mpKey,
  );
  return { item, kind: combined?.[2]?.trim() || reference.action };
}

/** Add reference-only evidence once per act, relation kind and normalized provision action. */
export function mergeProvisionReferences(
  vides: RawRelation[],
  references: ProvisionReference[],
  normName: string,
): RawRelation[] {
  const mpKey = datedMpTitleKey(normName);
  const result = vides.map((edge) => ({
    ...edge,
    items: edge.items.map((item) => normalizeItem(item, normName, mpKey)),
  }));
  const indexed = new Map<string, { edge: RawRelation; items: Map<string, RelationItem> }>();
  for (const edge of result) {
    const key = edgeKey(edge.act_id, edge.kind);
    const match = indexed.get(key) ?? { edge, items: new Map<string, RelationItem>() };
    for (const item of edge.items) match.items.set(itemKey(item), item);
    indexed.set(key, match);
  }
  for (const reference of references) {
    const { kind, item } = referenceItem(reference, normName, mpKey);
    const key = edgeKey(reference.act_id, kind);
    let match = indexed.get(key);
    if (!match) {
      const date = datedTitle(reference.act_name);
      const edge: RawRelation = {
        direction: 'changed_by',
        act_id: reference.act_id,
        act_name: reference.act_name,
        kind,
        items: [],
        ...(date && { date_signed: date }),
      };
      result.push(edge);
      match = { edge, items: new Map() };
      indexed.set(key, match);
    }
    const provision = itemKey(item);
    const existing = match.items.get(provision);
    if (existing) {
      if (!existing.note && item.note) existing.note = item.note;
    } else {
      match.edge.items.push(item);
      match.items.set(provision, item);
    }
  }
  return result;
}
