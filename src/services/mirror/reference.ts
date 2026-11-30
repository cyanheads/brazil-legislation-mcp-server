/**
 * @fileoverview Last-good Senado reference snapshots shared by lifecycle and server processes.
 * @module services/mirror/reference
 */

import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ZodError } from 'zod';
import {
  bundledReference,
  type ReferenceSnapshot,
  reference,
  referenceSnapshotSchema,
} from '../senado/reference.js';
import { legislationDataDir } from './data-dir.js';

/** Configure the shared reference file while keeping the bundled version available. */
export function createReferenceCache(dir: string, fetchReference = reference) {
  const path = join(dir, 'reference.json');
  let cached = bundledReference;
  let previous: string | undefined;

  return {
    /** See atomic replacements by other processes and preserve the latest usable snapshot. */
    async get(): Promise<ReferenceSnapshot> {
      try {
        const text = await readFile(path, 'utf8');
        if (text !== previous) {
          const snapshot = referenceSnapshotSchema.parse(JSON.parse(text));
          if (snapshot.source === 'live' && snapshot.observed_at >= cached.observed_at)
            cached = snapshot;
          previous = text;
        }
      } catch (error) {
        if (
          !(
            error instanceof SyntaxError ||
            error instanceof ZodError ||
            (error instanceof Error &&
              'code' in error &&
              ['ENOENT', 'EACCES', 'EPERM', 'EISDIR', 'ENOTDIR', 'EIO'].includes(
                String(error.code),
              ))
          )
        ) {
          throw error;
        }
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
      if (snapshot.observed_at < current.observed_at) return current;
      const temporary = `${path}.${randomUUID()}.tmp`;
      await mkdir(dir, { recursive: true });
      try {
        const text = JSON.stringify(snapshot);
        await writeFile(temporary, text, { flag: 'wx', mode: 0o600, signal, flush: true });
        signal.throwIfAborted();
        await rename(temporary, path);
        cached = snapshot;
        previous = text;
        return snapshot;
      } catch (error) {
        await unlink(temporary).catch((cleanup: unknown) => {
          if (!(cleanup instanceof Error && 'code' in cleanup && cleanup.code === 'ENOENT'))
            throw cleanup;
        });
        throw error;
      }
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
