/** @fileoverview Resolves human legal citations to live Senado records, retaining ambiguity and provision context. */
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { ficha } from '../../services/lexml/ficha.js';
import { foldSearchText } from '../../services/mirror/fold-search-text.js';
import { matchesNickname, mirror, verifiedFloor } from '../../services/mirror/mirror.js';
import { normalizeNumber } from '../../services/senado/decode.js';
import type { MetadataOptions } from '../../services/senado/metadata-cache.js';
import { mpReissue } from '../../services/senado/mp-reissue.js';
import { expandTypeFamily } from '../../services/senado/reference.js';
import { detail, lexUrnPattern, listByNumber } from '../../services/senado/senado-service.js';
import {
  type NormRecord,
  type NormSummary,
  normSummarySchema,
} from '../../services/senado/types.js';
import { articleFirst, parseProvision } from './provision.js';

const types = new Map(
  Object.entries({
    lei: 'LEI',
    'l.': 'LEI',
    'lei federal': 'LEI',
    'lei ordinaria': 'LEI',
    'lei complementar': 'LCP',
    lc: 'LCP',
    lcp: 'LCP',
    'decreto-lei': 'DEL',
    'dec-lei': 'DEL',
    'decreto lei': 'DEL',
    dl: 'DEL',
    del: 'DEL',
    decreto: 'DEC',
    dec: 'DEC',
    'decreto legislativo': 'DLG',
    dlg: 'DLG',
    'medida provisoria': 'MPV',
    mp: 'MPV',
    mpv: 'MPV',
    'emenda constitucional': 'EMC',
    ec: 'EMC',
    emc: 'EMC',
    'emenda constitucional de revisao': 'EMR',
    emr: 'EMR',
    ecr: 'EMR',
    'lei delegada': 'LDL',
    ldl: 'LDL',
    'mensagem de veto': 'MSV',
    msv: 'MSV',
    'mensagem de veto parcial': 'MSVP',
    msvp: 'MSVP',
    'mensagem de veto total': 'MSVT',
    msvt: 'MSVT',
    'acordao da acao direta de inconstitucionalidade': 'ADI',
    adi: 'ADI',
    'acordao da acao declaratoria de constitucionalidade': 'ADCon',
    adc: 'ADCon',
    adcon: 'ADCon',
    'acordao da acao direta de inconstitucionalidade por omissao': 'ADO',
    ado: 'ADO',
    'acordao da arguicao de descumprimento de preceito fundamental': 'ADPF',
    adpf: 'ADPF',
    'resolucao da camara dos deputados': 'RCD',
    rcd: 'RCD',
    'resolucao do congresso nacional': 'RCN',
    rcn: 'RCN',
    'resolucao do senado federal': 'RSF',
    rsf: 'RSF',
  }),
);
const typePrefixes = [...types].sort(([a], [b]) => b.length - a.length);

/** Senado type code for a citation type label or abbreviation (`MP`, `lei complementar`), any case. */
export function citationType(label: string): string | undefined {
  return types.get(foldSearchText(label));
}

const aliases = new Map(
  Object.entries({
    lgpd: '27457334',
    ldb: '551270',
    ldben: '551270',
    'lei de diretrizes e bases da educacao': '551270',
    'lei de diretrizes e bases da educacao nacional': '551270',
    'lei das eleicoes': '551380',
    lrf: '572856',
    lep: '549086',
    'lei de improbidade administrativa': '550305',
    'lei das s.a.': '548280',
    'lei do fgts': '549912',
    'lei das estatais': '602528',
    'lei de crimes ambientais': '551481',
    'pacote anticrime': '31865675',
    'nova lei de licitacoes': '33382036',
    'novo cpc': '584917',
    constituicao: '579494',
    'constituicao da republica': '579494',
    'codigo penal': '527942',
    'constituicao federal': '579494',
    'constituicao de 1988': '579494',
    'constituicao da republica federativa do brasil': '579494',
    cf: '579494',
    crfb: '579494',
    'cf/88': '579494',
    adct: '604119',
    'ato das disposicoes constitucionais transitorias': '604119',
  }),
);
const monthNames = [
  'janeiro',
  'fevereiro',
  'marco',
  'abril',
  'maio',
  'junho',
  'julho',
  'agosto',
  'setembro',
  'outubro',
  'novembro',
  'dezembro',
];
const writtenDatePattern = new RegExp(
  `^(1[º°o]|\\d{1,2}) de (${monthNames.join('|')}) de (\\d{4})$`,
  'u',
);

