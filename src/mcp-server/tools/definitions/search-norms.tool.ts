/** @fileoverview Searches the legislation index or browses a live signature year. */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { mirror } from '../../../services/mirror/mirror.js';
import { getReferenceSnapshot } from '../../../services/mirror/reference.js';
import { expandTypeFamily } from '../../../services/senado/reference.js';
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
} from '../contracts.js';

const year = z.int().min(1000).max(9999).optional();
export const searchNorms = tool('brlaw_search_norms', {
  description:
    'Search Portuguese ementas (official summaries) and apelidos (nicknames) across indexed Brazilian federal norms. Browse Senado live by omitting query and setting both signature year bounds to the same year or both dates within one year. Use brlaw_lookup_citation for a specific citation and next_offset to continue a search.',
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
      reason: 'invalid_number',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'The norm number contains unsupported characters.',
      recovery:
        'Use digits with optional Portuguese thousands separators, such as 13709 or 13.709.',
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
      'Portuguese words to match accent-insensitively in ementas and nicknames.',
    ),
    types: z
      .array(z.string().trim().min(1))
      .optional()
      .describe(
        'Senado type codes from brlaw_list_reference. Family siglas such as LEI also select their subtypes.',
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
    ...pageInput,
  }),
  output: z.object({
    rows: z.array(normSummarySchema).describe('Federal norm summaries in the requested order.'),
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
    const { query, types, year_from, year_to, date_from, date_to, limit, offset, page_token } =
      input;
    if ((year_from || year_to) && (date_from || date_to))
      throw ctx.fail('invalid_range', 'Choose signature year bounds or signed-date bounds.');
    if (year_from && year_to && year_from > year_to)
      throw ctx.fail('invalid_range', 'year_from must be on or before year_to.');
    dateRange(date_from, date_to);
    if (input.sort === 'relevance' && !query)
      throw ctx.fail('invalid_sort', 'Relevance sorting requires Portuguese search text.');
    if (input.number && !/^(?:\d+|\d{1,3}(?:\.\d{3})+)$/u.test(input.number))
      throw ctx.fail('invalid_number', 'The norm number has an invalid format.');
    const number = input.number?.replaceAll('.', '');
    const sort = input.sort ?? (query ? 'relevance' : 'newest');
    const ref = await getReferenceSnapshot();
    const expanded = types?.flatMap((t) =>
      expandTypeFamily(
        ref.types.find((row) => row.sigla?.toLowerCase() === t.toLowerCase())?.sigla ?? t,
        ref.types,
      ),
    );
    const filters = {
      ...(query && { query }),
      ...(types?.length && { types, expanded_types: [...new Set(expanded)] }),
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
    if (!query && liveYear) {
      const observed = await observeYear(liveYear, ctx.signal);
      const sorted = observed.rows
        .filter(
          (r) =>
            (!expanded?.length || (r.type !== undefined && expanded.includes(r.type))) &&
            (!number || r.number === number) &&
            (!date_from || r.date_signed >= date_from) &&
            (!date_to || r.date_signed <= date_to),
        )
        .sort(
          (a, b) =>
            (sort === 'oldest' ? 1 : -1) * a.date_signed.localeCompare(b.date_signed) ||
            a.id.localeCompare(b.id, 'en', { numeric: true }),
        );
      const rows = sorted.slice(offset, offset + Math.min(limit, 200));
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
          sorted.length ? [] : [empty],
        ),
      };
    }
    const effective = {
      ...filters,
      ...(expanded?.length && { types: expanded }),
      limit: Math.min(limit, 200),
      offset,
    };
    const page = await mirror.search(effective, ctx.signal);
    const { observed_years: _, ...coverage } = page.coverage;
    return {
      source: 'mirror' as const,
      coverage,
      filters,
      rows: page.rows,
      ...pageInfo(
        { limit, offset, page_token },
        ['brlaw_search_norms', 'mirror', filters, page.identity, page.generation],
        page.total,
        page.rows.length,
        page.total ? [] : [empty],
      ),
    };
  },
  format: jsonContent,
});
