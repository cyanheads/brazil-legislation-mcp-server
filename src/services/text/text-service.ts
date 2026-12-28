/** src/services/text/text-service.ts — Select, compare and read official Brazilian legislative texts. */

import { createHash } from 'node:crypto';
import { invalidParams, McpError } from '@cyanheads/mcp-ts-core/errors';
import { z } from 'zod';
import {
  measureOutcome,
  normRevocation,
  provisionScope,
  revokingAct,
} from '../../domain/changes/change-graph.js';
import {
  componentValue,
  formatProvision,
  type ProvisionAddress,
  parseProvision,
} from '../../domain/citations/provision.js';
import { publication } from '../senado/senado-service.js';
import type { NormRecord, Publication } from '../senado/types.js';
import { datedEvidence, type SelectionEvidence } from './dated-evidence.js';
import { type DatedSelection, datedText } from './dated-text.js';
import { type ParsedText, parseSenadoText, type TextBlock } from './parse-text.js';
import { readPlanalto } from './planalto.js';

export const textRequestSchema = z
  .object({
    as_of: z
      .preprocess(
        (value) => (typeof value === 'string' ? value.trim() || undefined : value),
        z.iso.date().optional(),
      )
      .describe(
        'Recorded Portuguese wording on YYYY-MM-DD from Normas.leg.br, from signature through today in Brasília. Requires articles or a provision in norm. Omit version, publication_id, sections and include_superseded. Does not establish legal effect.',
      ),
    version: z
      .enum(['consolidated', 'as_published'])
      .optional()
      .describe('Text version. Defaults to consolidated. Omit when selecting a publication ID.'),
    publication_id: z
      .string()
      .regex(/^\d+$/)
      .optional()
      .describe('Exact publication ID returned by brlaw_get_norm for this norm.'),
    language: z
      .enum(['pt', 'en', 'fr'])
      .optional()
      .describe(
        'Text language. Defaults to Portuguese or the language of the explicit publication.',
      ),
    articles: z
      .array(z.string().trim().min(1))
      .min(1)
      .optional()
      .describe('Article or provision addresses in request order. The first 10 are processed.'),
    sections: z
      .array(z.string().trim().min(1))
      .min(1)
      .optional()
      .describe(
        'Section IDs from the outline for the same source version. Omit when selecting provisions.',
      ),
    acts_limit: z
      .int()
      .positive()
      .optional()
      .describe('Later acts per page, newest first. Defaults to 25, capped at 200.'),
    acts_offset: z
      .int()
      .nonnegative()
      .optional()
      .describe('Zero-based offset in acts_after_source. Use next_offset for the next page.'),
    include_superseded: z
      .boolean()
      .optional()
      .describe(
        'Prefer Planalto for consolidated Portuguese reads and show struck wording where printed. Exact publication IDs, translations and original editions keep their source. Defaults to false.',
      ),
  })
  .refine(
    (input) => !(input.version && input.publication_id),
    'version and publication_id are mutually exclusive.',
  )
  .refine(
    (input) => !(input.articles && input.sections),
    'articles and sections are mutually exclusive.',
  );

type TextRequest = z.infer<typeof textRequestSchema>;
type Language = NonNullable<TextRequest['language']>;
type Version = NonNullable<TextRequest['version']> | 'publication' | 'as_of';
const sourceKinds = {
  ATMVA: 'senado_compilation',
  ATMVACD: 'camara_compilation',
  ATMVATRA: 'translation',
  PUB: 'as_published',
} as const;
type Source =
  (typeof sourceKinds)[keyof typeof sourceKinds] | 'planalto' | 'publication' | 'normas_leg';
type DateBasis =
  'official_publication' | 'senado_publication_record' | 'planalto_last_modified' | 'as_of';

interface TextSource {
  observed_at: string;
  parsed: ParsedText;
  publication_id?: string;
  served_language: Language;
  served_version: Version;
  source: Source;
  source_date?: string;
  source_date_basis?: DateBasis;
  url: string;
}

type Alternative = Pick<
  Publication,
  'publication_id' | 'kind' | 'has_text' | 'official_url' | 'html_url'