function calendarDate(day: string, month: number, year: string) {
  const iso = [year, String(month).padStart(2, '0'), day.padStart(2, '0')].join('-');
  const date = new Date(`${iso}T00:00:00Z`);
  return Number.isFinite(date.valueOf()) && date.toISOString().startsWith(`${iso}T`)
    ? iso
    : undefined;
}
function writtenDate(value: string) {
  const full = writtenDatePattern.exec(value);
  if (full?.[1] && full[2] && full[3])
    return calendarDate(full[1].replace(/[º°o]$/u, ''), monthNames.indexOf(full[2]) + 1, full[3]);
  const numeric = /^(1[º°o]|\d{1,2})([/.-])(\d{1,2})\2(\d{4})$/u.exec(value);
  if (numeric?.[1] && numeric[3] && numeric[4])
    return calendarDate(numeric[1].replace(/[º°o]$/u, ''), Number(numeric[3]), numeric[4]);
  return;
}

function candidateYears(value: string): number[] {
  const number = Number(value);
  if (value.length === 4) return [number];
  const lastYear = new Date().getUTCFullYear();
  const years: number[] = [];
  for (let year = Math.floor(verifiedFloor / 100) * 100 + number; year <= lastYear; year += 100) {
    if (year >= verifiedFloor) years.push(year);
  }
  return years;
}

type Parsed =
  | { kind: 'id'; id: string }
  | { kind: 'urn'; urn: string; outside: boolean }
  | { kind: 'nickname'; nickname: string }
  | {
      kind: 'citation';
      type: string;
      number?: string;
      years?: number[];
      date?: string;
      sequence?: string;
      reissue?: string;
    }
  | { kind: 'invalid'; reason: string };

/** Senado routes accept signature years from 1000, so an earlier four-digit year names no record. */
const invalidYear = { kind: 'invalid', reason: 'invalid_year' } as const;
const beforeSenado = (year: string) => Number(year) < 1000;

function parseSelector(selector: string, allowId: boolean): Parsed {
  const value = foldSearchText(selector)
    .replace(/^(decreto|dec\.?)[‐‑‒–—−]lei /u, '$1-lei ')
    .replace(/^([a-z]{2,})\.(?=[ -])/u, '$1');
  if (!value) return { kind: 'invalid', reason: 'empty_selector' };
  if (/^\d+$/u.test(value))
    return allowId ? { kind: 'id', id: value } : { kind: 'invalid', reason: 'missing_type' };
  if (value.startsWith('urn:')) {
    // LEX names are case-insensitive and created in lower case; Senado and LexML match them exactly.
    const urn = selector.toLowerCase();
    if (!lexUrnPattern.test(urn)) return { kind: 'invalid', reason: 'invalid_urn' };
    return { kind: 'urn', urn, outside: urn.startsWith('urn:lex:br;') };
  }
  if (aliases.has(value)) return { kind: 'nickname', nickname: selector };
  const prefix = typePrefixes.find(([t]) => value.startsWith(`${t} `));
  if (!prefix) return { kind: 'nickname', nickname: selector };
  const [label, type] = prefix;
  const tail = value
    .slice(label.length)
    .trim()
    .replace(/^n(?:[.º°o]*|umero) ?(?=\d)/u, '');
  const unnumbered = /^(?:sem numero,? )?de /u.exec(tail);
  if (unnumbered) {
    const dated = tail.slice(unnumbered[0].length);
    if (unnumbered[0] === 'de ' && !/^\d/u.test(dated))
      return { kind: 'nickname', nickname: selector };
    const delimiter = dated.search(/[,;]/u);
    const date = writtenDate(delimiter < 0 ? dated : dated.slice(0, delimiter).trimEnd());
    const sequence =
      delimiter < 0
        ? undefined
        : /^[,;] ?seq(?:uencia)?\.? ?(\d+)$/u.exec(dated.slice(delimiter))?.[1];
    if (delimiter >= 0 && sequence === undefined)
      return { kind: 'invalid', reason: 'invalid_date' };
    if (date && beforeSenado(date.slice(0, 4))) return invalidYear;
    return date
      ? {
          kind: 'citation',
          type,
          date,
          ...(sequence && { sequence: normalizeNumber(sequence) }),
        }
      : { kind: 'invalid', reason: 'invalid_date' };
  }
  const numbered = /^(?:\d{1,3}(?:\.\d{3})+|\d+)/u.exec(tail)?.[0];
  if (!numbered)
    return /^n[º°.]/u.test(tail)
      ? { kind: 'invalid', reason: 'invalid_citation' }
      : { kind: 'nickname', nickname: selector };
  const number = normalizeNumber(numbered);
  const rest = tail.slice(numbered.length);
  const reissue = type === 'MPV' ? /^[-‑–](\d+)(?= ?[/,]| de |$)/u.exec(rest) : undefined;
  const suffix = rest.slice(reissue?.[0].length ?? 0);
  const identity = {
    kind: 'citation' as const,
    type,
    number,
    ...(reissue?.[1] && { reissue: normalizeNumber(reissue[1]) }),
  };
  if (!suffix) return identity;
  const year =
    /^ ?\/ ?(\d{2}|\d{4})$/u.exec(suffix)?.[1] ?? /^(?: ?, de | de )(\d{4})$/u.exec(suffix)?.[1];
  if (year) {
    if (year.length === 4 && beforeSenado(year)) return invalidYear;
    return {
      ...identity,
      years: candidateYears(year),
    };
  }
  const dateStart = /^ ?, de |^ de /u.exec(suffix);
  if (!dateStart) return { kind: 'invalid', reason: 'invalid_citation' };
  const date = writtenDate(suffix.slice(dateStart[0].length));
  if (date && beforeSenado(date.slice(0, 4))) return invalidYear;
  return date
    ? { ...identity, date, years: [Number(date.slice(0, 4))] }
    : { kind: 'invalid', reason: 'invalid_date' };
}

