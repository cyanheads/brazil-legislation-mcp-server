/** @file tests/services/lexml/pacing.test.ts — Competing resolver requests on a virtual clock. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ficha } from '@/services/lexml/ficha.js';
import { article, articlePage, book, bookPage, journal, journalPage } from './bibliography.js';

/** Drive the promise timer with the same virtual clock as the request deadlines. */
vi.mock('node:timers/promises', () => ({
  setTimeout: (ms: number, _: undefined, { signal }: { signal: AbortSignal }) =>
    new Promise<void>((resolve, reject) => {
      const id = setTimeout(resolve, ms);
      signal.addEventListener(
        'abort',
        () => {
          clearTimeout(id);
          reject(signal.reason);
        },
        { once: true },
      );
    }),
}));

const pages = new Map([
  [article, articlePage],
  [journal, journalPage],
  [book, bookPage],
]);
let throttle = false;
const starts: [string, number][] = [];
let epoch = 0;

beforeEach(() => {
  starts.length = 0;
  throttle = false;
  epoch += 100_000;
  vi.useFakeTimers({ now: 0, toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.spyOn(performance, 'now').mockImplementation(() => epoch + Date.now());
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    const timeout = new AbortController();
    setTimeout(() => timeout.abort(new DOMException('Timed out', 'TimeoutError')), ms);
    return timeout.signal;
  });
  vi.stubGlobal('fetch', async (url: URL) => {
    const urn = url.pathname.slice('/urn/'.length);
    starts.push([urn, Date.now()]);
    if (throttle && urn === book) {
      throttle = false;
      return new Response(null, { status: 429 });
    }
    return new Response(pages.get(urn));
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each(['waiting', 'cancelled'] as const)(
  'schedules a parent check with a %s direct request',
  async (state) => {
    const child = ficha(article, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(100);
    const caller = new AbortController();
    const direct = ficha(book, caller.signal);
    if (state === 'cancelled') {
      caller.abort();
      await expect(direct).rejects.toBe(caller.signal.reason);
    }
    await vi.advanceTimersByTimeAsync(6_500);
    if (state === 'cancelled') {
      expect(starts).toEqual([
        [article, 0],
        [journal, 5_000],
      ]);
      await expect(child).resolves.toMatchObject({ status: 'available', urn: article });
    } else {
      expect(starts).toEqual([
        [article, 0],
        [book, 5_000],
      ]);
      await expect(direct).resolves.toMatchObject({ status: 'available', urn: book });
      await expect(child).resolves.toMatchObject({
        status: 'unavailable',
        reason: 'upstream_timeout',
        urn: article,
      });
    }
  },
);

it('keeps a retry slot for a direct lookup arriving just after two busy intervals', async () => {
  const signal = new AbortController().signal;
  await ficha(book, signal);
  await vi.advanceTimersByTimeAsync(5_100);
  const child = ficha(article, signal);
  await vi.advanceTimersByTimeAsync(5_100);
  throttle = true;
  const direct = ficha(book, signal);
  await vi.advanceTimersByTimeAsync(6_500);
  expect(starts).toEqual([
    [book, 0],
    [article, 5_100],
    [book, 10_200],
    [book, 15_200],
  ]);
  await expect(direct).resolves.toMatchObject({ status: 'available', urn: book });
  await expect(child).resolves.toMatchObject({ status: 'unavailable', reason: 'upstream_timeout' });
});

it.each([
  [5_100, 10_600],
  [6_499, 11_999],
  [6_500, 11_500],
  [6_501, 11_501],
])('verifies a child arriving at %d ms when no direct lookup follows', async (arrival, parent) => {
  const signal = new AbortController().signal;
  await ficha(book, signal);
  await vi.advanceTimersByTimeAsync(arrival);
  const child = ficha(article, signal);
  await vi.advanceTimersByTimeAsync(6_500);
  expect(starts).toEqual([
    [book, 0],
    [article, arrival],
    [journal, parent],
  ]);
  await expect(child).resolves.toMatchObject({ status: 'available' });
});

it('preserves spacing after a parent has already started when a direct request arrives later', async () => {
  const child = ficha(article, new AbortController().signal);
  await vi.advanceTimersByTimeAsync(5_100);
  const direct = ficha(book, new AbortController().signal);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(starts).toEqual([
    [article, 0],
    [journal, 5_000],
    [book, 10_000],
  ]);
  await expect(child).resolves.toMatchObject({ status: 'available' });
  await expect(direct).resolves.toMatchObject({ status: 'available' });
});