> & {
  language: Language;
};
type Selection =
  | DatedSelection
  | ({ input: string; status: 'found'; markdown: string; address?: string } & SelectionEvidence)
  | ({
      input: string;
      status: 'found';
      address: string;
      separate_texts: { section_id: string; heading: string; markdown: string }[];
    } & SelectionEvidence)
  | { input: string; status: 'found'; same_as_selection: number }
  | ({
      input: string;
      status: 'revoked';
      address: string;
      markdown?: string;
      revoking_act: NonNullable<ReturnType<typeof revokingAct>>['act'];
      reason: string;
    } & SelectionEvidence)
  | ({ input: string; status: 'not_found'; reason: string; markdown?: string } & SelectionEvidence)
  | { input: string; status: 'ambiguous'; candidates: string[] };

interface Section {
  articles?: { first: string; last: string };
  estimated_characters: number;
  heading: string;
  id: string;
}

type Base = {
  requested_version: Version;
  requested_language: Language;
  /** Norm-level evidence, independent of the edition served. */
  norm_revocation?: NonNullable<ReturnType<typeof normRevocation>>;
  measure_outcome?: NonNullable<ReturnType<typeof measureOutcome>>;
  notices: string[];
};
type Served = Base &
  Omit<TextSource, 'parsed'> & {
    acts_after_source: ReturnType<ReturnType<typeof datedEvidence>['page']>;
  };
export type TextResult =
  | (Base & { kind: 'unavailable'; reason: string; alternatives: Alternative[] })
  | (Served & { kind: 'whole'; markdown: string })
  | (Served & { kind: 'outline'; sections: Section[] })
  | (Served & { kind: 'selected'; selections: Selection[]; remaining_articles?: string[] });

const wholeCharacters = 24_000;
const articleCount = 10;
const publicationOrder = new Intl.Collator('en', { numeric: true });

function languageOf(entry: Publication): Language {
  return entry.language ?? 'pt';
}

function alternatives(record: NormRecord): Alternative[] {
  return record.publications.map((row) => ({
    publication_id: row.publication_id,
    kind: row.kind,
    language: languageOf(row),
    has_text: row.has_text,
    ...(row.official_url && { official_url: row.official_url }),
    ...(row.html_url && { html_url: row.html_url }),
  }));
}

function sourceOf(kind: string): Source {
  if (kind === 'ATMVA' || kind === 'ATMVACD' || kind === 'ATMVATRA' || kind === 'PUB')
    return sourceKinds[kind];
  return 'publication';
}

function publicationVersion(source: Source): Version {
  return source === 'as_published' || source === 'publication' ? source : 'consolidated';
}

function selectedRecordDate(entry: Publication, version: Version): string | undefined {
  return version === 'consolidated' ? entry.record_updated_at : entry.date;
}

function selectedPublication(record: NormRecord, kind: string, language: Language) {
  const version = publicationVersion(sourceOf(kind));
  return record.publications
    .filter((entry) => entry.kind === kind && languageOf(entry) === language)
    .sort(
      (a, b) =>
        (selectedRecordDate(b, version) ?? '').localeCompare(
          selectedRecordDate(a, version) ?? '',
        ) || publicationOrder.compare(a.publication_id, b.publication_id),
    );
}

async function fromPublication(
  record: NormRecord,
  entry: Publication,
  notes: string[],
  signal: AbortSignal,
): Promise<TextSource | undefined> {
  const id = entry.publication_id;
  if (!entry.has_text || !entry.binary_id) {
    notes.push(`${entry.kind} publication ${id} has no published HTML.`);
    return undefined;
  }
  let body: Awaited<ReturnType<typeof publication>>;
  try {
    body = await publication(record.id, entry.binary_id, signal);
  } catch (error) {
    signal.throwIfAborted();
    if (!(error instanceof McpError)) throw error;
    notes.push(
      `${entry.kind} publication ${id} was unavailable (${error.data?.reason ?? error.code}).`,
    );
    return undefined;
  }
  const parsed = body && parseSenadoText(body.html, body.url);
  if (!parsed || !body) {
    notes.push(`${entry.kind} publication ${id} did not return a recognizable legal document.`);
    return undefined;
  }
  const source = sourceOf(entry.kind);
  const version = publicationVersion(source);
  const sourceDate = selectedRecordDate(entry, version)?.slice(0, 10);
  return {
    parsed,
    source,
    served_version: version,
    served_language: languageOf(entry),
    url: body.url,
    publication_id: id,
    observed_at: body.observed_at,
    ...(sourceDate && {
      source_date: sourceDate,
      source_date_basis:
        version === 'consolidated' ? 'senado_publication_record' : 'official_publication',
    }),
  };
}

