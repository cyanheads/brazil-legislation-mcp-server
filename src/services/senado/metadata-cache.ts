/** @file src/services/senado/metadata-cache.ts — Cache only successfully decoded Senado metadata. */
import { parseJson } from './decode.js';
import { invalidResponse, request } from './request.js';

const maximumAgeMs = 3 * 60 * 60 * 1_000;
const maxEntries = 128;

type Observation<T> = { value: T; observed_at: string };
type MetadataEntry<T> = Observation<T> & { freshUntilMs: number; headers: Headers };
export type MetadataOptions = {
  refresh?: boolean;
  unconditional?: boolean;
  beforeRequest?: () => void;
};

function cacheControl(headers: Headers, name: string): string | undefined {
  for (const token of (headers.get('Cache-Control') ?? '').split(',')) {
    const [key, value] = token.trim().toLowerCase().split('=');
    if (key === name) return value?.replaceAll('"', '') ?? '';
  }
  return undefined;
}

/** Validate before entering the cache. Respect local refresh, origin freshness, and revalidation. */
export function metadataCache<T extends unknown[]>() {
  const entries = new Map<string, MetadataEntry<T>>();
  return async (
    url: URL,
    signal: AbortSignal,
    decode: (json: unknown, observedAt: string) => T,
    options?: MetadataOptions,
  ): Promise<Observation<T>> => {
    signal.throwIfAborted();
    const key = url.href;
    const cached = entries.get(key);
    if (
      !options?.refresh &&
      !options?.unconditional &&
      cached &&
      cached.freshUntilMs > Date.now()
    ) {
      entries.delete(key);
      entries.set(key, cached);
      return { value: structuredClone(cached.value), observed_at: cached.observed_at };
    }

    const validators = new Headers();
    const etag = cached?.headers.get('ETag');
    const lastModified = cached?.headers.get('Last-Modified');
    if (etag && !options?.unconditional) validators.set('If-None-Match', etag);
    if (lastModified && !options?.unconditional) validators.set('If-Modified-Since', lastModified);
    options?.beforeRequest?.();
    const response = await request('senado', url, signal, {
      accept: 'application/json',
      refresh: options?.refresh === true || options?.unconditional === true,
      validators,
    });
    let value: T;
    let headers = response.headers;
    if (response.status === 304 && cached) {
      headers = new Headers(cached.headers);
      for (const [name, value] of response.headers) headers.set(name, value);
      if (!response.headers.has('Age')) headers.delete('Age');
      value = cached.value;
    } else {
      if (response.status !== 200 && response.status !== 404) throw invalidResponse('senado');
      value = decode(parseJson(response.body), response.observed_at);
      if (response.status === 404 && value.length > 0) throw invalidResponse('senado');
    }

    entries.delete(key);
    if (response.status !== 404 && cacheControl(headers, 'no-store') === undefined) {
      const maxAge = cacheControl(headers, 'max-age');
      const age = headers.get('Age');
      const maxAgeMs = maxAge && /^\d+$/u.test(maxAge) ? Number(maxAge) * 1_000 : maximumAgeMs;
      const ageMs = age && /^\d+$/u.test(age) ? Number(age) * 1_000 : 0;
      const ttlMs =
        cacheControl(headers, 'no-cache') === undefined
          ? Math.max(0, Math.min(maximumAgeMs, maxAgeMs) - ageMs)
          : 0;
      if (entries.size >= maxEntries) {
        const oldest = entries.keys().next().value;
        if (oldest) entries.delete(oldest);
      }
      entries.set(key, {
        value,
        observed_at: response.observed_at,
        freshUntilMs: Date.now() + ttlMs,
        headers,
      });
    }
    return { value: structuredClone(value), observed_at: response.observed_at };
  };
}
