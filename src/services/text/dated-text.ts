/** src/services/text/dated-text.ts — Resolve provision labels and wording on a recorded date. */
import { load } from 'cheerio';
import { provisionScope } from '../../domain/changes/change-graph.js';
import {
  formatProvision,
  type ProvisionAddress,
  parseProvision,
} from '../../domain/citations/provision.js';
import { invalidResponse } from '../senado/request.js';
import type { NormRecord } from '../senado/types.js';
import type { datedEvidence, SelectionEvidence } from './dated-evidence.js';
import { type NormasPart, normasRecord, type RecordedVersion } from './normas-record.js';
import { render } from './parse-text.js';

type Metadata = ReturnType<typeof provenance>;
export type DatedSelection = SelectionEvidence & {
  input: string;
  address?: string;
} & (
    | ({
        status: 'found';
        markdown: string;
        descendants?: ({ address: string } & Metadata)[];
      } & Metadata)
    | ({ status: 'not_found'; reason: string } & Partial<Metadata>)
  );

function provenance(record: NormRecord, version: RecordedVersion, articleNote?: string) {
  const amended = version.legislationConsolidates;
  const url = amended?.['@id'];
  const notes = new Set<string>();
  if (amended?.name) {
    for (const edge of record.relations) {
      if (edge.direction === 'changed_by' && edge.act_name === amended.name && edge.note)
        notes.add(edge.note);
    }
  }
  const note = [...new Set([articleNote, version.publisherNote].filter(Boolean))].join('\n\n');
  return {
    valid_from: version.from,
    ...('to' in version && { valid_to: version.to }),
    ...(amended && {
      amended_by: { ...(amended.name && { name: amended.name }), ...(url && { url }) },
    }),
    ...(note && { note }),
    ...(notes.size && { relation_notes: [...notes] }),
  };
}

function effectiveVersion(part: NormasPart, date: string) {
  let chosen: RecordedVersion | undefined;
  for (const version of part.workExample) {
    if (version.from > date || ('to' in version && version.to < date)) continue;
    if (!chosen || chosen.from <= version.from) chosen = version;
  }
  return chosen;
}

function suppressed(version: RecordedVersion) {
  return (
    version.legislationType === 'Suppression_Version' ||
    version.legislationType === 'Suppression_By_Moviment_Version' ||
    version.text === '(Suprimido)' ||
    version.text === '(Suprimida)'
  );
}

function wording(text: string) {
  const $ = load(text, {}, false);
  $('span').each((_, node) => {
    const href = $(node).attr('xlink:href');
    if (!href?.startsWith('urn:lex:')) return;
    const target = new URL('https://normas.leg.br/');
    target.searchParams.set('urn', href);
    $(node).wrap($('<a>').attr('href', target.href));
  });
  $('lx\\:p').before('<br>');
  return $.root()
    .contents()
    .toArray()
    .map((node) => render($, node, 'https://normas.leg.br/', false))
    .join('')
    .trim();
}

/** Nested article labels in a quoted amendment belong to the amending provision only. */
function quotation(part: NormasPart, date: string): string[] {
  const current = effectiveVersion(part, date);
  if (!current || suppressed(current)) return [];
  const line = [current.name, current.text && wording(current.text)].filter(Boolean).join(' ');
  return [...(line ? [line] : []), ...part.hasPart.flatMap((child) => quotation(child, date))];
}

type Entry = {
  address: ProvisionAddress;
  label: string;
  version: RecordedVersion;
  note?: string;
  quotes: NormasPart[];
};

/** A renumbering can leave the old identifier in place. Read the label from the selected version. */
function labelOf(part: NormasPart, version: RecordedVersion) {
  if (version.name) return version.name;
  return part.workExample.findLast((row) => row.from <= version.from && row.name)?.name;
}

