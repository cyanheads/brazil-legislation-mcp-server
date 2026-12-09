/** @file src/services/senado/senado-service.ts — Public Senado data and publication lookups. */
import { invalidParams } from '@cyanheads/mcp-ts-core/errors';
import { z } from 'zod';
import { digits, normalizeNumber } from './decode.js';
import { type MetadataOptions, metadataCache } from './metadata-cache.js';
import { publicationUrl } from './norm-metadata.js';
import { decodeDetail, decodeList } from './norm-record.js';
import { expandTypeFamily, typedRouteSigla } from './reference.js';
import { invalidResponse, request } from './request.js';
import type { DirectSelector, NormRecord, NormSummary, PublicationBody } from './types.js';

export { reference } from './reference.js';

const api = new URL('https://legis.senado.leg.br/dadosabertos/legislacao/');
const readList = metadataCache<NormSummary[]>();
const readDetail = metadataCache<NormRecord[]>();

/**
 * Brazilian LexML URN work name, checked after lowercasing. `urn:lex:br:` names a federal authority
 * and `urn:lex:br;` a state or municipality; `,` joins repeated components such as joint authorities.
 * Expression (`@`), manifestation (`$`), partition (`~`), repetition (`+`) and reserved (`*`, `!`)
 * separators are refused.
 */
export const lexUrnPattern = /^urn:lex:br[:;][\p{L}\p{N}.;_:,-]+$/u;
const federalUrnSchema = z.string().startsWith('urn:lex:br:').regex(lexUrnPattern);
const typeSchema = z.string().regex(/^[A-Za-z][A-Za-z\d-]*$/u);
const numberSchema = z.string().regex(/^(?:\d+|\d{1,3}(?:\.\d{3})+)$/u);
const yearSchema = z.number().int().min(1000).max(9999);

function validate<T>(schema: z.ZodType<T>, input: unknown, label: string): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success)
    throw invalidParams(`Provide a valid Senado ${label}.`, { reason: 'invalid_selector' });
  return parsed.data;
}

function listUrl(filters: { tipo?: string; numero?: string; ano?: string; data?: string }): URL {
  const url = new URL('lista.json', api);
  for (const [key, value] of Object.entries(filters)) url.searchParams.set(key, value);
  return url;
}

function verify<T>(rows: T[], matches: (row: T) => boolean): T[] {
  if (!rows.every(matches)) throw invalidResponse('senado');
  return rows;
}

function numberedTypeRoute(type: string, route = type) {
  const family = new Set(expandTypeFamily(type));
  const sigla = route === 'ADCon' ? 'ADC' : route;
  // Senado uses ADC on the wire for both Ato Declaratório and the ADCon judgment family.
  const routed = sigla === 'ADC' ? new Set([...expandTypeFamily('ADC'), 'ADCon']) : family;
  const matchesType = (row: NormSummary) => row.type !== undefined && family.has(row.type);
  return {
    sigla,
    matchesRoute: (row: NormSummary) => row.type !== undefined && routed.has(row.type),
    select: <T extends NormSummary>(rows: T[]) =>
      sigla === 'ADC' ? rows.filter(matchesType) : rows,
  };
}

/** Browse a signature year. A refresh bypasses local freshness and requests origin revalidation. */
export async function listYear(
  year: number,
  signal: AbortSignal,
  options?: MetadataOptions,
): Promise<NormSummary[]> {
  return (await observeYear(year, signal, options)).rows;
}

/** Browse a year and retain the time of its last upstream observation, including cached hits. */
export async function observeYear(
  year: number,
  signal: AbortSignal,
  options?: MetadataOptions,
): Promise<{ rows: NormSummary[]; observed_at: string }> {
  const signedYear = String(validate(yearSchema, year, 'signature year'));
  const result = await readList(
    listUrl({ ano: signedYear }),
    signal,
    (json) => verify(decodeList(json), (row) => row.date_signed.slice(0, 4) === signedYear),
    options,
  );
  return { rows: result.value, observed_at: result.observed_at };
}

