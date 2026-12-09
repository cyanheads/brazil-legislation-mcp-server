/**
 * @fileoverview Thread-CPU timing mechanics shared by the linear-time regression tests.
 * @module tests/helpers/cpu-timing
 */
import { expect } from 'vitest';

/**
 * Thread CPU per call over batches of about 20 ms. A descheduled thread accrues none, and a
 * garbage-collection pause only adds time, so the least of `batches` batches is returned.
 */
export function cpuPerCallMicros(run: () => unknown, batches = 1): number {
  const probe = process.threadCpuUsage();
  run();
  const once = process.threadCpuUsage(probe);
  const calls = Math.max(1, Math.ceil(20_000 / Math.max(1, once.user + once.system)));
  let least = Number.POSITIVE_INFINITY;
  for (let batch = 0; batch < batches; batch++) {
    const start = process.threadCpuUsage();
    for (let call = 0; call < calls; call++) run();
    const { user, system } = process.threadCpuUsage(start);
    expect(user + system, 'CPU µs of one timing batch').toBeLessThan(2_000_000);
    least = Math.min(least, (user + system) / calls);
  }
  return least;
}

/**
 * Doubles from `base` to 64× `base`, re-timing the baseline beside each size because the two can
 * land on cores of different speeds, and keeps the least growth of three pairs. A bound of 4×
 * linear allows 256 at the full span and stops a quadratic by 8× `base`, before the larger sizes
 * run. Each size is also held to `microsPerCharacter` of CPU per character.
 */
export function expectLinearGrowth(
  time: (characters: number) => number,
  base: number,
  microsPerCharacter = 1,
) {
  for (let size = base * 2; size <= base * 64; size *= 2) {
    let growth = Number.POSITIVE_INFINITY;
    let perCall = Number.POSITIVE_INFINITY;
    for (let round = 0; round < 3; round++) {
      const small = time(base);
      const large = time(size);
      growth = Math.min(growth, large / small);
      perCall = Math.min(perCall, large);
    }
    expect(growth, `growth from ${base} to ${size} characters`).toBeLessThan((4 * size) / base);
    expect(perCall, `CPU µs per call at ${size} characters`).toBeLessThan(
      size * microsPerCharacter,
    );
  }
}

/** `unit` repeated and cut to exactly `characters` characters. */
export const fill = (unit: string, characters: number) =>
  unit.repeat(Math.ceil(characters / unit.length)).slice(0, characters);