function publicationOrderFor(base: Base, superseded = false) {
  if (base.requested_version === 'as_published')
    return base.requested_language === 'pt' ? ['PUB'] : [];
  if (base.requested_language !== 'pt') return ['ATMVATRA'];
  return superseded
    ? ['planalto', 'ATMVA', 'ATMVACD', 'PUB']
    : ['ATMVA', 'ATMVACD', 'planalto', 'PUB'];
}

async function findText(
  record: NormRecord,
  input: TextRequest,
  entry: Publication | undefined,
  base: Base,
  signal: AbortSignal,
): Promise<TextSource | undefined> {
  if (entry) return fromPublication(record, entry, base.notices, signal);
  if (input.publication_id) return undefined;
  for (const stage of publicationOrderFor(base, input.include_superseded)) {
    if (stage === 'planalto') {
      const page = await readPlanalto(
        record,
        input.include_superseded ?? false,
        base.notices,
        signal,
      );
      if (page)
        return {
          parsed: page.parsed,
          source: 'planalto',
          served_version: 'consolidated',
          served_language: 'pt',
          url: page.url,
          observed_at: page.observed_at,
          ...(page.date && { source_date: page.date, source_date_basis: 'planalto_last_modified' }),
        };
      continue;
    }
    const entries = selectedPublication(record, stage, base.requested_language);
    if (!entries.length)
      base.notices.push(`Senado lists no ${stage} publication for the requested language.`);
    for (const row of entries) {
      const result = await fromPublication(record, row, base.notices, signal);
      if (result) return result;
    }
  }
  return undefined;
}

function render(blocks: TextBlock[]): string {
  return blocks.flatMap((block) => (block.markdown ? [block.markdown] : [])).join('\n\n');
}

function outline(source: Omit<TextSource, 'parsed'>, blocks: TextBlock[]) {
  // Hash the same JSON tuple as the whole Markdown without assembling it.
  const identity = JSON.stringify([source.url, source.publication_id, source.source_date]);
  const hash = createHash('sha256').update(`${identity.slice(0, -1)},"`);
  const ranges: { start: number; end: number; section: Omit<Section, 'id'> }[] = [];
  const pending: {
    level: number;
    offset: number;
    firstArticle: number;
    range: (typeof ranges)[number];
  }[] = [];
  const articles: string[] = [];
  let offset = 0;
  function close(end: number, nextLevel: number) {
    let open = pending.at(-1);
    while (open && open.level >= nextLevel) {
      pending.pop();
      const { range } = open;
      range.end = end;
      range.section.estimated_characters = Math.max(0, offset - open.offset - 2);
      const first = articles[open.firstArticle];
      const last = articles.at(-1);
      if (first && last) {
        range.section.articles = { first, last };
        if (open.level === Infinity) range.section.heading = `Provisions from ${first}`;
      }
      open = pending.at(-1);
    }
  }
  for (const [index, block] of blocks.entries()) {
    const heading = block.heading;
    if (index === 0 || heading) {
      const level = heading?.level ?? Infinity;
      close(index, level);
      const range = {
        start: index,
        end: blocks.length,
        section: { heading: heading?.label ?? 'Ungrouped text', estimated_characters: 0 },
      };
      ranges.push(range);
      pending.push({ level, offset, firstArticle: articles.length, range });
    }
    const provision = block.provision;
    if (
      !block.superseded &&
      provision?.components[0]?.kind === 'article' &&
      provision.components.length === 1
    ) {
      articles.push(provision.address);
      if (block.rangeEnd) articles.push(block.rangeEnd.address);
    }
    offset += block.markdown.length + 2;
    if (index > 0) hash.update('\\n\\n');
    hash.update(JSON.stringify(block.markdown).slice(1, -1));
  }
  close(blocks.length, -Infinity);
  const revision = hash.update('"]').digest('hex').slice(0, 16);
  return ranges.map(({ start, end, section }, index) => ({
    start,
    end,
    section: { ...section, id: `${revision}-${index + 1}` },
  }));
}

