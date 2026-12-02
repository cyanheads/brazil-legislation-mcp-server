/** @fileoverview Reads provisional-measure identity from a printed Senado title. */
import { foldSearchText } from '../mirror/fold-search-text.js';
import { dateSigned, normalizeNumber } from './decode.js';
import type { NormSummary } from './types.js';

function printedMpTitle(title: string) {
  const folded = foldSearchText(title);
  const match =
    /^medida provisoria n(?:[.º°o]+|umero)? *(\d{1,3}(?:\.\d{3})+|\d+)(?![\d.])(?:[-‑–](\d+)\b)?/u.exec(
      folded,
    );
  if (!match?.[1]) return;
  return {
    number: normalizeNumber(match[1]),
    reissue: match[2] === undefined ? undefined : normalizeNumber(match[2]),
    tail: folded.slice(match[0].length),
  };
}

/** Senado's numeric field identifies the base measure even when the title names a reissue. */
export function mpReissue(record: Pick<NormSummary, 'name' | 'number'>): string | undefined {
  const title = printedMpTitle(record.name);
  return title?.number === record.number ? title?.reissue : undefined;
}

/** Match complete, dated MP titles and treat the initial edition as reissue zero. */
export function datedMpTitleKey(name: string): string | undefined {
  const title = printedMpTitle(name);
  if (!title) return;
  const date = dateSigned.safeParse(/^ de (\d{2}\/\d{2}\/\d{4})$/u.exec(title.tail)?.[1]);
  return date.success ? JSON.stringify([title.number, title.reissue ?? '0', date.data]) : undefined;
}
