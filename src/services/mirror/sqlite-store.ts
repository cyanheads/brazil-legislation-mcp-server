/**
 * @fileoverview The framework mirror backend with transactional year replacement and fenced writes.
 * @module services/mirror/sqlite-store
 */

import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { invalidParams, serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import type {
  MirrorRow,
  MirrorStore,
  QueryOptions,
  SqliteHandle,
  SqlValue,
  SyncState,
} from '@cyanheads/mcp-ts-core/mirror';
import { z } from 'zod';
import type { EmentaMode } from './project-ementa.js';
import { schema } from './schema.js';
import { decodeYearCursor } from './year-cursor.js';

const version = 1;
const columns = [
  'id',
  'type',
  'number',
  'sequence',
  'signed_date',
  'year',
  'stf',
  'ementa',
  'nicknames',
  'aliases',
  'summary',
] as const;

type SearchRow = MirrorRow & { excerptStart?: number };

const stateSchema = z.object({
  status: z.enum(['pending', 'in_progress', 'complete', 'error']),
  mode: z.enum(['init', 'refresh']).optional(),
  cursor: z.string().optional(),
  checkpoint: z.string().optional(),
  completedAt: z.iso.datetime().optional(),
  startedAt: z.iso.datetime().optional(),
  total: z.int().nonnegative().optional(),
  error: z.string().optional(),
});

function transaction<T>(
  db: DatabaseSync,
  fn: () => T,
  mode: 'deferred' | 'immediate' = 'deferred',
): T {
  db.exec(mode === 'immediate' ? 'BEGIN IMMEDIATE' : 'BEGIN');
  try {
    const value = fn();
    db.exec('COMMIT');
    return value;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function handle(db: DatabaseSync): SqliteHandle {
  return {
    exec: (sql) => db.exec(sql),
    close: () => db.close(),
    prepare<TRow>(sql: string) {
      const stmt = db.prepare(sql);
      return {
        // The caller declares the row shape corresponding to its SQL projection.
        all: (...params) => stmt.all(...params) as TRow[],
        get: (...params) => stmt.get(...params) as TRow | undefined,
        run: (...params) => {
          const result = stmt.run(...params);
          return { changes: Number(result.changes), lastInsertRowid: result.lastInsertRowid };
        },
      };
    },
    transaction: (fn, mode) => transaction(db, fn, mode),
  };
}

/** The same recovery reason is used for a cold index and an inaccessible file. */
export function indexUnavailable() {
  return serviceUnavailable('The legislation search index is unavailable.', {
    reason: 'index_unavailable',
    recovery: {
      hint: 'Use a single-year listing or resolve a typed citation while the search index is unavailable.',
    },
  });
}

/** Read and validate the state projected by the framework runner. */
export function readState(db: SqliteHandle): SyncState {
  const row = db.prepare<{ state: string }>('SELECT state FROM sync WHERE slot = 1').get();
  if (!row) throw indexUnavailable();
  const parsed = stateSchema.safeParse(JSON.parse(row.state));
  if (!parsed.success) throw indexUnavailable();
  return parsed.data;
}

/** An aggregate SELECT always returns one row on a usable index. */
export function countNorms(
  db: SqliteHandle,
  sql = 'SELECT count(*) AS count FROM norms',
  params: SqlValue[] = [],
): number {
  const count = db.prepare<{ count: number }>(sql).get(...params);
  if (!count) throw indexUnavailable();
  return count.count;
}

function writeState(db: SqliteHandle, state: SyncState, existing: SyncState): void {
  const next = { completedAt: existing.completedAt, total: existing.total, ...state };
  db.prepare('UPDATE sync SET state = ? WHERE slot = 1').run(JSON.stringify(next));
}

function applyRows(db: SqliteHandle, rows: MirrorRow[], tombstones: string[]): void {
  const set = columns
    .slice(1)
    .map((key) => `${key} = excluded.${key}`)
    .join(', ');
  const upsert = db.prepare(
    `INSERT INTO norms (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')}) ON CONFLICT(id) DO UPDATE SET ${set} WHERE norms.summary <> excluded.summary`,
  );
  for (const row of rows)
    upsert.run(...columns.map((key) => (Object.hasOwn(row, key) ? (row[key] ?? null) : null)));
  const remove = db.prepare('DELETE FROM norms WHERE id = ?');
  for (const id of tombstones) remove.run(id);
}

function applyYear(db: SqliteHandle, year: number, observedAt: string, records: MirrorRow[]): void {
  applyRows(db, records, []);
  // An ID moved into another partition by a prior page is outside this deletion.
  db.prepare('DELETE FROM norms WHERE year = ? AND id NOT IN (SELECT value FROM json_each(?))').run(
    year,
    JSON.stringify(records.map(({ id }) => id)),
  );
  db.prepare(`INSERT INTO years (year, observed_at, count, stf) VALUES (?, ?, ?, ?)
    ON CONFLICT(year) DO UPDATE SET observed_at = excluded.observed_at, count = excluded.count, stf = excluded.stf`).run(
    year,
    observedAt,
    records.length,
    Number(records.some(({ stf }) => stf === 1)),
  );
  db.exec('UPDATE dataset SET generation = generation + 1 WHERE slot = 1');
}

function column(key: string): string {
  const found = columns.find((name) => name === key);
  if (!found) throw new Error('Unknown mirror column');
  return `n.${found}`;
}

/** Count and page against the caller's current read transaction. */
export function queryRows(
  db: SqliteHandle,
  { filters = [], sort, match, limit, offset }: QueryOptions,
  ementa?: EmentaMode,
) {
  const source = match ? 'norms_fts JOIN norms n ON n.rowid = norms_fts.rowid' : 'norms n';
  const predicates: string[] = [];
  const params: SqlValue[] = [];
  if (match) {
    predicates.push('norms_fts MATCH ?');
    params.push(match);
  }
  const operators = { eq: '=', ne: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=' } as const;
  for (const { column: key, op, value } of filters) {
    if (op === 'in' && Array.isArray(value)) {
      predicates.push(`${column(key)} IN (SELECT value FROM json_each(?))`);
      params.push(JSON.stringify(value));
    } else if (op !== 'in' && Object.hasOwn(operators, op) && !Array.isArray(value)) {
      predicates.push(`${column(key)} ${operators[op]} ?`);
      params.push(value);
    } else {
      throw new Error('Invalid mirror filter');
    }
  }
  const where = predicates.length ? `WHERE ${predicates.join(' AND ')}` : '';
  const order =
    sort === 'relevance' && match
      ? 'bm25(norms_fts, 1.0, 5.0), n.id'
      : sort && sort !== 'relevance'
        ? `${column(sort.column)} ${sort.direction === 'desc' ? 'DESC' : 'ASC'}, n.id`
        : 'n.rowid';
  try {
    const total = countNorms(db, `SELECT count(*) AS count FROM ${source} ${where}`, params);
    const matchContext = match && ementa !== 'full';
    const rows = db
      .prepare<MirrorRow & { indexRowId?: number }>(
        `SELECT n.*${matchContext ? ', n.rowid AS indexRowId' : ''} FROM ${source} ${where} ORDER BY ${order} LIMIT ? OFFSET ?`,
      )
      .all(...params, limit, offset);
    const excerptRows = matchContext
      ? rows
          .filter(({ stf }) => ementa === 'snippet' || stf === 1)
          .map(({ indexRowId }) => indexRowId)
      : [];
    const context = new Map(
      excerptRows.length > 0 && match
        ? db
            .prepare<{ rowid: number; marked: string }>(
              `SELECT rowid, highlight(norms_fts, 0, char(1), '') AS marked FROM norms_fts
               WHERE norms_fts MATCH ? AND rowid IN (SELECT value FROM json_each(?))`,
            )
            .all(match, JSON.stringify(excerptRows))
            .map(({ rowid, marked }) => [rowid, marked] as const)
        : [],
    );
    return {
      total,
      rows: rows.map<SearchRow>(({ indexRowId, ...row }) => {
        const markedEmenta = indexRowId === undefined ? undefined : context.get(indexRowId);
        const folded = row.ementa;
        if (markedEmenta === undefined || typeof folded !== 'string' || markedEmenta === folded)
          return row;
        // The first inserted marker identifies the original position even when that text repeats.
        let start = 0;
        while (start < folded.length && markedEmenta[start] === folded[start]) start++;
        return { ...row, excerptStart: folded.slice(0, start).split(' ').length - 1 };
      }),
    };
  } catch (error) {
    if (
      match &&
      error instanceof Error &&
      /fts5 expression tree is too large|fts5: parser stack overflow/iu.test(error.message)
    )
      throw invalidParams(
        'The legislation search query exceeds the index expression limit.',
        { reason: 'invalid_query' },
        { cause: error },
      );
    throw error;
  }
}

/** Catch database failures at the optional index boundary. */
export function isIndexUnavailable(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (
    'data' in error &&
    typeof error.data === 'object' &&
    error.data !== null &&
    'reason' in error.data
  ) {
    return error.data.reason === 'index_unavailable';
  }
  return (
    'code' in error &&
    typeof error.code === 'string' &&
    (error.code.startsWith('ERR_SQLITE_') || error.code.startsWith('SQLITE_'))
  );
}

/** A lazy SQLite store for the legs of the framework runner used by this server. */
export function createSqliteStore(path: string, now: () => number): MirrorStore {
  let opened: SqliteHandle | undefined;
  function open(): SqliteHandle {
    if (opened) return opened;
    let db: DatabaseSync | undefined;
    try {
      if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
      db = new DatabaseSync(path);
      db.exec('PRAGMA busy_timeout = 1500; PRAGMA foreign_keys = ON;');
      const connection = handle(db);
      if (
        path !== ':memory:' &&
        connection.prepare<{ journal_mode: string }>('PRAGMA journal_mode').get()?.journal_mode !==
          'wal'
      ) {
        db.exec('PRAGMA journal_mode = WAL');
      }
      const getVersion = connection.prepare<{ user_version: number }>('PRAGMA user_version');
      if (getVersion.get()?.user_version === 0) {
        connection.transaction(() => {
          if (getVersion.get()?.user_version !== 0) return;
          connection.exec(schema);
          connection
            .prepare('INSERT INTO dataset (slot, identity) VALUES (1, ?)')
            .run(randomUUID());
          connection.exec(`PRAGMA user_version = ${version}`);
        }, 'immediate');
      }
      if (getVersion.get()?.user_version !== version)
        throw new Error('Unsupported legislation index schema');
      opened = connection;
      return opened;
    } catch {
      db?.close();
      throw indexUnavailable();
    }
  }

  const held = 'WHERE slot = 1 AND owner = ? AND lease_generation = ? AND expires_ms > ?';
  const raw = () => Promise.try(open);

  return {
    close: () =>
      Promise.try(() => {
        opened?.close();
        opened = undefined;
      }),
    async [Symbol.asyncDispose]() {
      await this.close();
    },
    raw,
    async count() {
      return countNorms(await raw());
    },
    async integrityCheck() {
      const db = await raw();
      const results = ['integrity_check', 'quick_check'].flatMap((pragma) =>
        db.prepare<Record<string, string>>(`PRAGMA ${pragma}`).all().flatMap(Object.values),
      );
      return { ok: results.every((result) => result === 'ok'), results };
    },
    async query(options) {
      const db = await raw();
      return db.transaction(() => queryRows(db, options));
    },
    async getByIds(ids) {
      return (await raw())
        .prepare<MirrorRow>(`SELECT n.* FROM json_each(?) AS wanted
        JOIN norms n ON n.id = wanted.value ORDER BY wanted.key`)
        .all(JSON.stringify(ids));
    },
    async readState() {
      return readState(await raw());
    },
    async writeState(state) {
      const db = await raw();
      db.transaction(() => writeState(db, state, readState(db)), 'immediate');
    },
    async applyBatch(records, tombstones) {
      const db = await raw();
      db.transaction(() => {
        applyRows(db, records, tombstones);
        db.exec('UPDATE dataset SET generation = generation + 1 WHERE slot = 1');
      }, 'immediate');
    },
    syncLease: {
      async claim(owner, ttlMs) {
        try {
          const db = await raw();
          return db.transaction(() => {
            const current = now();
            const row = db
              .prepare<{ lease_generation: number }>(`UPDATE sync SET owner = ?,
              lease_generation = lease_generation + 1, expires_ms = ? WHERE slot = 1 AND expires_ms <= ?
              RETURNING lease_generation`)
              .get(owner, current + ttlMs, current);
            return row && { owner, generation: row.lease_generation, ttlMs };
          }, 'immediate');
        } catch (error) {
          if (
            error instanceof Error &&
            (('errcode' in error &&
              typeof error.errcode === 'number' &&
              (error.errcode & 255) === 5) ||
              ('code' in error &&
                typeof error.code === 'string' &&
                error.code.startsWith('SQLITE_BUSY')))
          )
            return;
          throw error;
        }
      },
      async commit(lease, state, records) {
        const db = await raw();
        return db.transaction(() => {
          if (!db.prepare(`SELECT 1 FROM sync ${held}`).get(lease.owner, lease.generation, now()))
            return false;
          const existing = readState(db);
          if (state.mode === 'refresh' && !existing.completedAt) throw indexUnavailable();
          if (records !== undefined) {
            if (state.cursor === undefined) throw new Error('Sync page omitted its year cursor');
            const cursor = decodeYearCursor(state.cursor);
            if (cursor.observed_at !== undefined)
              applyYear(db, cursor.next - 1, cursor.observed_at, records);
          }
          if (state.status === 'complete') {
            if (existing.cursor === undefined)
              throw new Error('Completed sweep omitted its year cursor');
            const cursor = decodeYearCursor(existing.cursor);
            if (cursor.next !== cursor.to + 1)
              throw new Error('Completed sweep omitted signature years');
            state.completedAt = new Date(now()).toISOString();
            if (cursor.intent === 'full') {
              db.prepare('UPDATE dataset SET last_complete_sweep = ? WHERE slot = 1').run(
                state.completedAt,
              );
            }
          }
          writeState(db, state, existing);
          db.prepare('UPDATE sync SET expires_ms = ? WHERE slot = 1').run(now() + lease.ttlMs);
          return true;
        }, 'immediate');
      },
      async renew(lease) {
        const db = await raw();
        return db.transaction(() => {
          const current = now();
          return (
            db
              .prepare(`UPDATE sync SET expires_ms = ? ${held}`)
              .run(current + lease.ttlMs, lease.owner, lease.generation, current).changes === 1
          );
        }, 'immediate');
      },
      async release(lease) {
        (await raw())
          .prepare(
            'UPDATE sync SET owner = NULL, expires_ms = 0 WHERE slot = 1 AND owner = ? AND lease_generation = ?',
          )
          .run(lease.owner, lease.generation);
      },
    },
  };
}
