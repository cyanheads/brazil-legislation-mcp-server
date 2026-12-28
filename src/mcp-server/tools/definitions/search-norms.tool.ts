/** @fileoverview Searches the legislation index or browses a live signature year. */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { citationType } from '../../../domain/citations/resolve.js';
import { mirror } from '../../../services/mirror/mirror.js';
import { projectEmenta } from '../../../services/mirror/project-ementa.js';
import { getReferenceSnapshot } from '../../../services/mirror/reference.js';
import { normalizeNumber } from '../../../services/senado/decode.js';
import { expandTypeFamily, type VocabularyEntry } from '../../../services/senado/reference.js';
import { observeYear } from '../../../services/senado/senado-service.js';
import { normSummarySchema } from '../../../services/senado/types.js';
import {
  annotations,
  coverageSchema,
  dateRange,
  jsonContent,
  optionalText,
  pageInfo,
  pageInput,
  pageOutput,
  pageToken,
} from '../contracts.js';

const year = z.int().min(1000).max(9999).optional();
const fallbackReasons = new Map([
  ['upstream_timeout', 'Senado timed out'],
  ['upstream_unavailable', 'Senado was unavailable'],
  ['upstream_rate_limited', 'Senado rate-limited the request'],
]);

/** A Senado sigla in any case, or a citation abbreviation such as MP for MPV. */
function typeCode(value: string, entries: VocabularyEntry[]) {
  const folded = value.toLowerCase();
  return entries.find((row) => row.sigla?.toLowerCase() === folded)?.sigla ?? citationType(value);
}