function choose<T extends NormSummary>(records: T[]) {
  const candidates = [...new Map(records.map((r) => [r.id, r])).values()];
  const first = candidates[0];
  if (first && candidates.length === 1) return { found: true as const, record: first };
  if (candidates.length)
    return {
      found: false as const,
      reason: 'ambiguous' as const,
      candidates: candidates.map((r) => normSummarySchema.parse(r)),
      guidance: 'Choose a Senado ID from the candidates.',
    };
  return {
    found: false as const,
    reason: 'not_found' as const,
    guidance:
      'Try brlaw_search_norms with a Portuguese nickname, or check the type, number and signature year.',
  };
}

/**
 * One deadline for a URN lookup, spanning the Senado request and the LexML fallback after a Senado
 * miss. It equals Senado's own request deadline, so the fallback never outlasts a Senado-only lookup.
 */
const urnLookupMs = 20_000;

/** Page of the LexML doctrine table served for an outside-base URN. */
interface DoctrinePage {
  limit: number;
  offset: number;
}

const nicknameIndexUnavailable = {
  found: false,
  reason: 'index_unavailable',
  guidance:
    'Use a Senado ID or a citation with type, number and year while the nickname index is unavailable.',
} as const;

function nicknameYear(nickname: string) {
  // foldSearchText has already collapsed whitespace to a single space.
  const suffix = /^(.+?)(?: ?\/ ?(\d{2}|\d{4})| de (\d{4}))$/u.exec(nickname);
  const year = suffix?.[2] ?? suffix?.[3];
  if (!suffix?.[1] || !year) return;
  const base = suffix[1];
  const years = candidateYears(year);
  return { base, years, id: aliases.get(base) };
}