function containsArticle(block: TextBlock, value: string) {
  const start = block.provision?.components[0];
  if (start?.kind !== 'article') return false;
  if (start.value === value) return true;
  if (!block.rangeEnd) return false;
  const number = Number(value);
  return number > Number(start.value) && number <= Number(block.rangeEnd.components[0]?.value);
}

/** The latest heading at a visible block owns it. Hidden strike-only blocks have no outline offset. */
function sectionOwners(source: TextSource) {
  const visible = source.parsed.blocks.filter((block) => block.markdown);
  const owners = new Map<TextBlock, Section>();
  const sections = outline(source, visible);
  for (const [i, range] of sections.entries()) {
    const end = sections[i + 1]?.start ?? visible.length;
    for (const block of visible.slice(range.start, end)) owners.set(block, range.section);
  }
  return owners;
}

function selectArticle(
  record: NormRecord,
  input: string,
  source: TextSource,
  historical: boolean,
  changes: ReturnType<typeof datedEvidence>,
  sectionFor: (block: TextBlock) => Section,
): Selection {
  const wanted = parseProvision(input);
  if (!wanted)
    return { input, status: 'not_found', reason: 'The provision address was not recognized.' };
  const standaloneAdct = record.type === 'ADCT';
  const components = wanted.components.filter((part) => part.kind !== 'caput');
  const sameAddress = (block: TextBlock) => {
    const actual = block.provision;
    if (!actual) return false;
    if (
      wanted.scope &&
      provisionScope(wanted.scope, standaloneAdct) !== provisionScope(actual.scope, standaloneAdct)
    )
      return false;
    return (
      components.length === actual.components.length &&
      components.every((part, i) => {
        const printed = actual.components[i];
        return (
          printed &&
          part.kind === printed.kind &&
          (part.kind === 'article'
            ? containsArticle(block, part.value)
            : componentValue(part) === componentValue(printed))
        );
      })
    );
  };
  const blocks = source.parsed.blocks;
  const printed = blocks.flatMap((block, index) =>
    block.provision && block.markdown && sameAddress(block)
      ? [
          {
            index,
            block,
            address: block.rangeEnd
              ? formatProvision(components, block.provision.scope)
              : block.provision,
            markdown: block.markdown,
            superseded: block.superseded,
            noteOnly: block.noteOnly,
          },
        ]
      : [],
  );
  /** Status reads the current text in both modes; struck wording only adds history to the markdown. */
  const current = printed.filter((block) => !block.superseded || block.noteOnly);
  const visible = current.filter((block) => !block.superseded);
  const active = visible.filter((block) => !block.noteOnly);
  const matches = active.length ? active : visible.length ? visible : current;
  const match = matches[0];
  const caput = wanted.components.at(-1)?.kind === 'caput';
  const mainScope = matches.some((item) => item.address.scope === 'ADCT')
    ? 'CF'
    : 'Texto principal';
  const scopes = new Set(matches.map((item) => provisionScope(item.address.scope, standaloneAdct)));
  if (scopes.size > 1) {
    const candidates = [
      ...new Set(
        matches.map(
          ({ address }) =>
            `${address.scope ? address.address : `${mainScope}, ${address.address}`}${caput ? ', caput' : ''}`,
        ),
      ),
    ];
    return { input, status: 'ambiguous', candidates };
  }
  const scoped = selectionScope(wanted, match?.address, blocks, standaloneAdct);
  const scopeOf = (address: ProvisionAddress) => provisionScope(address.scope, standaloneAdct);
  const printedScopes = new Set(printed.map((block) => scopeOf(block.address)));
  /**
   * Every printed instance of the provision, struck ones included, in the selection's scope. An
   * unscoped address without current text reads the one scope its struck wording is printed in.
   */
  const history = printed.filter((block) =>
    scoped ? scopeOf(block.address) === scopeOf(scoped) : printedScopes.size === 1,
  );
  const laterChanges = changes.forProvision(scoped);
  const annex = wanted.components[0]?.kind === 'annex';
  /**
   * Render each anchor with its adjacent struck predecessors (historical mode) and the provisions
   * below it. Ranges never overlap, so a block shared by two anchors prints once.
   */
  const text = (anchors: typeof printed) => {
    const parts: string[] = [];
    let covered = 0;
    for (const { index, address } of anchors) {
      if (index < covered) continue;
      const level = address.components.length;
      const annexLevel = blocks[index]?.heading?.level ?? 0;
      let start = index;
      while (start > covered) {
        const before = blocks[start - 1];
        if (!historical || !before?.superseded || before.provision?.key !== address.key) break;
        start--;
      }
      let end = index + 1;
      for (; end < blocks.length; end++) {
        const next = blocks[end];
        if (!next) continue;
        if (!annex && !next.provision && blocks[end - 1]?.groupedNote) break;
        if (next.superseded && next.provision?.key === address.key) continue;
        if (annex ? next.heading && next.heading.level <= annexLevel : next.signOff || next.heading)
          break;
        if (!annex && next.provision && (caput || next.provision.components.length <= level)) break;
      }
      covered = end;
      const range = blocks.slice(start, end);
      parts.push(
        render(
          annex || historical
            ? range
            : range.filter((block) => !block.superseded || (match?.noteOnly && block.noteOnly)),
        ),
      );
    }
    return parts.join('\n\n');
  };
  if (
    !match ||
    (match.noteOnly &&
      (caput || !hasActiveDescendant(blocks, match.index, match.address.components.length)))
  ) {
    const evidence =
      source.served_version === 'consolidated' &&
      source.served_language === 'pt' &&
      source.source_date &&
      scoped
        ? revokingAct(record, scoped.address, source.source_date, {
            // Mode-independent: struck blocks keep their address even when they print nothing.
            printed: blocks.some(
              (block) =>
                block.provision &&
                sameAddress(block) &&
                scopeOf(block.provision) === scopeOf(scoped),
            ),
          })
        : undefined;
    /** Historical markup adds every struck instance of the provision, in page order, with any surviving note. */
    const markdown = historical ? text(history) : match?.markdown;
    if (evidence)
      return {
        input,
        status: 'revoked',
        address: match ? selectedAddress(wanted, match.address) : wanted.address,
        revoking_act: evidence.act,
        reason:
          evidence.basis === 'norm'
            ? 'Senado records the whole norm revoked on or before the source date.'
            : 'Senado records an explicit revocation before or on the source date.',
        ...(markdown ? { markdown } : {}),
        ...laterChanges,
      };
    if (!match)
      return {
        input,
        status: 'not_found',
        ...(markdown
          ? {
              reason: 'Only struck wording of this provision appears in the served text.',
              markdown,
            }
          : historical && printedScopes.size > 1
            ? {
                reason:
                  'Struck wording of this address appears in more than one scope. Qualify the address with its scope.',
              }
            : { reason: 'No matching provision appears in the served text.' }),
        ...laterChanges,
      };
  }
  const found = {
    input,
    status: 'found' as const,
    address: selectedAddress(wanted, match.address),
    ...laterChanges,
  };
  // A decree and an attached code can restart numbering without an annex heading.
  const article = components[0];
  if (article?.kind === 'article' && matches.length > 1) {
    type Anchor = (typeof matches)[number];
    const runs: [Anchor, ...Anchor[]][] = [];
    let previous: number | undefined;
    for (const anchor of matches) {
      const run = runs.at(-1);
      const restarted =
        previous !== undefined &&
        blocks
          .slice(previous + 1, anchor.index)
          .some(
            (block) =>
              !block.superseded &&
              block.provision?.components.length === 1 &&
              block.provision.components[0]?.kind === 'article' &&
              !containsArticle(block, article.value),
          );
      if (!run || restarted) runs.push([anchor]);
      else run.push(anchor);
      previous = anchor.index;
    }
    if (runs.length > 1)
      return {
        ...found,
        separate_texts: runs.map((run) => {
          const { id, heading } = sectionFor(run[0].block);
          return { section_id: id, heading, markdown: text(run) };
        }),
      };
  }
  return { ...found, markdown: historical && match.noteOnly ? text(history) : text(matches) };
}

