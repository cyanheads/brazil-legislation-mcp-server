/** @file src/services/senado/decode.ts — Validation for Senado's XML-derived JSON. */
import { z } from 'zod';
import { invalidResponse } from './request.js';

export const nonblank = z.string().refine((value) => value.trim().length > 0);
export const digits = z.string().regex(/^\d+$/u);

/** Normalize a validated decimal identifier, including printed thousands separators. */
export function normalizeNumber(number: string): string {
  return number.replaceAll('.', '').replace(/^0+(?=\d)/u, '');
}

export function absent(value: unknown): unknown {
  return value === null || value === '' ? undefined : value;
}

export function optional<T extends z.ZodType>(schema: T) {
  return z.preprocess(absent, schema.optional());
}

export function elements<T extends z.ZodType>(schema: T) {
  return z.preprocess(
    (value) => (absent(value) === undefined ? [] : Array.isArray(value) ? value : [value]),
    z.array(schema),
  );
}

export function collection<T extends z.ZodType>(key: string, schema: T) {
  return z
    .preprocess(
      (value) => (absent(value) === undefined ? {} : value),
      z.strictObject({ [key]: elements(schema) }),
    )
    .transform((value) => value[key] ?? []);
}

export function decode<T>(schema: z.ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success) throw invalidResponse('senado');
  return result.data;
}

export function parseJson(body: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
  } catch {
    throw invalidResponse('senado');
  }
}

export const dateSigned = z
  .string()
  .transform((value) => value.replace(/^(\d{2})\/(\d{2})\/(\d{4})$/u, '$3-$2-$1'))
  .pipe(z.iso.date());