async function resolveNickname<T = never>(
  nickname: string,
  signal: AbortSignal,
  options?: MetadataOptions,
  fromIndex?: (indexed: NonNullable<Awaited<ReturnType<typeof mirror.findCandidates>>>) => T,
) {
  let folded = foldSearchText(nickname);
  if (!aliases.has(folded) && /[.,;:]$/u.test(folded)) {
    const plain = trimPunctuation(nickname);
    const dotted = `${plain}.`;
    // A final period may belong to the source name even before pasted punctuation.
    const spellings =
      nickname !== dotted && nickname.startsWith(dotted) ? [nickname, dotted] : [nickname];
    for (const spelling of spellings) {
      const alias = aliases.get(foldSearchText(spelling));
      const exact = await mirror.findCandidates(
        alias ? { id: alias } : { nickname: spelling },
        signal,
      );
      if (exact?.rows.length && fromIndex) return fromIndex(exact);
      if (alias) return choose(await detail({ kind: 'id', id: alias }, signal, options));
      if (exact?.rows.length)
        return resolveCandidates(
          exact.rows,
          signal,
          (record) => matchesNickname(record.nicknames, spelling),
          options,
        );
    }
    nickname = plain;
    folded = foldSearchText(nickname);
  }
  const id = aliases.get(folded);
  if (id && !fromIndex) return choose(await detail({ kind: 'id', id }, signal, options));
  const qualifier = id ? undefined : nicknameYear(folded);
  const indexed = await mirror.findCandidates(
    id
      ? { id }
      : {
          nickname,
          ...(qualifier && {
            fallback: {
              nickname: qualifier.base,
              ...(qualifier.id && { aliasId: qualifier.id }),
              years: qualifier.years,
            },
          }),
        },
    signal,
  );
  if (indexed?.rows.length) {
    if (fromIndex) return fromIndex(indexed);
    if (indexed.matchedFallback && qualifier) {
      return resolveCandidates(
        indexed.rows,
        signal,
        (record) =>
          qualifier.years.includes(Number(record.date_signed.slice(0, 4))) &&
          (record.id === qualifier.id || matchesNickname(record.nicknames, qualifier.base)),
        options,
      );
    }
    return resolveCandidates(
      indexed.rows,
      signal,
      (record) => matchesNickname(record.nicknames, nickname),
      options,
    );
  }
  if (id) return choose(await detail({ kind: 'id', id }, signal, options));
  if (qualifier?.id && !indexed?.fallbackYearMiss) {
    const live = choose(
      (await detail({ kind: 'id', id: qualifier.id }, signal, options)).filter(({ date_signed }) =>
        qualifier.years.includes(Number(date_signed.slice(0, 4))),
      ),
    );
    // CF and CRFB identify the 1988 Constitution. Other names may belong to an older act.
    if (!live.found && !indexed && qualifier.base !== 'cf' && qualifier.base !== 'crfb')
      return nicknameIndexUnavailable;
    return live;
  }
  return indexed ? choose([]) : nicknameIndexUnavailable;
}

async function resolveParsed(
  parsed: Parsed,
  signal: AbortSignal,
  doctrine?: DoctrinePage,
  options?: MetadataOptions,
) {
  switch (parsed.kind) {
    case 'invalid':
      return {
        found: false as const,
        reason: parsed.reason,
        guidance:
          parsed.reason === invalidYear.reason
            ? 'Check the four-digit signature year or use a Senado ID.'
            : parsed.reason === 'unsupported_multiple_provisions'
              ? 'Submit each provision as a separate citation.'
              : 'Provide a typed citation, nickname, or Brazilian LexML URN.',
      };
    case 'id':
      return choose(await detail(parsed, signal, options));
    case 'urn': {
      const deadline = AbortSignal.timeout(urnLookupMs);
      if (!parsed.outside) {
        const records = await detail({ kind: 'urn', urn: parsed.urn }, signal, options);
        if (records.length) return choose(records);
      }
      const lexml = await ficha(parsed.urn, signal, doctrine?.offset, doctrine?.limit, deadline);
      if (!parsed.outside && lexml.status === 'not_found')
        return {
          found: false as const,
          reason: 'not_found' as const,
          guidance:
            'Neither Senado nor LexML holds this URN. Check its authority, type, date and number, or search with brlaw_search_norms.',
          lexml,
        };
      return {
        found: false as const,
        reason: 'outside_base' as const,
        metadata_only: true,
        lexml,
      };
    }
    case 'nickname':
      return resolveNickname(parsed.nickname, signal, options);
    case 'citation': {
      const { reissue } = parsed;
      const family = new Set(expandTypeFamily(parsed.type));
      let records: NormRecord[] = [];
      if (parsed.number && parsed.years?.length) {
        for (const year of parsed.years)
          records.push(
            ...(await detail(
              { kind: 'number', type: parsed.type, number: parsed.number, year },
              signal,
              options,
            )),
          );
      } else if (parsed.number) {
        const rows = await listByNumber(parsed.type, parsed.number, signal, options);
        return resolveCandidates(
          reissue ? rows.filter((row) => mpReissue(row) === reissue) : rows,
          signal,
          (r) =>
            r.number === parsed.number &&
            r.type !== undefined &&
            family.has(r.type) &&
            (!reissue || mpReissue(r) === reissue),
          options,
        );
      } else if (parsed.date) {
        records = await detail(
          {
            kind: 'date',
            type: parsed.type,
            date: parsed.date,
            ...(parsed.sequence !== undefined && { sequence: parsed.sequence }),
          },
          signal,
          options,
        );
      }
      return choose(
        records.filter(
          (r) =>
            (!parsed.date || r.date_signed === parsed.date) &&
            (!parsed.number || r.number === parsed.number) &&
            (!reissue || mpReissue(r) === reissue) &&
            r.type !== undefined &&
            family.has(r.type),
        ),
      );
    }
  }
}

