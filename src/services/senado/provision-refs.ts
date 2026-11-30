/** @file src/services/senado/provision-refs.ts — Merges supplemental provision references into Senado relations. */
import { parseProvision } from '../../domain/citations/provision.js';
import { dateSigned } from './decode.js';
import type { ProvisionReference, RawRelation, RelationItem } from './types.js';

function labelKey(value: string): string {
  return value.normalize('NFC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('pt-BR');
}

function edgeKey(id: string, kind: string): string {
  return JSON.stringify([id, labelKey(kind)]);
}

function itemKey(item: RelationItem): string {
  return JSON.stringify([
    parseProvision(item.dispositivo)?.key ?? labelKey(item.dispositivo),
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

function referenceItem(reference: ProvisionReference, normName: string) {
  const qualified = /^(.*?)\s+\[([^[\]]+)\]\s*$/u.exec(reference.dispositivo);
  const address = qualified?.[1];
  const qualifier = qualified?.[2];
  const dispositivo =
    address && qualifier && labelKey(qualifier) === labelKey(normName)
      ? address
      : reference.dispositivo;
  const combined = /^(.*?)\s+\(([^()]+)\)\s*$/u.exec(reference.action);
  const item = {
    dispositivo,
    action: combined?.[1]?.trim() || reference.action,
    ...(dispositivo !== reference.dispositivo && { source_address: reference.dispositivo }),
    ...(reference.note && { note: reference.note }),
  };
  return { item, kind: combined?.[2]?.trim() || reference.action };
}

/** Add reference-only evidence once per act, relation kind and normalized provision action. */
export function mergeProvisionReferences(
  vides: RawRelation[],
  references: ProvisionReference[],
  normName: string,
): RawRelation[] {
  const result = vides.map((edge) => ({ ...edge, items: edge.items.map((item) => ({ ...item })) }));
  const indexed = new Map<string, { edge: RawRelation; items: Map<string, RelationItem> }>();
  for (const edge of result) {
    const key = edgeKey(edge.act_id, edge.kind);
    const match = indexed.get(key) ?? { edge, items: new Map<string, RelationItem>() };
    for (const item of edge.items) match.items.set(itemKey(item), item);
    indexed.set(key, match);
  }
  for (const reference of references) {
    const { kind, item } = referenceItem(reference, normName);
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
