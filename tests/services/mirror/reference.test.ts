/** @fileoverview Persisted last-good reference snapshots across service instances. */
import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, it, vi } from 'vitest';
import { createReferenceCache } from '@/services/mirror/reference.js';
import {
  bundledReference,
  type ReferenceSnapshot,
  type reference,
} from '@/services/senado/reference.js';

vi.mock('node:fs/promises', { spy: true });

it('reads installed JSON snapshots before the first refresh and uses the bundle when the directory is unavailable', async () => {
  const directory = await fs.mkdtemp(join(tmpdir(), 'brlaw-reference-test-'));
  const snapshot = {
    ...bundledReference,
    source: 'live',
    observed_at: '2026-12-02T13:00:00.000Z',
  } satisfies ReferenceSnapshot;

  try {
    const legacyPath = join(directory, 'reference.json');
    await fs.writeFile(legacyPath, JSON.stringify(snapshot));
    await expect(createReferenceCache(legacyPath).get()).resolves.toEqual(bundledReference);
    const older = { ...snapshot, observed_at: '2026-12-01T12:00:00.000Z' };
    const reader = createReferenceCache(directory, async () => older);
    await expect(reader.get()).resolves.toEqual(snapshot);
    await expect(reader.refresh(AbortSignal.timeout(5000))).resolves.toEqual(snapshot);
    await fs.writeFile(legacyPath, '{"source":"live"}');
    await expect(reader.get()).resolves.toEqual(snapshot);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

it('publishes complete refreshes and preserves the last good data across older, failed, or corrupt observations', async () => {
  const directory = await fs.mkdtemp(join(tmpdir(), 'brlaw-reference-test-'));
  const signal = new AbortController().signal;
  const newest: ReferenceSnapshot = {
    ...bundledReference,
    source: 'live',
    observed_at: '2026-12-02T13:00:00.000Z',
  };
  const older = { ...newest, observed_at: '2026-12-01T12:00:00.000Z' };
  const failure = new Error('Upstream request failed');
  const fetchReference = vi
    .fn<typeof reference>()
    .mockResolvedValueOnce(newest)
    .mockResolvedValueOnce(older)
    .mockResolvedValueOnce({ ...newest, actions: [] })
    .mockRejectedValueOnce(failure);
  const writer = createReferenceCache(directory, fetchReference);
  const reader = createReferenceCache(directory);

  try {
    await expect(reader.get()).resolves.toMatchObject({ source: 'bundle' });
    await expect(writer.refresh(signal)).resolves.toEqual(newest);
    expect(fetchReference).toHaveBeenCalledWith(signal, { refresh: true });
    await expect(reader.get()).resolves.toEqual(newest);
    await expect(writer.refresh(signal)).resolves.toEqual(newest);
    await expect(writer.refresh(signal)).rejects.toThrow();
    await expect(writer.refresh(signal)).rejects.toBe(failure);
    await expect(createReferenceCache(directory).get()).resolves.toEqual(newest);
    await fs.writeFile(join(directory, 'reference.json'), '{"source":"live"}');
    await expect(reader.get()).resolves.toEqual(newest);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

it('preserves the newest on-disk observation when two processes finish in reverse order', async () => {
  const directory = await fs.mkdtemp(join(tmpdir(), 'brlaw-reference-test-'));
  const signal = new AbortController().signal;
  const older = {
    ...bundledReference,
    source: 'live',
    observed_at: '2026-12-01T12:00:00.000Z',
  } satisfies ReferenceSnapshot;
  const newer = { ...older, observed_at: '2026-12-02T13:00:00.000Z' };
  const paused = Promise.withResolvers<void>();
  const resumed = Promise.withResolvers<void>();
  const mkdir = fs.mkdir;
  const spy = vi.mocked(fs.mkdir).mockImplementationOnce(async (path, options) => {
    paused.resolve();
    await resumed.promise;
    return mkdir(path, options);
  });
  const pending = createReferenceCache(directory, async () => older).refresh(signal);

  try {
    await Promise.race([paused.promise, pending]);
    const execute = promisify(execFile);
    const { stdout } = await execute(
      'bun',
      [
        '-e',
        `
          import { createReferenceCache } from './src/services/mirror/reference.ts';
          import { bundledReference } from './src/services/senado/reference.ts';
          const snapshot = { ...bundledReference, source: 'live', observed_at: process.argv[2] };
          const cache = createReferenceCache(process.argv[1], async () => snapshot);
          const result = await cache.refresh(AbortSignal.timeout(5000));
          process.stdout.write(result.observed_at);
        `,
        directory,
        newer.observed_at,
      ],
      { timeout: 5000 },
    );
    expect(stdout).toBe(newer.observed_at);
    resumed.resolve();
    await expect(pending).resolves.toEqual(newer);
    await expect(createReferenceCache(directory).get()).resolves.toEqual(newer);
  } finally {
    resumed.resolve();
    await Promise.allSettled([pending]);
    spy.mockRestore();
    await fs.rm(directory, { recursive: true, force: true });
  }
});
