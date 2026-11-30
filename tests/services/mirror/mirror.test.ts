/** @fileoverview Real SQLite and FTS tests for year sync, search, and leases. */
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createLegislationMirror, type SearchQuery } from '@/services/mirror/mirror.js';
import { createSqliteStore } from '@/services/mirror/sqlite-store.js';
import type { listYear } from '@/services/senado/senado-service.js';
import type { NormSummary } from '@/services/senado/types.js';

const signal = new AbortController().signal;
const query: SearchQuery = { limit: 10, offset: 0, sort: 'newest' };
const lgpd: NormSummary = {
  id: '27457334',
  number: '13709',
  type: 'LEI-n',
  type_name: 'Lei Numerada',
  date_signed: '2018-08-14',
  name: 'Lei nº 13.709 de 14/08/2018',
  nicknames: ['Lei Geral de Proteção de Dados (2018) (LGPD)'],
  ementa: 'Dispõe sobre a proteção de dados pessoais.',
  stf_ruling: false,
};
const adi: NormSummary = {
  id: '33390000',
  number: '6587',
  type: 'ADI',
  type_name: 'Ação Direta de Inconstitucionalidade',
  date_signed: '2020-12-17',
  name: 'ADI 6587',
  nicknames: [],
  ementa: 'Proteção constitucional.',
  stf_ruling: true,
};
let directory: string;
let path: string;
let nowMs: number;
const now = () => nowMs;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'brlaw-mirror-test-'));
  path = join(directory, 'legislation.sqlite');
  nowMs = Date.parse('2020-12-30T12:00:00Z');
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

it('persists a failed year and resumes it before refresh, with FTS, exact aliases, and snapshot pagination', async () => {
  const failure = new Error('Upstream fixture unavailable');
  const fetchYear = vi
    .fn<typeof listYear>()
    .mockResolvedValueOnce([lgpd, lgpd])
    .mockRejectedValueOnce(failure)
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([adi]);
  const first = createLegislationMirror({ path, floor: 2018, now, fetchYear });
  try {
    await expect(first.runSync('refresh', signal)).rejects.toMatchObject({
      data: { reason: 'index_unavailable' },
    });
    await expect(first.runSync('init', signal)).rejects.toBe(failure);
    await expect(first.status()).resolves.toMatchObject({
      ready: false,
      indexed_year_from: 2018,
      indexed_year_to: 2018,
      total: 1,
    });
    await expect(first.search(query, signal)).rejects.toMatchObject({
      data: { reason: 'index_unavailable' },
    });
    await expect(first.getByIds(['27457334'], signal)).resolves.toEqual([lgpd]);
  } finally {
    await first.close();
  }
  const reopened = createLegislationMirror({ path, floor: 2018, now, fetchYear });
  try {
    await reopened.runSync('refresh', signal);
    expect(fetchYear.mock.calls.map(([year]) => year)).toEqual([2018, 2019, 2019, 2020]);
    const page = await reopened.search({ ...query, query: 'PROTECAO', limit: 1 }, signal);
    expect(page.rows).toEqual([adi]);
    expect(page.total).toBe(2);
    expect(page.coverage).toMatchObject({
      ready: true,
      indexed_year_from: 2018,
      indexed_year_to: 2020,
      observed_stf_years: [2020],
      observed_years: [
        { year: 2018, count: 1 },
        { year: 2019, count: 0 },
        { year: 2020, count: 1 },
      ],
    });
    await expect(
      reopened.search({ ...query, query: 'proteção', limit: 1, offset: 1 }, signal),
    ).resolves.toMatchObject({
      identity: page.identity,
      generation: page.generation,
      rows: [lgpd],
      total: 2,
    });
    await expect(
      reopened.search({ ...query, query: 'proteção', offset: 2 }, signal),
    ).resolves.toMatchObject({ rows: [], total: 2 });
    await expect(
      reopened.search(
        { ...query, types: ['LEI-n'], date_to: '2018-08-14', number: '13709' },
        signal,
      ),
    ).resolves.toMatchObject({ rows: [lgpd], total: 1 });
    const indexed = {
      rows: [lgpd],
      coverage: {
        indexed_year_from: 2018,
        indexed_year_to: 2020,
        last_complete_sweep: '2020-12-30T12:00:00.000Z',
        last_refresh: '2020-12-30T12:00:00.000Z',
      },
    };
    await expect(reopened.findCandidates({ nickname: '  lGpD ' }, signal)).resolves.toEqual(
      indexed,
    );
    await expect(reopened.findCandidates({ id: '27457334' }, signal)).resolves.toEqual(indexed);
    await expect(
      reopened.findCandidates({ types: ['LEI-n'], date: '2018-08-14' }, signal),
    ).resolves.toEqual({ ...indexed, rows: [] });
    await expect(
      reopened.findCandidates({ nickname: 'proteção de dados' }, signal),
    ).resolves.toEqual({ ...indexed, rows: [] });
    await expect(reopened.verify()).resolves.toMatchObject({ ok: true });
  } finally {
    await reopened.close();
  }
});