async function resolveCandidates(
  rows: NormSummary[],
  signal: AbortSignal,
  matches: (record: NormRecord) => boolean,
  options?: MetadataOptions,
) {
  if (rows.length > 1)
    return {
      found: false as const,
      reason: 'ambiguous' as const,
      candidates: rows,
      guidance: 'Choose a Senado ID from the candidates.',
    };
  const row = rows[0];
  return choose(
    row ? (await detail({ kind: 'id', id: row.id }, signal, options)).filter(matches) : [],
  );
}

const multipleProvisions = { kind: 'invalid', reason: 'unsupported_multiple_provisions' } as const;

function trimPunctuation(value: string) {
  let end = value.length;
  while (end && '.,;:'.includes(value.charAt(end - 1))) end--;
  return value.slice(0, end).trimEnd();
}

function unwrap(value: string) {
  const pair = value.charAt(0) + value.slice(-1);
  return value.length >= 2 && ['""', "''", '“”', '‘’'].includes(pair)
    ? value.slice(1, -1).trim()
    : value;
}

function parseNorm(selector: string, allowId: boolean) {
  selector = unwrap(selector.trim());
  const plain = trimPunctuation(selector);
  // Retain a nickname's final period for the index, and delimiters inside work URNs.
  if (plain !== selector && !/^urn:/iu.test(selector)) {
    const parsed = parseSelector(plain, allowId);
    if (parsed.kind !== 'nickname' || plain.endsWith(')')) selector = plain;
  }
  const closing = selector.endsWith(')') ? selector.lastIndexOf('(') : -1;
  if (closing > 0 && /\s/u.test(selector.charAt(closing - 1))) {
    const qualifier = selector.slice(closing + 1, -1);
    if (qualifier && !qualifier.includes(')')) {
      const parsed = parseSelector(selector.slice(0, closing), allowId);
      if (parsed.kind === 'citation') return parsed;
    }
  }
  return parseSelector(selector, allowId);
}

/** A coordinated list needs a second unit, not merely an "e" inside a nickname. */
function multipleAddresses(text: string) {
  return (
    /§§|(?:\d[º°o]?|\b[ivxlcdm]+|-[a-z]+|\b[a-z]) (?:e|a|até|ou) (?:art(?:igo)?\.? ?\d|§|inc(?:iso|\.) |al[ií]nea |item |\d|[ivxlcdm]+\b|[a-z]\b)/iu.test(
      text,
    ) ||
    /[,;] *(?:art(?:igo)?\.? *\d|anexo\b)/iu.test(
      text.replace(/^(?:anexo|adct|cf|texto principal)\b[^,;]*[,;] */iu, ''),
    )
  );
}