/** List all matching concrete norms for a documented type and normalized number. */
export async function listByNumber(
  type: string,
  number: string,
  signal: AbortSignal,
  options?: MetadataOptions,
): Promise<NormSummary[]> {
  const tipo = validate(typeSchema, type, 'norm type');
  const numero = normalizeNumber(validate(numberSchema, number, 'norm number'));
  const route = numberedTypeRoute(tipo);
  const result = await readList(
    listUrl({ tipo: route.sigla, numero }),
    signal,
    (json) => verify(decodeList(json), (row) => route.matchesRoute(row) && row.number === numero),
    options,
  );
  return route.select(result.value);
}

async function readExact(
  url: URL,
  signal: AbortSignal,
  matches: (record: NormRecord) => boolean,
  options?: MetadataOptions,
): Promise<NormRecord[]> {
  const result = await readDetail(
    url,
    signal,
    (json, observedAt) => verify(decodeDetail(json, observedAt), matches),
    options,
  );
  return verify(result.value, matches);
}

/** Read exact detail by ID, URN, numbered citation, or full signature date and sequence. */
export async function detail(
  selector: DirectSelector,
  signal: AbortSignal,
  options?: MetadataOptions,
): Promise<NormRecord[]> {
  if (selector.kind === 'id') {
    const id = validate(digits, selector.id, 'record ID');
    return readExact(new URL(`${id}.json`, api), signal, (row) => row.id === id, options);
  }
  if (selector.kind === 'urn') {
    const urn = validate(federalUrnSchema, selector.urn, 'LexML URN');
    const url = new URL('urn.json', api);
    url.searchParams.set('urn', urn);
    return readExact(url, signal, (row) => row.urn === urn, options);
  }
  const type = validate(typeSchema, selector.type, 'norm type');
  const route = typedRouteSigla(type);
  if (selector.kind === 'number') {
    const number = normalizeNumber(validate(numberSchema, selector.number, 'norm number'));
    const year = String(validate(yearSchema, selector.year, 'signature year'));
    const numbered = numberedTypeRoute(type, route);
    const expected = (row: NormRecord) =>
      numbered.matchesRoute(row) && row.number === number && row.date_signed.slice(0, 4) === year;
    const records = await readExact(
      new URL(`${numbered.sigla}/${number}/${year}.json`, api),
      signal,
      expected,
      options,
    );
    return numbered.select(records);
  }
  const family = new Set(expandTypeFamily(type));
  const matchesType = (row: NormSummary) => row.type !== undefined && family.has(row.type);
  const date = validate(z.iso.date(), selector.date, 'signature date');
  const compactDate = date.replaceAll('-', '');
  if (selector.sequence !== undefined) {
    const sequence = normalizeNumber(validate(digits, selector.sequence, 'signature sequence'));
    const expected = (row: NormRecord) =>
      matchesType(row) && row.date_signed === date && row.sequence === sequence;
    const records = await readExact(
      new URL(`${route}/${compactDate}/${sequence}.json`, api),
      signal,
      expected,
      options,
    );
    return records.filter((record) => record.number === undefined);
  }

  const { value: rows } = await readList(
    listUrl({ tipo: type, data: compactDate }),
    signal,
    (json) => verify(decodeList(json), (row) => matchesType(row) && row.date_signed === date),
    options,
  );
  const records: NormRecord[] = [];
  for (const row of rows) {
    if (row.number !== undefined) continue;
    const candidates = await readExact(
      new URL(`${row.id}.json`, api),
      signal,
      (record) => record.id === row.id && matchesType(record) && record.date_signed === date,
      options,
    );
    records.push(...candidates.filter((record) => record.number === undefined));
  }
  return records;
}

/** Read a publication's HTML from the portal. The caller verifies the source's document structure. */
export async function publication(
  normId: string,
  binaryId: string,
  signal: AbortSignal,
): Promise<PublicationBody | undefined> {
  const id = validate(digits, normId, 'record ID');
  const binary = validate(digits, binaryId, 'publication binary ID');
  const response = await request('senado', new URL(publicationUrl(id, binary)), signal, {
    accept: 'text/html',
  });
  if (response.status === 404) {
    const html = new TextDecoder().decode(response.body);
    if (/<title>\s*(?:404|Página não encontrada)\s*<\/title>/iu.test(html)) return undefined;
    throw invalidResponse('senado');
  }
  if (response.status !== 200) throw invalidResponse('senado');
  return {
    html: new TextDecoder().decode(response.body),
    url: response.url,
    observed_at: response.observed_at,
  };
}
