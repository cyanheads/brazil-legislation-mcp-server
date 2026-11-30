/** @fileoverview Persisted last-good reference snapshots across service instances. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createReferenceCache } from '@/services/mirror/reference.js';
import {
  bundledReference,
  type ReferenceSnapshot,
  type reference,
} from '@/services/senado/reference.js';

it('publishes complete refreshes and preserves the last good data across older, failed, or corrupt observations', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'brlaw-reference-test-'));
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
    await writeFile(join(directory, 'reference.json'), '{"source":"live"}');
    await expect(reader.get()).resolves.toEqual(newest);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
