/** @file src/services/senado/request.ts — Deadline-bound GET transport for official sources. */
import { setTimeout as delay } from 'node:timers/promises';
import { rateLimited, serviceUnavailable, timeout } from '@cyanheads/mcp-ts-core/errors';

const sources = {
  senado: { origins: ['https://legis.senado.leg.br'], intervalMs: 250, deadlineMs: 20_000 },
  normas_leg: { origins: ['https://normas.leg.br'], intervalMs: 0, deadlineMs: 20_000 },
  planalto: {
    origins: ['https://www.planalto.gov.br', 'https://planalto.gov.br'],
    intervalMs: 0,
    deadlineMs: 12_000,
  },
  lexml: {
    origins: ['https://www.lexml.gov.br', 'https://lexml.gov.br'],
    intervalMs: 5_000,
    deadlineMs: 6_500,
  },
};

type Source = keyof typeof sources;
type Body = {
  body: Uint8Array;
  headers: Headers;
  status: number;
  url: string;
  observed_at: string;
};
type RequestOptions = {
  accept?: string;
  refresh?: boolean;
  validators?: Headers;
  lexmlParent?: boolean;
};

const userAgent =
  'Mozilla/5.0 (compatible; brazil-legislation-mcp-server; +https://github.com/cyanheads/brazil-legislation-mcp-server)';
const transientStatuses = new Set([408, 429, 500, 502, 503, 504]);
const redirectStatuses = new Set([301, 302, 303, 307, 308]);
const nextStartMs = { senado: 0, normas_leg: 0, planalto: 0, lexml: 0 };
const retryStepMs = 500;
const planaltoWaiters = new Set<() => void>();
let planaltoActive = 0;
let pendingLexmlLookups = 0;
let lexmlPrimaryUntilMs = 0;
let nextParentMs = 0;

async function acquirePlanalto(signal: AbortSignal): Promise<void> {
  while (planaltoActive >= 2) {
    signal.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const release = () => {
        signal.removeEventListener('abort', abort);
        resolve();
      };
      const abort = () => {
        planaltoWaiters.delete(release);
        reject(signal.reason);
      };
      planaltoWaiters.add(release);
      signal.addEventListener('abort', abort, { once: true });
    });
  }
  signal.throwIfAborted();
  planaltoActive++;
}

async function pace(source: Source, signal: AbortSignal, lexmlParent = false) {
  const primary = source === 'lexml' && !lexmlParent;
  if (primary) pendingLexmlLookups++;
  try {
    while (true) {
      signal.throwIfAborted();
      const now = performance.now();
      let waitMs = Math.max(nextStartMs[source], lexmlParent ? nextParentMs : 0) - now;
      // Recheck at dispatch since a direct lookup can arrive while the parent waits.
      if (waitMs <= 0 && lexmlParent && pendingLexmlLookups > 0) waitMs = sources.lexml.intervalMs;
      if (waitMs <= 0) {
        nextStartMs[source] = now + sources[source].intervalMs;
        if (primary) {
          /**
           * During a burst, give direct lookups one backoff step to claim the next slot.
           * A parent starting just ahead of a lookup can cost it its only retry.
           */
          if (now < lexmlPrimaryUntilMs) nextParentMs = nextStartMs.lexml + retryStepMs;
          lexmlPrimaryUntilMs = now + sources.lexml.deadlineMs;
        }
        return;
      }
      await delay(waitMs, undefined, { signal });
    }
  } finally {
    if (primary) pendingLexmlLookups--;
  }
}

export function invalidResponse(source: Source, reason = 'upstream_response_invalid') {
  return serviceUnavailable(`${source} returned an unexpected response. Retry later.`, {
    source,
    reason,
    retryable: false,
  });
}

function allowed(source: Source, url: URL): boolean {
  return sources[source].origins.includes(url.origin) && !url.username && !url.password;
}

class TransientRead extends Error {
  readonly status?: number;
  readonly retryAfterMs?: number;

  constructor(status?: number, retryAfterMs?: number) {
    super('Transient upstream fetch or read failure.');
    if (status !== undefined) this.status = status;
    if (retryAfterMs !== undefined) this.retryAfterMs = retryAfterMs;
  }
}

function retryAfterMs(header: string | null): number | undefined {
  if (!header) return undefined;
  const ms = /^\d+$/u.test(header) ? Number(header) * 1_000 : Date.parse(header) - Date.now();
  return Number.isFinite(ms) ? Math.max(0, ms) : undefined;
}