function hasActiveDescendant(blocks: TextBlock[], index: number, depth: number): boolean {
  for (const block of blocks.values().drop(index + 1)) {
    if (block.signOff || (block.heading && block.heading.level < 6)) return false;
    if (!block.provision) continue;
    if (block.provision.components.length <= depth) return false;
    if (!block.superseded && !block.noteOnly) return true;
  }
  return false;
}

function selectedAddress(wanted: ProvisionAddress, printed: ProvisionAddress): string {
  return wanted.components.at(-1)?.kind === 'caput'
    ? formatProvision(wanted.components, printed.scope ?? wanted.scope).address
    : printed.address;
}

function selectionScope(
  wanted: ProvisionAddress,
  printed: ProvisionAddress | undefined,
  blocks: TextBlock[],
  standaloneAdct: boolean,
): ProvisionAddress | undefined {
  if (wanted.scope) return wanted;
  if (printed) return formatProvision(wanted.components, printed.scope);
  const article = wanted.components[0]?.value;
  const scopes = new Set<string | undefined>();
  const articleScopes = new Set<string | undefined>();
  for (const block of blocks) {
    const provision = block.provision;
    if (provision?.components[0]?.kind !== 'article') continue;
    const scope = provisionScope(provision.scope, standaloneAdct);
    scopes.add(scope);
    if (article && containsArticle(block, article)) articleScopes.add(scope);
  }
  const possible = articleScopes.size ? articleScopes : scopes;
  if (possible.size > 1) return undefined;
  return formatProvision(wanted.components, possible.values().next().value);
}

