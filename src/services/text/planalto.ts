/** src/services/text/planalto.ts — Verify Planalto candidates against official epigraphs. */

import { Buffer } from 'node:buffer';
import { MIMEType } from 'node:util';
import { McpError } from '@cyanheads/mcp-ts-core/errors';
import { loadBuffer } from 'cheerio';
import { normalizeNumber } from '../senado/decode.js';
import { mpReissue } from '../senado/mp-reissue.js';
import { request } from '../senado/request.js';
import type { NormRecord } from '../senado/types.js';
import { parseText } from './parse-text.js';

const root = 'https://www.planalto.gov.br/ccivil_03/';
const exception = new Map([
  ['LEI:8078:1990-09-11', 'leis/l8078compilado.htm'],
  ['DEL:2848:1940-12-07', 'decreto-lei/del2848compilado.htm'],
  ['CON::1988-10-05', 'constituicao/constituicao.htm'],
]);
const modern = new Map([
  ['LEI', ['lei', 'l']],
  ['MPV', ['mpv', 'mpv']],
  ['DEC', ['decreto', 'd']],
]);
const familyName = new Map([
  ['LEI', 'lei'],
  ['MPV', 'medida provisoria'],
  ['DEC', 'decreto'],
  ['DEL', 'decreto[- ]lei'],
  ['LCP', 'lei complementar'],
  ['EMC', 'emenda constitucional'],
]);
const months = [
  'janeiro',
  'fevereiro',
  'marco',
  'abril',
  'maio',
  'junho',
  'julho',
  'agosto',
  'setembro',
  'outubro',
  'novembro',
  'dezembro',
];

function family(record: NormRecord) {
  return record.type?.split('-')[0];
}

function candidates(record: NormRecord, superseded: boolean): string[] {
  const type = family(record);
  if (!type) return [];
  const n = record.number ?? '';
  const known = exception.get(`${type}:${n}:${record.date_signed}`);
  if (known) {
    if (superseded && known.endsWith('compilado.htm'))
      return [known.replace(/compilado\.htm$/, '.htm'), known];
    return [known];
  }
  if (!/^\d+$/.test(n)) return [];
  const year = Number(record.date_signed.slice(0, 4));
  const spec = modern.get(type);
  const start = year - ((year - 2003) % 4);
  if (spec && year >= 2003) {
    return [`_ato${start}-${start + 3}/${year}/${spec[0]}/${spec[1]}${n}.htm`];
  }
  const padded = n.padStart(4, '0');
  if (type === 'DEC') {
    const stem = year <= 2000 ? `decreto/d${padded}` : `decreto/${year}/d${n}`;
    return superseded
      ? [`${stem}.htm`, `${stem}compilado.htm`]
      : [`${stem}compilado.htm`, `${stem}.htm`];
  }
  if (type === 'MPV') {
    const reissue = mpReissue(record);
    const file = reissue ? `${n}-${reissue}.htm` : `${n}.htm`;
    return [`mpv/${file}`, `mpv/antigas_${year}/${file}`];
  }
  if (type === 'LEI') {
    const compiled = `leis/${year}/l${n}compilada.htm`;
    const legacy = [`leis/l${padded}.htm`, `leis/l${n}.htm`] as const;
    const annotated =
      year === 2001
        ? `leis/leis_2001/l${n}.htm`
        : year === 2002
          ? `leis/2002/l${n}.htm`
          : legacy[0];
    const first = superseded ? [annotated, compiled] : [compiled, annotated];
    return [...new Set([...first, ...legacy])];
  }
  if (type === 'LCP') return [`leis/lcp/lcp${n}.htm`];
  if (type === 'DEL') return [`decreto-lei/del${n}.htm`];
  if (type === 'EMC') return [`constituicao/emendas/emc/emc${n}.htm`];
  return [];
}

function fold(input: string): string {
  return input.normalize('NFD').replace(/\p{M}/gu, '').replace(/\s+/g, ' ').toLowerCase().trim();
}