async function fetchBody(
  source: Source,
  start: URL,
  overall: AbortSignal,
  options: RequestOptions,
): Promise<Body> {
  let url = start;
  for (let hops = 0; hops <= 4; hops++) {
    if (!allowed(source, url)) throw invalidResponse(source, 'upstream_redirect_rejected');
    await pace(source, overall, options.lexmlParent);
    const attempt = AbortSignal.timeout(8_000);
    const signal = AbortSignal.any([overall, attempt]);
    const headers = new Headers({ 'User-Agent': userAgent, Accept: options.accept ?? '*/*' });
    if (options.refresh) headers.set('Cache-Control', 'no-cache');
    if (hops === 0 && options.validators) {
      for (const name of ['If-None-Match', 'If-Modified-Since']) {
        const value = options.validators.get(name);
        if (value) headers.set(name, value);
      }
    }
    let response: Response;
    try {
      response = await fetch(url, { headers, signal, redirect: 'manual' });
    } catch {
      overall.throwIfAborted();
      throw new TransientRead(attempt.aborted ? 408 : undefined);
    }
    if (redirectStatuses.has(response.status)) {
      const location = response.headers.get('Location');
      await response.body?.cancel();
      const target = location && URL.canParse(location, url) ? new URL(location, url) : undefined;
      if (!target || !allowed(source, target))
        throw invalidResponse(source, 'upstream_redirect_rejected');
      url = target;
      continue;
    }
    if (transientStatuses.has(response.status)) {
      await response.body?.cancel();
      throw new TransientRead(response.status, retryAfterMs(response.headers.get('Retry-After')));
    }
    if (
      !response.ok &&
      response.status !== 404 &&
      !(response.status === 304 && headers.has('If-None-Match')) &&
      !(response.status === 304 && headers.has('If-Modified-Since'))
    ) {
      await response.body?.cancel();
      throw serviceUnavailable(`${source} rejected the request. Retry later.`, {
        source,
        reason: 'upstream_http_error',
        status: response.status,
        retryable: false,
      });
    }
    let body: Uint8Array;
    try {
      body = new Uint8Array(await response.arrayBuffer());
    } catch {
      overall.throwIfAborted();
      throw new TransientRead(attempt.aborted ? 408 : undefined);
    }
    return {
      body,
      headers: response.headers,
      status: response.status,
      url: url.href,
      observed_at: new Date().toISOString(),
    };
  }
  throw invalidResponse(source, 'upstream_redirect_rejected');
}

function classified(
  source: Source,
  status: number | undefined,
  attempts: number,
  elapsed_ms: number,
) {
  const data = {
    source,
    attempts,
    elapsed_ms,
    ...(status !== undefined && { status }),
    retryable: true,
  };
  if (status === 429)
    return rateLimited(`${source} is rate-limiting requests. Retry later.`, {
      ...data,
      reason: 'upstream_rate_limited',
    });
  if (status === 408 || status === 504)
    return timeout(`${source} did not complete the request in time. Retry later.`, {
      ...data,
      reason: 'upstream_timeout',
    });
  return serviceUnavailable(`${source} is unavailable. Retry later.`, {
    ...data,
    reason: 'upstream_unavailable',
  });
}

/** Fetch a complete response from the selected source, with pacing, manual redirects and a total deadline. */
export async function request(
  source: Source,
  url: URL,
  caller: AbortSignal,
  options: RequestOptions = {},
): Promise<Body> {
  const startedMs = performance.now();
  const deadlineMs = sources[source].deadlineMs;
  const budget = AbortSignal.timeout(deadlineMs);
  const overall = AbortSignal.any([caller, budget]);
  let attempts = 0;
  try {
    while (true) {
      if (source === 'planalto') await acquirePlanalto(overall);
      let failure: TransientRead;
      try {
        attempts++;
        return await fetchBody(source, url, overall, options);
      } catch (error) {
        if (!(error instanceof TransientRead)) throw error;
        failure = error;
      } finally {
        if (source === 'planalto') {
          planaltoActive--;
          const waiter = planaltoWaiters.values().next().value;
          if (waiter) {
            planaltoWaiters.delete(waiter);
            waiter();
          }
        }
      }
      caller.throwIfAborted();
      const waitMs = Math.max(failure.retryAfterMs ?? 0, attempts * retryStepMs);
      const elapsedMs = Math.round(performance.now() - startedMs);
      if (attempts >= 3 || waitMs >= deadlineMs - elapsedMs)
        throw classified(source, failure.status, attempts, elapsedMs);
      if (failure.retryAfterMs !== undefined)
        nextStartMs[source] = Math.max(nextStartMs[source], performance.now() + waitMs);
      await delay(waitMs, undefined, { signal: overall });
    }
  } catch (error) {
    caller.throwIfAborted();
    if (budget.aborted)
      throw classified(source, 408, attempts, Math.round(performance.now() - startedMs));
    throw error;
  }
}