function provisionIndex(parts: NormasPart[], date: string, requested: Set<string>) {
  const entries = new Map<string, Entry>();
  let covered = false;
  function put(entry: Entry) {
    const old = entries.get(entry.address.key);
    if (old) {
      if (suppressed(entry.version) !== suppressed(old.version)) {
        if (suppressed(entry.version)) return;
      } else if (old.version.from > entry.version.from) return;
    }
    entries.set(entry.address.key, entry);
  }
  function visit(part: NormasPart, parent?: Entry) {
    if (
      part.legislationType === 'bloco.de.alteracao' ||
      part.legislationType === 'bloco de alteração'
    ) {
      parent?.quotes.push(part);
      return;
    }
    if (part.legislationType === 'artigo') {
      const caput = part.hasPart.find((child) => child.legislationType === 'caput');
      if (!caput?.workExample.some((v) => v.text)) return;
      covered = true;
      const article = effectiveVersion(part, date);
      const version = effectiveVersion(caput, date);
      if (!article || !version) return;
      const label = labelOf(part, article);
      const address = label && parseProvision(label);
      if (!address) throw invalidResponse('normas_leg');
      if (!requested.has(address.components[0]?.value ?? '')) return;
      const entry: Entry = {
        address,
        label,
        version,
        quotes: [],
        ...(article.publisherNote && { note: article.publisherNote }),
      };
      put(entry);
      for (const child of part.hasPart) {
        if (child === caput) {
          for (const nested of child.hasPart) visit(nested, entry);
        } else visit(child, entry);
      }
      return;
    }
    if (!parent) {
      for (const child of part.hasPart) visit(child);
      return;
    }
    const version = effectiveVersion(part, date);
    if (!version) return;
    const label = labelOf(part, version)?.trim();
    if (!label) throw invalidResponse('normas_leg');
    const token = label.endsWith('–') || label.endsWith('-') ? label.slice(0, -1).trimEnd() : label;
    const address = parseProvision(`${parent.address.address}, ${token}`);
    if (!address) throw invalidResponse('normas_leg');
    const entry: Entry = { address, label, version, quotes: [] };
    put(entry);
    for (const child of part.hasPart) visit(child, entry);
  }
  for (const part of parts) visit(part);
  return covered ? entries : undefined;
}

function line(entry: Entry, date: string) {
  const { label, version, quotes } = entry;
  if (!version.text) throw invalidResponse('normas_leg');
  const content = wording(version.text);
  const quoted = quotes.flatMap((part) => quotation(part, date)).map((text) => `> ${text}`);
  return [`${label} ${content}`, ...quoted].join('\n\n');
}

/** Load one complete document for a batch of selectors. Never substitute current wording. */
export async function datedText(
  record: NormRecord,
  date: string,
  inputs: string[],
  changes: ReturnType<typeof datedEvidence>,
  signal: AbortSignal,
) {
  const source = await normasRecord(record, signal);
  if (!source) return;
  const { parts, ...metadata } = source;
  const targets = inputs.map((input) => ({ input, wanted: parseProvision(input) }));
  const requested = new Set(targets.flatMap(({ wanted }) => wanted?.components[0]?.value ?? []));
  const entries = provisionIndex(parts, date, requested);
  if (!entries) return;
  const selections = targets.map(({ input, wanted }): DatedSelection => {
    const base = { input, ...changes.forProvision(wanted) };
    if (!wanted)
      return { ...base, status: 'not_found', reason: 'The provision address was not recognized.' };
    const caput = wanted.components.at(-1)?.kind === 'caput';
    const key = formatProvision(caput ? wanted.components.slice(0, -1) : wanted.components).key;
    const standalone = record.type === 'ADCT';
    const entry =
      provisionScope(wanted.scope, standalone) === provisionScope(undefined, standalone)
        ? entries.get(key)
        : undefined;
    if (!entry)
      return {
        ...base,
        status: 'not_found',
        reason: 'No wording is recorded for this address on the requested date.',
      };
    const evidence = {
      ...base,
      address: wanted.address,
      ...provenance(record, entry.version, entry.note),
    };
    if (suppressed(entry.version))
      return {
        ...evidence,
        status: 'not_found',
        reason:
          'Normas.leg.br records this provision as suppressed or moved on the requested date.',
      };
    const children = caput
      ? []
      : [...entries.values()].filter(
          (row) => row.address.key.startsWith(`${key}/`) && !suppressed(row.version),
        );
    return {
      ...evidence,
      status: 'found',
      markdown: [entry, ...children].map((row) => line(row, date)).join('\n\n'),
      ...(children.length && {
        descendants: children.map((row) => ({
          address: row.address.address,
          ...provenance(record, row.version),
        })),
      }),
    };
  });
  return { ...metadata, selections };
}