/** Parse a citation without I/O. A provision is retained only when its whole address parses. */
export function parseRequest(selector: string, allowId: boolean) {
  selector = selector.trim().replace(/\s+/gu, ' ');
  const plain = trimPunctuation(selector);
  const unquoted = unwrap(plain);
  if (unquoted !== plain) selector = unquoted;
  const ordered = articleFirst(selector);
  if (!ordered && selector) return { parsed: parseNorm(selector, allowId) };
  selector = ordered ?? selector;
  const provisionStart =
    /(?:(?:adct|cf|texto principal)\s*[,;:]\s*)?(?:art(?:igo|icle)?\.?\s*\d|(?:anexo|annex(?:e)?|schedule)\b)/iuy;
  const pluralStart = /(?:arts\.?|artigos)\s+\d|§§/iuy;
  const unitStart = /(?:§|par[aá]grafo\b|inc(?:iso\b|\.)|al[ií]nea\b|item\b|caput\b)/iuy;
  if (pluralStart.test(selector)) return { parsed: multipleProvisions };
  if (provisionStart.test(selector)) {
    const connector = / (?:da|do|de(?! \d{4}[.,;:]?$)|das|dos) (?!ADCT )/iu.exec(selector);
    const leading = connector ? selector.slice(0, connector.index) : selector;
    if (multipleAddresses(leading)) return { parsed: multipleProvisions };
    if (connector) {
      const provision = parseProvision(leading);
      if (provision)
        return {
          parsed: parseNorm(selector.slice(connector.index + connector[0].length), allowId),
          provisionAddress: provision,
        };
    }
    /**
     * Skip component boundaries in one pass. Re-parsing at every spaced suffix in
     * a long chain would rescan both the article and the remaining selector.
     */
    const boundary = /[,;][,; ]*| [-‐‑‒–—−] | (?=[a-z])/giu;
    const component =
      /^(?:§|\d|[ivxlcdm]+\b|[a-z]\b|inc(?:iso|\.) |par[aá]grafo |al[ií]nea |caput\b|item |art(?:igo|icle)?\.? ?\d|[uú]nico\b)/iu;
    const startsWithNorm = /^(?:cf|adct) *[,;:]/iu.test(selector);
    for (const gap of selector.matchAll(boundary)) {
      if (startsWithNorm) break;
      const end = gap.index + gap[0].length;
      const rest = selector.slice(end);
      if (!rest) break;
      /**
       * CC and CM name codes. An incidental nickname such as III in Lei Antitruste (III)
       * cannot supply a missing norm when the complete address already reads as an inciso.
       */
      if (component.test(rest) && !/^L\. /iu.test(rest)) {
        if (gap[0] === ' ' || !/^[ivxlcdm]{2,}(?: ?\/ ?\d{2,4}| de \d{4})?[.,;:]?$/iu.test(rest))
          continue;
        if (!/^c[cm][.,;:]?$/iu.test(rest) && parseProvision(trimPunctuation(selector))) continue;
      }
      const provision = parseProvision(selector.slice(0, gap.index));
      if (!provision) break;
      const parsed = parseNorm(rest, allowId);
      const folded = foldSearchText(trimPunctuation(rest));
      if (
        gap[0] !== ' ' ||
        parsed.kind === 'citation' ||
        aliases.has(folded) ||
        aliases.has(foldSearchText(rest)) ||
        nicknameYear(folded)?.id
      )
        return { parsed, provisionAddress: provision };
      break;
    }
  }
  for (const match of selector.matchAll(/[,;]\s*|\s+/gu)) {
    const start = match.index + match[0].length;
    provisionStart.lastIndex = start;
    pluralStart.lastIndex = start;
    if (pluralStart.test(selector)) return { parsed: multipleProvisions };
    unitStart.lastIndex = start;
    if (!provisionStart.test(selector) && !unitStart.test(selector)) continue;
    const tail = trimPunctuation(selector.slice(start));
    if (multipleAddresses(tail)) return { parsed: multipleProvisions };
    const provision = parseProvision(tail);
    if (provision)
      return {
        parsed: parseNorm(selector.slice(0, match.index).replace(/ [-‐‑‒–—−]$/u, ''), allowId),
        provisionAddress: provision,
      };
    break;
  }
  return { parsed: parseNorm(selector, allowId) };
}

/**
 * Resolve one selector and keep its provision separate from the norm identity.
 * `doctrine` pages the LexML doctrine table returned for an outside-base URN.
 */
export async function resolveRequest(
  { parsed, provisionAddress }: ReturnType<typeof parseRequest>,
  signal: AbortSignal,
  doctrine?: DoctrinePage,
) {
  const result = await resolveParsed(parsed, signal, doctrine);
  return {
    ...result,
    parsed,
    ...(provisionAddress && { provision: provisionAddress.address, provisionAddress }),
  };
}

/** Parse and resolve a citation that requires no validation between parsing and lookup. */
export function resolve(selector: string, signal: AbortSignal, doctrine?: DoctrinePage) {
  return resolveRequest(parseRequest(selector, true), signal, doctrine);
}