it('finds a whole nickname without its parenthetical year or abbreviation', async () => {
  const civil = (year: number, nicknames: string[]): NormSummary => ({
    ...lgpd,
    id: String(year),
    number: String(year),
    date_signed: `${year}-01-10`,
    name: `Lei nº ${year}`,
    nicknames,
  });
  const older = civil(2019, ['Código Civil (2019) (CC)']);
  const newer = civil(2020, ['Código Civil (2020)', 'Código Civil (2020) (CC)']);
  const fetchYear = vi
    .fn<typeof listYear>()
    .mockImplementation(async (year) =>
      year === 2018 ? [lgpd] : year === 2019 ? [older] : [newer],
    );
  const mirror = createLegislationMirror({ path, floor: 2018, now, fetchYear });
  try {
    await mirror.runSync('init', signal);
    const find = async (nickname: string) =>
      (await mirror.findCandidates({ nickname }, signal))?.rows;
    await expect(find('Lei Geral de Proteção de Dados')).resolves.toEqual([lgpd]);
    await expect(find('lei geral de protecao de dados (2018)')).resolves.toEqual([lgpd]);
    await expect(find('Código  Civil')).resolves.toEqual([newer, older]);
    await expect(find('cc')).resolves.toEqual([newer, older]);
    await expect(find('Lei Geral de Proteção')).resolves.toEqual([]);
    await expect(find('Lei Geral de Proteção de Dados (2019)')).resolves.toEqual([]);
  } finally {
    await mirror.close();
  }
});

it('confirms an unexpected empty year before deleting records and keeps the last completed full sweep', async () => {
  const fetchYear = vi
    .fn<typeof listYear>()
    .mockResolvedValueOnce([lgpd])
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([adi])
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([]);
  const mirror = createLegislationMirror({ path, floor: 2018, now, fetchYear });
  try {
    await mirror.runSync('init', signal);
    const initial = await mirror.search(query, signal);
    nowMs = Date.parse('2021-01-01T12:00:00Z');
    await mirror.runSync('refresh', signal);
    expect(fetchYear.mock.calls.slice(3).map(([year, , options]) => [year, options])).toEqual([
      [2020, { refresh: true }],
      [2020, { refresh: true, unconditional: true }],
      [2021, { refresh: true }],
    ]);
    const refreshed = await mirror.search(query, signal);
    expect(refreshed.rows).toEqual([lgpd]);
    expect(refreshed.generation).toBeGreaterThan(initial.generation);
    expect(refreshed.identity).toBe(initial.identity);
    expect(refreshed.coverage).toMatchObject({
      indexed_year_to: 2021,
      last_complete_sweep: '2020-12-30T12:00:00.000Z',
      last_refresh: '2021-01-01T12:00:00.000Z',
      observed_stf_years: [],
    });
    await expect(
      mirror.search({ ...query, query: 'constitucional' }, signal),
    ).resolves.toMatchObject({ rows: [], total: 0 });
  } finally {
    await mirror.close();
  }
});

it('stops a year in flight on cancellation and resumes it', async () => {
  const controller = new AbortController();
  const started = Promise.withResolvers<void>();
  const fetchYear = vi
    .fn<typeof listYear>()
    .mockResolvedValueOnce([lgpd])
    .mockImplementationOnce(async (_year, requestSignal) => {
      const pending = Promise.withResolvers<NormSummary[]>();
      requestSignal.addEventListener('abort', () => pending.reject(requestSignal.reason), {
        once: true,
      });
      started.resolve();
      return pending.promise;
    })
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([adi]);
  const mirror = createLegislationMirror({ path, floor: 2018, now, fetchYear });
  try {
    const cancelled = new DOMException('Test cancelled', 'AbortError');
    const pending = expect(mirror.runSync('init', controller.signal)).rejects.toBe(cancelled);
    await started.promise;
    controller.abort(cancelled);
    await pending;
    expect(fetchYear.mock.calls.map(([year]) => year)).toEqual([2018, 2019]);
    await mirror.runSync('init', signal);
    expect(fetchYear.mock.calls.map(([year]) => year)).toEqual([2018, 2019, 2019, 2020]);
  } finally {
    await mirror.close();
  }
});

it('fences an expired writer after another process claims the same database', async () => {
  const store = createSqliteStore(path, now);
  try {
    const leases = store.syncLease;
    if (!leases) throw new Error('SQLite store must implement sync leases');
    const lease = await leases.claim('writer-one', 60_000);
    if (!lease) throw new Error('Fixture writer failed to claim its lease');
    const childPath = new URL('../../../src/services/mirror/sqlite-store.ts', import.meta.url).href;
    const script = `
      import { createSqliteStore } from ${JSON.stringify(childPath)};
      const store = createSqliteStore(process.argv[1], () => Number(process.argv[2]));
      const lease = await store.syncLease.claim('writer-two', 60_000);
      process.stdout.write(JSON.stringify(lease ?? null));
      await store.close();
    `;
    const execute = promisify(execFile);
    const claim = async () => {
      const { stdout } = await execute('bun', ['--eval', script, path, String(nowMs)], { signal });
      return JSON.parse(stdout);
    };
    expect(await claim()).toBeNull();
    nowMs += 60_000;
    expect(await claim()).toMatchObject({ owner: 'writer-two', generation: lease.generation + 1 });
    expect(await leases.renew(lease)).toBe(false);
    const cursor = JSON.stringify({
      version: 1,
      intent: 'full',
      from: 2018,
      to: 2018,
      next: 2019,
      observed_at: '2020-12-30T12:00:00.000Z',
    });
    const staleRows = [
      {
        id: '27457334',
        year: 2018,
        signed_date: '2018-08-14',
        stf: 0,
        ementa: 'protecao de dados',
        nicknames: 'lgpd',
        aliases: '["lgpd"]',
        summary: JSON.stringify(lgpd),
      },
    ];
    expect(
      await leases.commit(lease, { status: 'in_progress', mode: 'init', cursor }, staleRows),
    ).toBe(false);
    expect(await store.count()).toBe(0);
    expect(await store.readState()).toEqual({ status: 'pending' });
  } finally {
    await store.close();
  }
});