export const searchNorms = tool('brlaw_search_norms', {
  description:
    'Search Portuguese ementas (official summaries) and apelidos (nicknames) across indexed Brazilian federal norms. Browse Senado live by omitting query and setting both signature year bounds to the same year or both dates within one year. On a temporary Senado failure, use the completed index when it covers that year. Use brlaw_lookup_citation for a specific citation and next_offset to continue a search.',
  annotations,
  errors: [
    {
      reason: 'invalid_range',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'Date and year bounds overlap or a range is reversed.',
      recovery: 'Use either date bounds or year bounds and put the earlier bound first.',
    },
    {
      reason: 'invalid_sort',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'Relevance sorting is requested without search text.',
      recovery: 'Provide a Portuguese query or choose newest or oldest sorting.',
    },
    {
      reason: 'invalid_query',
      code: JsonRpcErrorCode.InvalidParams,
      thrownBy: 'service',
      when: 'The search expression has malformed operators or exceeds the index expression limit.',
      recovery:
        'Include a positive term on each side of OR. Close phrases, use AND between terms, NOT or - before a word or phrase, and * only after a single positive word.',
    },
    {
      reason: 'invalid_number',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'The norm number contains unsupported characters.',
      recovery:
        'Use digits with optional Portuguese thousands separators, such as 13709 or 13.709.',
    },
    {
      reason: 'invalid_type',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'A requested type is neither a Senado type code nor a known abbreviation.',
      recovery:
        'Call brlaw_list_reference with topic types for the Senado type codes, such as LEI, LCP or MPV.',
    },
    {
      reason: 'invalid_selector',
      code: JsonRpcErrorCode.InvalidParams,
      thrownBy: 'service',
      when: 'A live listing year is outside Senado’s accepted range.',
      recovery: 'Use a signature year between 1000 and 9999.',
    },
    {
      reason: 'page_changed',
      code: JsonRpcErrorCode.Conflict,
      thrownBy: 'service',
      when: 'The search filters or result set differ from the previous page.',
      recovery: 'Rerun the search at offset 0 with no page_token.',
    },
    {
      reason: 'index_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      thrownBy: 'service',
      when: 'The local search index is unavailable.',
      recovery:
        'Use a single-year listing or resolve a typed citation while the search index is unavailable.',
    },
    {
      reason: 'upstream_rate_limited',
      code: JsonRpcErrorCode.RateLimited,
      thrownBy: 'service',
      when: 'Senado limits requests during a live listing.',
      recovery: 'Wait for the source rate limit to clear, then retry the year listing.',
      retryable: true,
    },
  ],
  input: z.object({
    query: optionalText.describe(
      'Accent-insensitive Portuguese search in ementas and nicknames. Spaces or AND require both terms. OR separates alternatives, each with a positive term. Plain positive words can match singular and plural forms. Double quotes (also “…” or «…») keep words literal and adjacent. Use word* for a prefix. NOT word, -word and -"two words" exclude literal matches within one alternative. Operators are uppercase. A leading dash attached to a term also excludes it.',
    ),
    types: z
      .array(z.string().trim().min(1))
      .min(1)
      .optional()
      .describe(
        'Senado type codes from brlaw_list_reference, in any case. Family siglas such as LEI also select their subtypes. Citation abbreviations such as MP, LC, DL and EC read as MPV, LCP, DEL and EMC.',
      ),
    year_from: year.describe('First signature year, inclusive.'),
    year_to: year.describe('Last signature year, inclusive.'),
    date_from: z.iso
      .date()
      .optional()
      .describe('Earliest ISO signature date. Omit year bounds when using dates.'),
    date_to: z.iso.date().optional().describe('Latest ISO signature date.'),
    number: optionalText.describe(
      'Exact norm number, with optional Portuguese thousands separators.',
    ),
    sort: z
      .enum(['relevance', 'newest', 'oldest'])
      .optional()
      .describe('Relevance defaults for text queries, newest otherwise.'),
    ementa: z
      .enum(['full', 'snippet'])
      .optional()
      .describe(
        'Return full ementas or excerpts of up to 32 words. When omitted, excerpt STF ruling headnotes and keep other ementas full.',
      ),
    ...pageInput,
  }),
  output: z.object({
    rows: z
      .array(normSummarySchema)
      .describe(
        'Federal norm summaries in the requested order. Ementas may contain excerpts with an ellipsis at each shortened end.',
      ),
    filters: z
      .object({
        query: z.string().optional().describe('Portuguese search terms when supplied.'),
        types: z.array(z.string()).optional().describe('Type codes supplied for the search.'),
        expanded_types: z
          .array(z.string())
          .optional()
          .describe('Effective type codes after expanding the requested families.'),
        number: z.string().optional().describe('Requested norm number as digits.'),
        year_from: year.describe('Earliest requested signature year.'),
        year_to: year.describe('Latest requested signature year.'),
        date_from: z.iso.date().optional().describe('Earliest requested signature date.'),
        date_to: z.iso.date().optional().describe('Latest requested signature date.'),
        sort: z.enum(['relevance', 'newest', 'oldest']).describe('Effective search ordering.'),
      })
      .describe('Effective filters and ordering for the current search.'),
    source: z.enum(['senado', 'mirror']).describe('Source used for this page.'),
    observed_at: z.string().optional().describe('When the live year list was observed.'),
    coverage: coverageSchema
      .optional()
      .describe('Index coverage when the search uses the local index.'),
    ...pageOutput,
  }),
  async handler(input, ctx) {
    const {
      query,
      types,
      year_from,
      year_to,
      date_from,
      date_to,
      limit,
      offset,
      page_token,
      ementa,
    } = input;
    if ((year_from || year_to) && (date_from || date_to))
      throw ctx.fail('invalid_range', 'Choose signature year bounds or signed-date bounds.');
    if (year_from && year_to && year_from > year_to)
      throw ctx.fail('invalid_range', 'year_from must be on or before year_to.');
    dateRange(date_from, date_to);
    if (input.sort === 'relevance' && !query)
      throw ctx.fail('invalid_sort', 'Relevance sorting requires Portuguese search text.');
    if (input.number && !/^(?:\d+|\d{1,3}(?:\.\d{3})+)$/u.test(input.number))
      throw ctx.fail('invalid_number', 'The norm number has an invalid format.');
    const number = input.number && normalizeNumber(input.number);
    const sort = input.sort ?? (query ? 'relevance' : 'newest');
    const ref = await getReferenceSnapshot();
    const unknown: string[] = [];
    const typeNotices: string[] = [];
    const expandedTypes = new Set<string>();
    for (const requested of types ?? []) {
      const code = typeCode(requested, ref.types);
      if (!code) {
        unknown.push(requested);
        continue;
      }
      if (code.toLowerCase() !== requested.toLowerCase())
        typeNotices.push(`Read type ${requested} as ${code}.`);
      for (const sigla of expandTypeFamily(code, ref.types)) expandedTypes.add(sigla);
    }
    if (unknown.length)
      throw ctx.fail('invalid_type', `Not a Senado type code: ${unknown.join(', ')}.`);
    const filters = {
      ...(query && { query }),
      ...(types && { types, expanded_types: [...expandedTypes] }),
      ...(number && { number }),
      ...(year_from && { year_from }),
      ...(year_to && { year_to }),
      ...(date_from && { date_from }),
      ...(date_to && { date_to }),
      sort,
    };
    const liveYear =
      year_from && year_from === year_to
        ? year_from
        : date_from && date_to && date_from.slice(0, 4) === date_to.slice(0, 4)
          ? Number(date_from.slice(0, 4))
          : undefined;
    const empty =
      'Search in Portuguese, try a nickname, broaden the type or date range, or use brlaw_lookup_citation for a known number.';
    const live =
      !query && liveYear
        ? await observeYear(liveYear, ctx.signal)
            .then((observed) => ({ observed }))
            .catch((error: unknown) => {
              ctx.signal.throwIfAborted();
              if (!(error instanceof McpError) || typeof error.data?.reason !== 'string')
                throw error;
              const reason = fallbackReasons.get(error.data.reason);
              if (!reason) throw error;
              return {
                error,
                year: liveYear,
                notice: `${reason}. Used the local index for signature year ${liveYear}.`,
              };
            })
        : undefined;
    if (live && 'observed' in live) {
      const { observed } = live;
      const sorted = observed.rows
        .filter(
          (r) =>
            (!expandedTypes.size || (r.type !== undefined && expandedTypes.has(r.type))) &&
            (!number || r.number === number) &&
            (!date_from || r.date_signed >= date_from) &&
            (!date_to || r.date_signed <= date_to),
        )
        .sort(
          (a, b) =>
            (sort === 'oldest' ? 1 : -1) * a.date_signed.localeCompare(b.date_signed) ||
            a.id.localeCompare(b.id, 'en', { numeric: true }),
        );
      const rows = sorted
        .slice(offset, offset + Math.min(limit, 200))
        .map((row) => projectEmenta(row, ementa));
      return {
        source: 'senado' as const,
        observed_at: observed.observed_at,
        filters,
        rows,
        ...pageInfo(
          { limit, offset, page_token },
          ['brlaw_search_norms', 'senado', filters, sorted],
          sorted.length,
          rows.length,
          sorted.length ? typeNotices : [...typeNotices, empty],
        ),
      };
    }
    const fallback = live && 'error' in live ? live : undefined;
    const effective = {
      ...filters,
      ...(filters.expanded_types && { types: filters.expanded_types }),
      ...(fallback && { observedYear: fallback.year }),
      ...(ementa && { ementa }),
      limit: Math.min(limit, 200),
      offset,
    };
    const mirrorIdentity = ['brlaw_search_norms', 'mirror', filters];
    const page = await mirror
      .search(
        effective,
        ctx.signal,
        page_token
          ? ({ identity, generation }) =>
              page_token === pageToken([...mirrorIdentity, identity, generation])
          : undefined,
      )
      .catch((error: unknown) => {
        ctx.signal.throwIfAborted();
        if (fallback && error instanceof McpError && error.data?.reason === 'index_unavailable')
          throw fallback.error;
        throw error;
      });
    const { observed_years: _, ...coverage } = page.coverage;
    const notices = [...typeNotices];
    if (page.usedNot)
      notices.push('Read uppercase NOT as a literal exclusion within its OR alternative.');
    if (page.noWords)
      notices.push('No searchable word was found. Enter a word or a quoted phrase.');
    if (page.expansions.length)
      notices.push(`Expanded Portuguese number forms: ${page.expansions.join(', ')}.`);
    if (fallback) notices.push(fallback.notice);
    return {
      source: 'mirror' as const,
      coverage,
      filters,
      rows: page.rows,
      ...pageInfo(
        { limit, offset, page_token },
        [
          ...mirrorIdentity,
          page.identity,
          page.generation,
          ...(page.tokenMatch ? [page.tokenMatch] : []),
        ],
        page.total,
        page.rows.length,
        page.total || page.noWords ? notices : [...notices, empty],
      ),
    };
  },
  format: jsonContent,
});