/** Read index summaries for lookup without relaxing live confirmation in the detail tools. */
async function resolveLookup(parsed: Parsed, signal: AbortSignal, options: MetadataOptions) {
  if (parsed.kind === 'nickname')
    return resolveNickname(parsed.nickname, signal, options, ({ rows, coverage }) => ({
      ...choose(rows),
      source: 'index' as const,
      coverage,
    }));
  if (parsed.kind === 'citation') {
    const indexed = await mirror.findCandidates(
      {
        types: expandTypeFamily(parsed.type),
        ...(parsed.number !== undefined && { number: parsed.number }),
        ...(parsed.years !== undefined && { years: parsed.years }),
        ...(parsed.date !== undefined && { date: parsed.date }),
        ...(parsed.sequence !== undefined && { sequence: parsed.sequence }),
      },
      signal,
    );
    if (indexed) {
      const { reissue } = parsed;
      const rows = reissue
        ? indexed.rows.filter((row) => mpReissue(row) === reissue)
        : indexed.rows;
      if (rows.length)
        return { ...choose(rows), source: 'index' as const, coverage: indexed.coverage };
    }
  }
  return resolveParsed(parsed, signal, undefined, options);
}

/**
 * Deadline for one citation lookup call, across every Senado request, LexML spacing wait, LexML
 * request and retry its lookups chain. MCP SDK clients abandon a request after 60 s; this leaves
 * the response 15 s to reach them. It exceeds the 20 s Senado request and URN lookup deadlines, so
 * a single citation those bound finishes as it would alone.
 */
export const lookupDeadlineMs = 45_000;

/**
 * Resolve each citation independently: a selector Senado rejects or a recoverable upstream outage
 * becomes that input's result, and the rest of the batch still resolves. Inputs the call deadline
 * reaches before or during their lookup are returned unresolved in `unprocessed`, in input order,
 * ahead of any inputs after the first 25.
 */
export async function lookupCitations(citations: string[], signal: AbortSignal) {
  const deadline = AbortSignal.timeout(lookupDeadlineMs);
  const bounded = AbortSignal.any([signal, deadline]);
  const seen = new Map<string, ReturnType<typeof resolveLookup>>();
  let senadoTimeout: McpError | undefined;
  const options = {
    beforeRequest() {
      if (senadoTimeout) throw senadoTimeout;
    },
  };
  const results = [];
  for (const input of citations.slice(0, 25)) {
    signal.throwIfAborted();
    if (deadline.aborted) break;
    const { parsed, provisionAddress } = parseRequest(input, false);
    const request = { parsed, ...(provisionAddress && { provision: provisionAddress.address }) };
    const key = JSON.stringify(
      parsed.kind === 'nickname'
        ? { ...parsed, nickname: foldSearchText(parsed.nickname) }
        : parsed,
    );
    try {
      const pending = seen.get(key) ?? resolveLookup(parsed, bounded, options);
      seen.set(key, pending);
      const result = await pending;
      if (result.found) {
        results.push({
          input,
          status: 'found' as const,
          found: true,
          norm: normSummarySchema.parse(result.record),
          ...('source' in result && { source: result.source, coverage: result.coverage }),
          ...request,
        });
      } else {
        const status: 'unavailable' | 'ambiguous' | 'outside_base' | 'not_found' =
          result.reason === 'index_unavailable'
            ? 'unavailable'
            : result.reason === 'ambiguous'
              ? 'ambiguous'
              : result.reason === 'outside_base'
                ? 'outside_base'
                : 'not_found';
        results.push({
          input,
          status,
          ...result,
          ...request,
        });
      }
    } catch (error) {
      signal.throwIfAborted();
      // The deadline ended this lookup: leave it for a follow-up call rather than report an outage.
      if (deadline.aborted) break;
      if (!(error instanceof McpError)) throw error;
      if (
        error.code === JsonRpcErrorCode.InvalidParams &&
        error.data?.reason === 'invalid_selector'
      ) {
        results.push({
          input,
          status: 'not_found' as const,
          found: false,
          reason: 'invalid_selector',
          guidance: error.message,
          ...request,
        });
        continue;
      }
      if (
        ![
          JsonRpcErrorCode.ServiceUnavailable,
          JsonRpcErrorCode.Timeout,
          JsonRpcErrorCode.RateLimited,
        ].some((code) => code === error.code)
      )
        throw error;
      if (error.code === JsonRpcErrorCode.Timeout && error.data?.source === 'senado')
        senadoTimeout = error;
      results.push({
        input,
        status: 'unavailable' as const,
        found: false,
        reason: typeof error.data?.reason === 'string' ? error.data.reason : 'upstream_unavailable',
        guidance: 'Retry this citation when the legal source is reachable.',
        ...request,
      });
    }
  }
  return { results, unprocessed: citations.slice(results.length) };
}
