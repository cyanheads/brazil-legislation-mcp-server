/**
 * @fileoverview Last-good Senado reference snapshots shared by lifecycle and server processes.
 * @module services/mirror/reference
 */

import { mkdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ZodError } from 'zod';
import {
  bundledReference,
  type ReferenceSnapshot,
  reference,
  referenceSnapshotSchema,
} from '../senado/reference.js';
import { legislationDataDir } from './data-dir.js';
import { isIndexUnavailable } from './sqlite-store.js';

/** Configure the shared reference store while keeping the bundled version available. */
export function createReferenceCache(dir: string, fetchReference = reference) {
  const path = join(dir, 'reference.sqlite');
  const legacyPath = join(dir, 'reference.json');
  let cached = bundledReference;
  let previous: string | undefined;

  function remember(text: string) {
    if (text !== previous) {
      const snapshot = referenceSnapshotSchema.parse(JSON.parse(text));
      if (
        snapshot.source === 'live' &&
        Date.parse(snapshot.observed_at) >= Date.parse(cached.observed_at)
      )
        cached = snapshot;
      previous = text;
    }
    return cached;
  }

  function read(db: DatabaseSync) {
    const row = db.prepare('SELECT snapshot FROM reference_snapshot WHERE slot = 1').get();
    return typeof row?.snapshot === 'string' ? row.snapshot : undefined;
  }

  function unavailable(error: unknown) {
    return (
      error instanceof SyntaxError ||
      error instanceof ZodError ||
      isIndexUnavailable(error) ||
      (error instanceof Error &&
        'code' in error &&
        ['ENOENT', 'EACCES', 'EPERM', 'EISDIR', 'ENOTDIR', 'EIO'].includes(String(error.code)))
    );
  }

  return {
    /** Read a committed snapshot, with the legacy file as a fallback before the first refresh. */
    async get(): Promise<ReferenceSnapshot> {
      try {
        await stat(path);
        // A read-write connection can recover a hot journal left by a terminated writer.
        using db = new DatabaseSync(path);
        db.exec('PRAGMA busy_timeout = 1500');
        if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'reference_snapshot'").get()) {
          const text = read(db);
          if (text !== undefined) return remember(text);
        }
      } catch (error) {
        if (!unavailable(error)) throw error;
      }
      try {
        return remember(await readFile(legacyPath, 'utf8'));
      } catch (error) {
        if (!unavailable(error)) throw error;
      }
      return cached;
    },
    /** Fully validate the replacement before atomically publishing it beside the index. */
    async refresh(signal: AbortSignal): Promise<ReferenceSnapshot> {
      const loaded = await fetchReference(signal, { refresh: true });
      const snapshot = referenceSnapshotSchema.parse(loaded);
      if (snapshot.source !== 'live')
        throw new Error('Reference refresh must observe all four live vocabularies');
      const current = await this.get();
      signal.throwIfAborted();
      const observedAt = Date.parse(snapshot.observed_at);
      if (observedAt <= Date.parse(current.observed_at)) return current;
      await mkdir(dir, { recursive: true });
      signal.throwIfAborted();
      using db = new DatabaseSync(path);
      db.exec(`
        PRAGMA busy_timeout = 1500;
        PRAGMA synchronous = FULL;
        CREATE TABLE IF NOT EXISTS reference_snapshot (
          slot INTEGER PRIMARY KEY CHECK (slot = 1),
          observed_at_ms INTEGER NOT NULL,
          snapshot TEXT NOT NULL
        ) STRICT;
      `);
      db.prepare(`
        INSERT INTO reference_snapshot (slot, observed_at_ms, snapshot) VALUES (1, ?, ?)
        ON CONFLICT (slot) DO UPDATE SET
          observed_at_ms = excluded.observed_at_ms,
          snapshot = excluded.snapshot
        WHERE excluded.observed_at_ms > reference_snapshot.observed_at_ms
      `).run(observedAt, JSON.stringify(snapshot));
      const published = read(db);
      if (published === undefined) throw new Error('Reference snapshot missing after publication');
      return remember(published);
    },
  };
}

const cache = createReferenceCache(legislationDataDir());

/** Read the active reference bundle or a completed live refresh. */
export function getReferenceSnapshot(): Promise<ReferenceSnapshot> {
  return cache.get();
}

/** Fetch and atomically replace all four live reference vocabularies. */
export function refreshReferenceSnapshot(signal: AbortSignal): Promise<ReferenceSnapshot> {
  return cache.refresh(signal);
}
