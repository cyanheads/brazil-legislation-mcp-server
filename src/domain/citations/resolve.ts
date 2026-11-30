/** @fileoverview Resolves human legal citations to live Senado records, retaining ambiguity and provision context. */
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { ficha } from '../../services/lexml/ficha.js';
import { mirror, verifiedFloor } from '../../services/mirror/mirror.js';
import { normalizeNumber } from '../../services/senado/norm-record.js';
import { detail, listByNumber } from '../../services/senado/senado-service.js';
import {
  type NormRecord,
  type NormSummary,
  normSummarySchema,
} from '../../services/senado/types.js';
import { parseProvision } from './provision.js';

function fold(value: string) {
  return value
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .replace(/\s+/gu, ' ')
    .trim()
    .toLowerCase();
}

const types = new Map(
  Object.entries({
    lei: 'LEI',
    'lei complementar': 'LCP',
    lc: 'LCP',
    lcp: 'LCP',
    'decreto-lei': 'DEL',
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
    adi: 'ADI',
    adc: 'ADCon',
    adcon: 'ADCon',
    ado: 'ADO',
    adpf: 'ADPF',
    'resolucao do senado federal': 'RSF',
    rsf: 'RSF',
  }),
);
const aliases = new Map(
  Object.entries({
    lgpd: '27457334',
    'codigo penal': '527942',
    'constituicao federal': '579494',
    'constituicao de 1988': '579494',
    'cf/88': '579494',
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

function calendarDate(day: string, month: number, year: string) {
  const iso = [year, String(month).padStart(2, '0'), day.padStart(2, '0')].join('-');
  const date = new Date(`${iso}T00:00:00Z`);
  return Number.isFinite(date.valueOf()) && date.toISOString().startsWith(`${iso}T`)
    ? iso
    : undefined;
}
function writtenDate(value: string) {
  const full = /^(\d{1,2}) de ([a-z]+) de (\d{4})$/u.exec(value);
  if (full?.[1] && full[2] && full[3])
    return calendarDate(full[1], monthNames.indexOf(full[2]) + 1, full[3]);
  const numeric = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/u.exec(value);
  if (numeric?.[1] && numeric[2] && numeric[3])
    return calendarDate(numeric[1], Number(numeric[2]), numeric[3]);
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
    }
  | { kind: 'invalid'; reason: string };

function parseSelector(selector: string, allowId: boolean): Parsed {
  const value = fold(selector);
  if (!value) return { kind: 'invalid', reason: 'empty_selector' };
  if (/^\d+$/u.test(value))
    return allowId ? { kind: 'id', id: value } : { kind: 'invalid', reason: 'missing_type' };
  if (value.startsWith('urn:')) {
    if (!/^urn:lex:br[:;][\p{L}\p{N}.;_:-]+$/iu.test(selector))
      return { kind: 'invalid', reason: 'invalid_urn' };
    return {
      kind: 'urn',
      urn: selector,
      outside:
        !/^urn:lex:br:(?:federal|supremo\.tribunal\.federal|senado\.federal|congresso\.nacional):/iu.test(
          selector,
        ),
    };
  }
  if (aliases.has(value)) return { kind: 'nickname', nickname: selector };
  const prefix = [...types.entries()]
    .sort(([a], [b]) => b.length - a.length)
    .find(([t]) => value.startsWith(`${t} `));
  if (!prefix) return { kind: 'nickname', nickname: selector };
  const [label, type] = prefix;
  const tail = value
    .slice(label.length)
    .trim()
    .replace(/^n(?:[.º°o]*|umero) ?(?=\d)/u, '');
  const unnumbered = /^(?:sem numero,? )?de /u.exec(tail);
  if (unnumbered) {
    const dated = tail.slice(unnumbered[0].length);
    const delimiter = dated.search(/[,;]/u);
    const date = writtenDate(delimiter < 0 ? dated : dated.slice(0, delimiter).trimEnd());
    const sequence =
      delimiter < 0
        ? undefined
        : /^[,;] ?seq(?:uencia)?\.? ?(\d+)$/u.exec(dated.slice(delimiter))?.[1];
    if (delimiter >= 0 && sequence === undefined)
      return { kind: 'invalid', reason: 'invalid_date' };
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
  const suffix = tail.slice(numbered.length);
  if (!suffix) return { kind: 'citation', type, number };
  const year = /^ ?\/ ?(\d{2}|\d{4})$/u.exec(suffix)?.[1];
  if (year)
    return {
      kind: 'citation',
      type,
      number,
      years: candidateYears(year),
    };
  const dateStart = /^ ?, de |^ de /u.exec(suffix);
  if (!dateStart) return { kind: 'invalid', reason: 'invalid_citation' };
  const date = writtenDate(suffix.slice(dateStart[0].length));
  return date
    ? { kind: 'citation', type, number, date, years: [Number(date.slice(0, 4))] }
    : { kind: 'invalid', reason: 'invalid_date' };
}

function choose(records: NormRecord[]) {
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

async function resolveParsed(parsed: Parsed, signal: AbortSignal) {
  switch (parsed.kind) {
    case 'invalid':
      return {
        found: false as const,
        reason: parsed.reason,
        guidance: 'Provide a typed citation, nickname, or Brazilian LexML URN.',
      };
    case 'id':
      return choose(await detail(parsed, signal));
    case 'urn': {
      if (parsed.outside)
        return {
          found: false as const,
          reason: 'outside_base' as const,
          metadata_only: true,
          lexml: await ficha(parsed.urn, signal),
        };
      return choose(await detail({ kind: 'urn', urn: parsed.urn }, signal));
    }
    case 'nickname': {
      const id = aliases.get(fold(parsed.nickname));
      if (id) return choose(await detail({ kind: 'id', id }, signal));
      const candidates = await mirror.findCandidates({ nickname: parsed.nickname }, signal);
      if (!candidates)
        return {
          found: false as const,
          reason: 'index_unavailable' as const,
          guidance:
            'Use a Senado ID or a citation with type, number and year while the nickname index is unavailable.',
        };
      return resolveCandidates(candidates, signal, (record) =>
        record.nicknames.some(
          (n) =>
            fold(n) === fold(parsed.nickname) ||
            [...n.matchAll(/\(([^()]*)\)/gu)].some(
              (m) => fold(m[0].slice(1, -1)) === fold(parsed.nickname),
            ),
        ),
      );
    }
    case 'citation': {
      let records: NormRecord[] = [];
      if (parsed.number && parsed.years?.length) {
        for (const year of parsed.years)
          records.push(
            ...(await detail(
              { kind: 'number', type: parsed.type, number: parsed.number, year },
              signal,
            )),
          );
      } else if (parsed.number) {
        const rows = await listByNumber(parsed.type, parsed.number, signal);
        return resolveCandidates(
          rows,
          signal,
          (r) =>
            r.number === parsed.number &&
            (r.type === parsed.type || r.type?.startsWith(`${parsed.type}-`) === true),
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
        );
      }
      return choose(
        records.filter(
          (r) =>
            (!parsed.date || r.date_signed === parsed.date) &&
            (!parsed.number || r.number === parsed.number) &&
            (r.type === parsed.type || r.type?.startsWith(`${parsed.type}-`) === true),
        ),
      );
    }
  }
}

async function resolveCandidates(
  rows: NormSummary[],
  signal: AbortSignal,
  matches: (record: NormRecord) => boolean,
) {
  if (rows.length > 1)
    return {
      found: false as const,
      reason: 'ambiguous' as const,
      candidates: rows,
      guidance: 'Choose a Senado ID from the candidates.',
    };
  const row = rows[0];
  return choose(row ? (await detail({ kind: 'id', id: row.id }, signal)).filter(matches) : []);
}

/** A trailing provision belongs to the citation only when its whole address parses. */
function parseRequest(selector: string, allowId: boolean) {
  const provisionStart = /art(?:igo|icle)?\.?\s*\d|anexo\s+\w/iuy;
  for (const match of selector.matchAll(/[,;]\s*|\s+/gu)) {
    provisionStart.lastIndex = match.index + match[0].length;
    if (!provisionStart.test(selector)) continue;
    const provision = parseProvision(selector.slice(match.index + match[0].length));
    if (provision)
      return {
        parsed: parseSelector(selector.slice(0, match.index).trim(), allowId),
        provision: provision.address,
      };
    break;
  }
  return { parsed: parseSelector(selector.trim(), allowId) };
}

/** Resolve one selector and keep its provision separate from the norm identity. */
export async function resolve(selector: string, signal: AbortSignal, allowId = true) {
  const request = parseRequest(selector, allowId);
  const result = await resolveParsed(request.parsed, signal);
  return { ...result, ...request };
}

/** Preserve independent results if a recoverable upstream outage affects part of the batch. */
export async function lookupCitations(citations: string[], signal: AbortSignal) {
  const seen = new Map<string, ReturnType<typeof resolveParsed>>();
  const results = [];
  for (const input of citations.slice(0, 25)) {
    signal.throwIfAborted();
    const request = parseRequest(input, false);
    const { parsed } = request;
    const key = JSON.stringify(
      parsed.kind === 'nickname' ? { ...parsed, nickname: fold(parsed.nickname) } : parsed,
    );
    try {
      const pending = seen.get(key) ?? resolveParsed(parsed, signal);
      seen.set(key, pending);
      const result = await pending;
      if (result.found) {
        results.push({
          input,
          status: 'found' as const,
          found: true,
          norm: normSummarySchema.parse(result.record),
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
      if (
        !(error instanceof McpError) ||
        ![
          JsonRpcErrorCode.ServiceUnavailable,
          JsonRpcErrorCode.Timeout,
          JsonRpcErrorCode.RateLimited,
        ].some((code) => code === error.code)
      )
        throw error;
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
  return { results, unprocessed: citations.slice(25) };
}
