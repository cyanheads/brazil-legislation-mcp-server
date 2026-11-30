/**
 * @fileoverview The durable resume position and schedule of a year-partition sweep.
 * @module services/mirror/year-cursor
 */

import { z } from 'zod';

const year = z.int().min(1).max(9999);

const cursorSchema = z
  .object({
    version: z.literal(1),
    intent: z.enum(['full', 'recent']),
    from: year,
    to: year,
    next: z.int(),
    observed_at: z.iso.datetime().optional(),
  })
  .refine(
    ({ from, to, next, observed_at }) =>
      from <= to && (observed_at === undefined ? next === from : next > from && next <= to + 1),
  );

export type YearCursor = z.infer<typeof cursorSchema>;

/** Decode the versioned cursor at the SQLite boundary. */
export function decodeYearCursor(cursor: string): YearCursor {
  return cursorSchema.parse(JSON.parse(cursor));
}
