/**
 * @fileoverview Senado year sync, legislation search, and exact indexed candidate lookup.
 * @module services/mirror/mirror
 */

import { join } from 'node:path';
import { serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import {
  defineMirror,
  type MirrorRow,
  type QueryFilter,
  type QueryOptions,
  type SqliteHandle,
  type SqlValue,
  type SyncMode,
  type SyncProgress,
  type SyncState,
} from '@cyanheads/mcp-ts-core/mirror';
import { type listYear, observeYear } from '../senado/senado-service.js';
import { type NormSummary, normSummarySchema } from '../senado/types.js';
import { compileSearchQuery } from './compile-search-query.js';
import { legislationDataDir } from './data-dir.js';
import { foldSearchText } from './fold-search-text.js';
import { type EmentaMode, projectEmenta } from './project-ementa.js';
import {
  countNorms,
  createSqliteStore,
  indexUnavailable,
  isIndexUnavailable,
  queryRows,
  readState,
} from './sqlite-store.js';
import { decodeYearCursor, type YearCursor } from './year-cursor.js';

/** Earliest populated year in the verified Senado inventory sweep. */
export const verifiedFloor = 1808;

const dayMs = 24 * 60 * 60 * 1000;
const signingYear = new Intl.DateTimeFormat('en', {
  year: 'numeric',
  timeZone: 'America/Sao_Paulo',
});

interface YearObservation {
  count: number;
  observed_at: string;
  year: number;
}

export interface Coverage {
  indexed_year_from?: number;
  indexed_year_to?: number;
  last_complete_sweep?: string;
  last_refresh?: string;
  observed_stf_years: number[];
  observed_years: YearObservation[];
  ready: boolean;
  status: SyncState['status'] | 'unavailable';
  total?: number;
  verified_floor: number;
}

interface Dataset {
  generation: number;
  identity: string;
  last_complete_sweep: string | null;
}

export interface SearchQuery {
  date_from?: string;
  date_to?: string;
  ementa?: EmentaMode;
  limit: number;
  number?: string;
  observedYear?: number;
  offset: number;
  query?: string;
  sort: 'relevance' | 'newest' | 'oldest';
  types?: string[];
  year_from?: number;
  year_to?: number;
}

type NicknameQuery = { nickname: string };

export type CandidateQuery =
  | { id: string }
  | (NicknameQuery & { fallback?: NicknameQuery & { aliasId?: string; years: number[] } })
  | {
      types: string[];
      number?: string;
      years?: number[];
      date?: string;
      sequence?: string;
    };

interface MirrorOptions {
  fetchYear?: typeof listYear;
  floor?: number;
  now?: () => number;
  path?: string;
  syncLeaseTtlMs?: number;
}

/**
 * Whether a folded alias names the folded nickname: the same words, optionally followed only by
 * parenthetical qualifiers such as a year or abbreviation (`marco civil da internet (2014)`).
 */
function aliasNames(alias: string, nickname: string): boolean {
  return alias.startsWith(nickname) && /^(?: \([^()]*\))*$/u.test(alias.slice(nickname.length));
}

function aliasSet(nicknames: string[]): string[] {
  return Array.from(
    new Set(
      nicknames
        .flatMap((alias) => [
          alias,
          ...Array.from(alias.matchAll(/\([^()]+\)/gu), ([match]) => match.slice(1, -1)),
        ])
        .map(foldSearchText)
        .filter(Boolean),
    ),
  );
}

/** Check a live record with the same alias rules used by the index. */
export function matchesNickname(nicknames: string[], nickname: string): boolean {
  const folded = foldSearchText(nickname);
  return aliasSet(nicknames).some((alias) => aliasNames(alias, folded));
}

function toRow(summary: NormSummary, year: number): MirrorRow {
  const aliases = aliasSet(summary.nicknames);
  return {
    id: summary.id,
    type: summary.type ?? null,
    number: summary.number ?? null,
    sequence: summary.sequence ?? null,
    signed_date: summary.date_signed,
    year,
    stf: Number(summary.stf_ruling),
    ementa: foldSearchText(summary.ementa ?? ''),
    nicknames: aliases.join(' '),
    aliases: JSON.stringify(aliases),
    summary: JSON.stringify(summary),
  };
}

function readSummary(value: SqlValue | undefined): NormSummary {
  if (typeof value !== 'string') throw indexUnavailable();
  const parsed = normSummarySchema.safeParse(JSON.parse(value));
  if (!parsed.success) throw indexUnavailable();
  return parsed.data;
}

function dataset(db: SqliteHandle): Dataset {
  const current = db
    .prepare<Dataset>(
      'SELECT identity, generation, last_complete_sweep FROM dataset WHERE slot = 1',
    )
    .get();
  if (!current) throw indexUnavailable();
  return current;
}

function coverage(db: SqliteHandle, floor: number, data = dataset(db)): Coverage {
  const sync = readState(db);
  const years = db
    .prepare<YearObservation & { stf: number }>(
      'SELECT year, observed_at, count, stf FROM years ORDER BY year',
    )
    .all();
  const first = years.at(0);
  const last = years.at(-1);
  const total = countNorms(db);
  return {
    status: sync.status,
    ready: data.last_complete_sweep !== null,
    verified_floor: floor,
    ...(first && last && { indexed_year_from: first.year, indexed_year_to: last.year }),
    ...(data.last_complete_sweep !== null && { last_complete_sweep: data.last_complete_sweep }),
    ...(sync.completedAt && { last_refresh: sync.completedAt }),
    total,
    observed_years: years.map(({ year, observed_at, count }) => ({ year, observed_at, count })),
    observed_stf_years: years.filter(({ stf }) => stf === 1).map(({ year }) => year),
  };
}

function candidateRows(db: SqliteHandle, query: CandidateQuery): NormSummary[] {
  if ('nickname' in query) {
    const nickname = foldSearchText(query.nickname);
    // The range holds every alias that continues the nickname with " (", a qualified form.
    const rows = db
      .prepare<{ id: string; alias: string; summary: string }>(`SELECT n.id, a.alias,
      n.summary FROM norm_aliases a JOIN norms n ON n.id = a.norm_id
      WHERE a.alias = ? OR (a.alias >= ? AND a.alias < ?)
      ORDER BY n.signed_date DESC, n.id`)
      .all(nickname, `${nickname} (`, `${nickname} )`)
      .filter(({ alias }) => aliasNames(alias, nickname));
    return [...new Map(rows.map((row) => [row.id, row.summary])).values()].map(readSummary);
  }
  if ('id' in query) {
    return db
      .prepare<{ summary: string }>('SELECT summary FROM norms WHERE id = ?')
      .all(query.id)
      .map(({ summary }) => readSummary(summary));
  }
  const clauses = ['type IN (SELECT value FROM json_each(?))'];
  const bindings: SqlValue[] = [JSON.stringify(query.types)];
  if (query.years) {
    clauses.push('year IN (SELECT value FROM json_each(?))');
    bindings.push(JSON.stringify(query.years));
  }
  if (query.number !== undefined) {
    clauses.push('number = ?');
    bindings.push(query.number);
  }
  if (query.date !== undefined) {
    if (query.number === undefined) clauses.push('number IS NULL');
    clauses.push('signed_date = ?');
    bindings.push(query.date);
  }
  if (query.sequence !== undefined) {
    clauses.push('sequence = ?');
    bindings.push(query.sequence);
  }
  return db
    .prepare<{ summary: string }>(
      `SELECT summary FROM norms WHERE ${clauses.join(' AND ')} ORDER BY signed_date DESC, id`,
    )
    .all(...bindings)
    .map(({ summary }) => readSummary(summary));
}

function searchOptions(query: SearchQuery): QueryOptions {
  const filters: QueryFilter[] = [];
  if (query.types) filters.push({ column: 'type', op: 'in', value: query.types });
  if (query.number !== undefined) filters.push({ column: 'number', op: 'eq', value: query.number });
  if (query.year_from !== undefined)
    filters.push({ column: 'year', op: 'gte', value: query.year_from });
  if (query.year_to !== undefined)
    filters.push({ column: 'year', op: 'lte', value: query.year_to });
  if (query.date_from !== undefined)
    filters.push({ column: 'signed_date', op: 'gte', value: query.date_from });
  if (query.date_to !== undefined)
    filters.push({ column: 'signed_date', op: 'lte', value: query.date_to });
  return {
    filters,
    sort:
      query.sort === 'relevance'
        ? 'relevance'
        : { column: 'signed_date', direction: query.sort === 'newest' ? 'desc' : 'asc' },
    limit: query.limit,
    offset: query.offset,
  };
}

/** Instantiate an independent service around a persistent file or a test store. */
export function createLegislationMirror({
  path = join(legislationDataDir(), 'legislation.sqlite'),
  now = Date.now,
  floor = verifiedFloor,
  fetchYear,
  syncLeaseTtlMs,
}: MirrorOptions = {}) {
  const store = createSqliteStore(path, now);
  const observe: typeof observeYear = fetchYear
    ? async (year, signal, options) => ({
        rows: await fetchYear(year, signal, options),
        observed_at: new Date(now()).toISOString(),
      })
    : observeYear;
  const runner = defineMirror({
    name: 'brazil-legislation',
    store,
    ...(syncLeaseTtlMs !== undefined && { syncLeaseTtlMs }),
    async *sync({ cursor, mode, signal }) {
      const db = await store.raw();
      const previous = dataset(db).last_complete_sweep;
      const to = Number(signingYear.format(now()));
      // Compare calendar days so a full sweep's running time cannot push the next sweep by a day.
      const full =
        mode === 'init' ||
        previous === null ||
        Math.floor(now() / dayMs) - Math.floor(Date.parse(previous) / dayMs) >= 7;
      let position: YearCursor =
        cursor === undefined
          ? {
              version: 1,
              intent: full ? 'full' : 'recent',
              from: full ? floor : Math.max(floor, to - 1),
              to,
              next: full ? floor : Math.max(floor, to - 1),
            }
          : decodeYearCursor(cursor);
      // Persist scheduling intent before the first upstream request can fail.
      if (cursor === undefined) yield { records: [], cursor: JSON.stringify(position) };
      for (let year = position.next; year <= position.to; year++) {
        signal.throwIfAborted();
        let observation = await observe(year, signal, { refresh: true });
        if (
          observation.rows.length === 0 &&
          db.prepare('SELECT 1 FROM years WHERE year = ? AND count > 0').get(year)
        ) {
          observation = await observe(year, signal, { refresh: true, unconditional: true });
        }

        const rows = new Map<string, MirrorRow>();
        for (const summary of observation.rows) {
          if (!summary.date_signed.startsWith(`${year}-`)) {
            throw serviceUnavailable(
              'Senado returned a norm outside the requested signature year.',
              { reason: 'upstream_response_invalid' },
            );
          }
          const row = toRow(summary, year);
          const previous = rows.get(summary.id);
          if (previous && previous.summary !== row.summary) {
            throw serviceUnavailable(
              'Senado returned conflicting rows for a norm in the requested year.',
              { reason: 'upstream_response_invalid' },
            );
          }
          rows.set(summary.id, row);
        }
        position = { ...position, next: year + 1, observed_at: observation.observed_at };
        yield { records: Array.from(rows.values()), cursor: JSON.stringify(position) };
      }
    },
  });

  return {
    close: () => runner.close(),
    /** Availability, completion, and observations from one SQLite snapshot. */
    async status(): Promise<Coverage> {
      try {
        const db = await store.raw();
        return db.transaction(() => coverage(db, floor));
      } catch (error) {
        if (!isIndexUnavailable(error)) throw error;
        return {
          status: 'unavailable',
          ready: false,
          verified_floor: floor,
          observed_years: [],
          observed_stf_years: [],
        };
      }
    },
    /** Reuse interrupted init instead of starting a refresh from incomplete coverage. */
    async runSync(mode: SyncMode, signal: AbortSignal, onProgress?: SyncProgress) {
      signal.throwIfAborted();
      const state = await store.readState();
      const interruptedInit =
        state.mode === 'init' && (state.status === 'error' || state.status === 'in_progress');
      if (mode === 'refresh' && !interruptedInit && !state.completedAt) throw indexUnavailable();
      return runner.runSync({
        mode: interruptedInit ? 'init' : mode,
        signal,
        ...(onProgress && { onProgress }),
      });
    },
    /** Return query results and the dataset version to bind the continuation token. */
    async search(
      query: SearchQuery,
      signal: AbortSignal,
      literalContinuation?: (snapshot: Pick<Dataset, 'identity' | 'generation'>) => boolean,
    ) {
      signal.throwIfAborted();
      const options = searchOptions(query);
      const expanded = query.query ? compileSearchQuery(query.query) : undefined;
      try {
        const db = await store.raw();
        signal.throwIfAborted();
        return db.transaction(() => {
          const data = dataset(db);
          if (data.last_complete_sweep === null) throw indexUnavailable();
          const indexed = coverage(db, floor, data);
          if (
            query.observedYear !== undefined &&
            !indexed.observed_years.some(({ year }) => year === query.observedYear)
          ) {
            throw indexUnavailable();
          }
          // A valid pre-expansion continuation must keep its original matches and rank.
          const compiled =
            query.query &&
            expanded?.expansions.length &&
            !expanded.reinterpreted &&
            literalContinuation?.(data)
              ? compileSearchQuery(query.query, false)
              : expanded;
          const { rows, total } = queryRows(
            db,
            { ...options, ...(compiled && { match: compiled.match }) },
            query.ementa,
          );
          return {
            rows: rows.map(({ summary, excerptStart }) =>
              projectEmenta(readSummary(summary), query.ementa, excerptStart),
            ),
            total,
            coverage: indexed,
            identity: data.identity,
            generation: data.generation,
            ...((compiled?.expansions.length || compiled?.reinterpreted) && {
              tokenMatch: compiled.match,
            }),
            usedNot: compiled?.usedNot,
            noWords: compiled?.noWords,
            expansions: compiled?.expansions ?? [],
          };
        });
      } catch (error) {
        if (!isIndexUnavailable(error)) throw error;
        throw indexUnavailable();
      }
    },
    /** Undefined signals that the corpus has not completed a full sweep. */
    async findCandidates(query: CandidateQuery, signal: AbortSignal) {
      signal.throwIfAborted();
      try {
        const db = await store.raw();
        signal.throwIfAborted();
        return db.transaction(() => {
          const { last_complete_sweep } = dataset(db);
          if (last_complete_sweep === null) return;
          const bounds = db
            .prepare<{ first: number | null; last: number | null }>(
              'SELECT MIN(year) AS first, MAX(year) AS last FROM years',
            )
            .get();
          const { completedAt } = readState(db);
          const exact = candidateRows(db, query);
          const fallback = 'nickname' in query && exact.length === 0 ? query.fallback : undefined;
          let rows = exact;
          let fallbackYearMiss = false;
          if (fallback) {
            const inYear = (row: NormSummary) =>
              fallback.years.includes(Number(row.date_signed.slice(0, 4)));
            const alias = fallback.aliasId ? candidateRows(db, { id: fallback.aliasId }) : [];
            rows = alias.filter(inYear);
            if (!rows.length) {
              rows = candidateRows(db, fallback).filter(inYear);
              fallbackYearMiss = alias.length > 0 && rows.length === 0;
            }
          }
          return {
            rows,
            ...(fallback && {
              matchedFallback: true,
              fallbackYearMiss,
            }),
            coverage: {
              ...(bounds &&
                bounds.first !== null &&
                bounds.last !== null && {
                  indexed_year_from: bounds.first,
                  indexed_year_to: bounds.last,
                }),
              last_complete_sweep,
              ...(completedAt && { last_refresh: completedAt }),
            },
          };
        });
      } catch (error) {
        if (!isIndexUnavailable(error)) throw error;
        return;
      }
    },
    /** Opportunistic enrichment may use already committed pages of a cold index. */
    async getByIds(ids: string[], signal: AbortSignal): Promise<NormSummary[]> {
      signal.throwIfAborted();
      if (!ids.length) return [];
      try {
        const rows = await store.getByIds(ids);
        signal.throwIfAborted();
        return rows.map(({ summary }) => readSummary(summary));
      } catch (error) {
        if (!isIndexUnavailable(error)) throw error;
        return [];
      }
    },
    /** Check both SQLite btrees and FTS external-content consistency. */
    async verify() {
      const db = await store.raw();
      db.exec("INSERT INTO norms_fts(norms_fts, rank) VALUES('integrity-check', 1)");
      return { ...(await store.integrityCheck()), coverage: await this.status() };
    },
  };
}

export const mirror = createLegislationMirror();