function validatesIdentity(record: NormRecord, epigraphs: string[]): boolean {
  const [year, month, day] = record.date_signed.split('-');
  const type = family(record);
  const names = type ? familyName.get(type) : undefined;
  if (!names || !record.number) {
    return (
      type === 'CON' &&
      record.date_signed === '1988-10-05' &&
      epigraphs.some((value) =>
        /^constituicao da republica federativa do brasil de 1988\b/.test(fold(value)),
      )
    );
  }
  const monthName = months[Number(month) - 1];
  if (!monthName) return false;
  const reissue = type === 'MPV' ? mpReissue(record) : undefined;
  const pattern = new RegExp(
    `^${names}\\s+(?:n[º°o.]*\\s*)?([\\d.]+)(?:[-‑–](\\d+))?\\s*,?\\s+de\\s+(1o|\\d{1,2}[º°]?)\\s+de\\s+${monthName}\\s+de\\s+${year}\\b`,
  );
  return epigraphs.some((value) => {
    const match = pattern.exec(fold(value));
    return (
      match !== null &&
      match[1] !== undefined &&
      normalizeNumber(match[1]) === record.number &&
      (match[2] === undefined ? undefined : normalizeNumber(match[2])) === reissue &&
      Number.parseInt(match[3] ?? '', 10) === Number(day)
    );
  });
}

function lastModified(
  header: string | null,
  signedDate: string,
  observed: string,
): string | undefined {
  if (!header || !/^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(header))
    return;
  const timestamp = new Date(header);
  if (!Number.isFinite(timestamp.getTime()) || timestamp.toUTCString() !== header) return;
  const date = timestamp.toISOString().slice(0, 10);
  if (date >= signedDate && date <= observed.slice(0, 10)) return date;
  return undefined;
}

function transportCharset(contentType: string | null): string | undefined {
  if (!contentType) return;
  try {
    return new MIMEType(contentType).params.get('charset') ?? undefined;
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    return undefined;
  }
}

/** Return the first verified candidate, preserving failed attempts as notices. */
export async function readPlanalto(
  record: NormRecord,
  superseded: boolean,
  notes: string[],
  caller: AbortSignal,
) {
  const paths = candidates(record, superseded);
  if (!paths.length) {
    notes.push('Planalto has no supported candidate mapping for this norm.');
    return;
  }
  const budget = AbortSignal.timeout(16_000);
  const signal = AbortSignal.any([caller, budget]);
  for (const path of paths) {
    try {
      const source = await request('planalto', new URL(path, root), signal, {
        accept: 'text/html',
      });
      if (source.status === 404) {
        notes.push(`Planalto did not find /${path}.`);
        continue;
      }
      const charset = transportCharset(source.headers.get('content-type'));
      const bytes = Buffer.from(source.body.buffer, source.body.byteOffset, source.body.byteLength);
      const $ = loadBuffer(bytes, {
        encoding: { maxBytes: 16_384, ...(charset && { transportLayerEncodingLabel: charset }) },
      });
      const epigraphs = $('body p, body h1, body h2, body h3, body h4')
        .slice(0, 20)
        .toArray()
        .map((node) => $(node).text());
      if (!validatesIdentity(record, epigraphs)) {
        notes.push(`Planalto candidate /${path} did not attest the requested norm identity.`);
        continue;
      }
      const parsed = parseText($, source.url, superseded);
      if (
        !parsed.blocks.some(
          (block) => block.markdown && block.provision?.components[0]?.kind === 'article',
        )
      ) {
        notes.push(`Planalto candidate /${path} has no recognizable legal article structure.`);
        continue;
      }
      return {
        parsed,
        url: source.url,
        observed_at: source.observed_at,
        date: lastModified(
          source.headers.get('last-modified'),
          record.date_signed,
          source.observed_at,
        ),
      };
    } catch (error) {
      caller.throwIfAborted();
      if (budget.aborted) {
        notes.push('Planalto lookup exceeded its deadline.');
        return;
      }
      if (!(error instanceof McpError)) throw error;
      notes.push(
        `Planalto candidate /${path} was unavailable (${error.data?.reason ?? error.code}).`,
      );
    }
  }
  return;
}