/** What Senado records about a revocation in full, without claiming when or whether it took effect. */
function revocationNotice(act: NonNullable<Base['norm_revocation']>): string {
  const when =
    act.date_basis === 'publication'
      ? `published ${act.date}`
      : act.date_basis === 'signature'
        ? `signed ${act.date}`
        : 'with no recorded date';
  return `Senado records ${act.name}, ${when}, as revoking this norm in full. Printed provisions may not be in force.`;
}

/** Read official text and its dated amendment evidence, or return available publications when it cannot be served. */
export async function readText(
  record: NormRecord,
  input: TextRequest,
  signal: AbortSignal,
): Promise<TextResult> {
  if (
    input.as_of &&
    (input.version ||
      input.publication_id ||
      input.sections ||
      input.include_superseded !== undefined ||
      (input.language && input.language !== 'pt') ||
      !input.articles?.length ||
      input.as_of < record.date_signed ||
      input.as_of > new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' }))
  ) {
    throw invalidParams(
      `Use as_of from ${record.date_signed} through today with Portuguese provisions and no other edition options.`,
      { reason: 'invalid_as_of' },
    );
  }
  const entry = input.publication_id
    ? record.publications.find((row) => row.publication_id === input.publication_id)
    : undefined;
  if (entry && input.language && input.language !== languageOf(entry)) {
    throw invalidParams('The requested language differs from the explicit publication language.', {
      reason: 'publication_language_conflict',
    });
  }
  const revocation = normRevocation(record);
  const outcome = measureOutcome(record);
  const base: Base = {
    requested_version: input.as_of
      ? 'as_of'
      : input.publication_id
        ? 'publication'
        : (input.version ?? 'consolidated'),
    requested_language: input.language ?? (entry ? languageOf(entry) : 'pt'),
    ...(revocation && { norm_revocation: revocation }),
    ...(outcome && { measure_outcome: outcome }),
    notices: revocation ? [revocationNotice(revocation)] : [],
  };
  if (outcome)
    base.notices.push(
      outcome.outcome === 'converted'
        ? `Senado records conversion of this provisional measure into ${outcome.name}. Read that law for current wording.`
        : `Senado records this provisional measure as ${outcome.outcome} under ${outcome.name}.`,
    );
  if (input.as_of && input.articles) {
    const date = input.as_of;
    const changes = datedEvidence(record, date, 'signature');
    const result = await datedText(
      record,
      date,
      input.articles.slice(0, articleCount),
      changes,
      signal,
    );
    if (!result) {
      const reason = record.urn
        ? 'No versioned provisions could be retrieved from Normas.leg.br for this URN.'
        : 'Senado did not supply a URN for a Normas.leg.br lookup.';
      base.notices.push(
        `${reason} Omit as_of and try include_superseded for historical Planalto markup.`,
      );
      return {
        ...base,
        kind: 'unavailable',
        reason: 'version_history_unavailable',
        alternatives: alternatives(record),
      };
    }
    const { selections, license, url, observed_at } = result;
    base.notices.push(
      `Recorded wording from Congresso Nacional, Normas.leg.br, CC BY 4.0 (${license}), reformatted as Markdown.`,
      'Version intervals do not establish legal effectiveness. Later acts are compared by signature date, or publication date when no signature is recorded.',
    );
    const remaining = input.articles.slice(articleCount);
    return {
      ...base,
      kind: 'selected',
      source: 'normas_leg',
      served_version: 'as_of',
      served_language: 'pt',
      source_date: date,
      source_date_basis: 'as_of',
      url,
      observed_at,
      selections,
      acts_after_source: changes.page(input, base.notices, selections),
      ...(remaining.length && { remaining_articles: remaining }),
    };
  }
  const found = await findText(record, input, entry, base, signal);
  if (!found)
    return {
      ...base,
      kind: 'unavailable',
      reason:
        input.publication_id && !entry ? 'publication_not_in_norm' : 'requested_text_unavailable',
      alternatives: alternatives(record),
    };
  const { parsed, ...source } = found;
  base.notices.push(...parsed.notices);
  if (base.requested_version === 'consolidated' && source.served_version === 'as_published')
    base.notices.push('Consolidated text was unavailable. The original publication is served.');
  if (input.include_superseded && source.source !== 'planalto')
    base.notices.push('Superseded markup is supported for Planalto pages.');
  base.notices.push('Recorded acts after the source date do not establish legal effectiveness.');
  const changes = datedEvidence(record, source.source_date);
  if (input.articles) {
    const remaining = input.articles.slice(articleCount);
    const historical = source.source === 'planalto' && input.include_superseded === true;
    let owners: ReturnType<typeof sectionOwners> | undefined;
    const sectionFor = (block: TextBlock) => {
      owners ??= sectionOwners(found);
      const section = owners.get(block);
      if (!section) throw new Error('The selected text has no containing outline section.');
      return section;
    };
    const selections = input.articles
      .slice(0, articleCount)
      .map((value) => selectArticle(record, value, found, historical, changes, sectionFor));
    if (selections.some((selection) => 'separate_texts' in selection))
      base.notices.push(
        'The publication prints the same address in separately numbered texts. Check separate_texts in page order. Senado may record later changes without identifying which text they affect.',
      );
    return {
      ...base,
      ...source,
      kind: 'selected',
      selections,
      acts_after_source: changes.page(input, base.notices, selections),
      ...(remaining.length && { remaining_articles: remaining }),
    };
  }
  const served: Served = {
    ...base,
    ...source,
    acts_after_source: changes.page(input, base.notices),
  };
  const visible = parsed.blocks.filter((block) => block.markdown);
  const characters = visible.reduce((sum, block) => sum + block.markdown.length + 2, -2);
  if (!input.sections && characters <= wholeCharacters)
    return { ...served, kind: 'whole', markdown: render(visible) };
  const sections = outline(source, visible);
  if (!input.sections) {
    served.notices.push(
      `Text exceeds ${wholeCharacters.toLocaleString('en-US')} characters. Pass section IDs or provision addresses to read selected text.`,
    );
    return { ...served, kind: 'outline', sections: sections.map((row) => row.section) };
  }
  const byId = new Map(sections.map((row) => [row.section.id, row]));
  const selected = new Map<string, number>();
  return {
    ...served,
    kind: 'selected',
    selections: input.sections.map((input, index) => {
      const range = byId.get(input);
      if (!range)
        return {
          input,
          status: 'not_found',
          reason: 'Request a new outline for the served source and use one of its section IDs.',
        };
      const first = selected.get(input);
      if (first !== undefined) return { input, status: 'found', same_as_selection: first };
      selected.set(input, index + 1);
      return {
        input,
        status: 'found',
        markdown: render(visible.slice(range.start, range.end)),
      };
    }),
  };
}
