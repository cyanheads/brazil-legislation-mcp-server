/** src/services/text/parse-text.ts — Convert official print HTML into ordered legal text blocks. */

import { type Cheerio, type CheerioAPI, load } from 'cheerio';
import {
  annexHeading,
  articleNumberPattern,
  formatProvision,
  type ProvisionAddress,
  type ProvisionComponent,
  parseProvision,
} from '../../domain/citations/provision.js';

export interface TextBlock {
  /** A grouped publisher note ends here even when the next paragraph has no recognizable label. */
  groupedNote?: true;
  heading?: { label: string; level: number };
  markdown: string;
  noteOnly?: true;
  provision?: ProvisionAddress;
  /** Inclusive upper bound of one printed revocation note shared by several articles. */
  rangeEnd?: ProvisionAddress;
  signOff?: true;
  superseded?: true;
}

export interface ParsedText {
  blocks: TextBlock[];
  notices: string[];
}

function bodyNodes($: CheerioAPI) {
  return $('body').contents().toArray();
}

type Element = ReturnType<typeof bodyNodes>[number];
const strike = 's, strike, del, [style*="line-through" i]';
const block = 'p, h1, h2, h3, h4, h5, h6, table, blockquote, li';
const ignored =
  'script, style, template, noscript, iframe, img, svg, object, embed, [hidden], [style*="display:none" i], [style*="display: none" i]';
const adct =
  /^(?:ato (?:das|de) disposi[cç][oõ]es constitucionais transit[oó]rias|act (?:of|on) (?:the )?transitional constitutional provisions|acte des dispositions constitutionnelles transitoires|ADCT)\b/i;
const headings: [number, RegExp][] = [
  [0, annexHeading],
  [
    1,
    /^(?:parte|part(?:ie)?|livro|book|livre)\s+(?:[IVXLCDM]+|\d+|geral|especial|general|special)\b/i,
  ],
  [2, /^(?:t[ií]tulo|title|titre)\s+(?:[IVXLCDM]+|\d+|unique)\b/i],
  [3, /^(?:cap[ií]tulo|chapter|chapitre)\s+(?:[IVXLCDM]+|\d+|[uú]nico|unique)\b/i],
  [4, /^(?:se[cç][aã]o|section)\s+(?:[IVXLCDM]+|\d+|[uú]nica|unique)\b/i],
  [5, /^(?:subse[cç][aã]o|subsection|sous-section)\s+(?:[IVXLCDM]+|\d+|[uú]nica|unique)\b/i],
];
/**
 * Planalto can print one article number across inline elements (`Art. 5   7.`). Its digit runs join
 * only when the last one ends at a label terminator, so wording that opens with a number keeps it.
 */
const splitArticleNumber = String.raw`\d+(?:\s+\d+)+(?=[º°o]|\.(?!\d)|[-‑–][A-Z])`;
/**
 * A printed article label: the printed text up to its terminator, spacing included. Inserted
 * articles chain hyphen-adjacent suffixes (`Art. 359-M-A.`); a spaced dash opens the wording.
 */
const articleLabel = new RegExp(
  String.raw`^(art(?:igo|icle)?\.?\s*(?:${splitArticleNumber}|${articleNumberPattern})(?:\s*[º°o])?(?:[-‑–][A-Z]+\b)*)(?=\s|[.:-]|$)`,
  'i',
);
const quoteBlock = /^(?:p|div|li|h[1-6])$/;
const signOff =
  /^[\p{L}][\p{L}.'’ -]*, \d{1,2}[º°o]? de \p{L}+ de \d{4}[;,] \d+[º°o]? da independência e \d+[º°o]? da república\b/iu;
/**
 * Note-only residue grammar: a lead, then only punctuation, publisher parentheticals (one nesting
 * level), and the bare `Vigência`, `Vigência encerrada` and `Produção de efeito(s)` links. Stray
 * parentheses come from strike tags split around a note. Loops are unrolled and every token starts
 * on a character the separators exclude, so a failing line backtracks in linear time.
 */
const noteBody = String.raw`[^()]*(?:\([^()]*\)[^()]*)*`;
const parenthetical = String.raw`\(${noteBody}\)`;
const revocation = String.raw`(?:\(\s*revogad[oa]s?\b${noteBody}\)|revogad[oa]s?\b)`;
const separators = String.raw`[\s.;:,)]*`;
const residue = String.raw`${separators}(?:(?:${parenthetical}|vig[eê]ncia(?:\s+encerrada)?|produ[cç][aã]o\s+de\s+efeitos?)${separators})*$`;
/** Active wording led by a revocation marker; a leading `Revogado o benefício, …` stays substantive. */
const revocationOnly = new RegExp(String.raw`^[\s.;:,()]*${revocation}${residue}`, 'iu');
const rangeLabel = new RegExp(
  String.raw`^arts?\. (${articleNumberPattern})\.? a (${articleNumberPattern})(?=[ .])`,
  'i',
);

function revocationLine(active: string, printed: string) {
  const labelText = active.replace(/^§\s*/u, '§ ');
  return revocationOnly.test(labelText.slice(printed.length).replace(/^[\s.:–—-]+/u, ''));
}

function printedRange(line: string) {
  const match = rangeLabel.exec(line);
  if (!match?.[1] || !match[2]) return;
  const wording = line.slice(match[0].length).replace(/^[ .]+/, '');
  // CTN leaves the parenthesis open after the decree year. Never extend that exception to prose.
  if (
    !revocationOnly.test(wording) &&
    !/^\(revogados pelo decreto-lei nº \d+, de \d{4}$/iu.test(wording)
  )
    return;
  const first = Number(match[1].replaceAll('.', ''));
  const last = Number(match[2].replaceAll('.', ''));
  if (!Number.isSafeInteger(last) || first < 1 || first >= last) return;
  return { first, last };
}
/** Surviving text of struck wording: publisher notes such as `(Rejeitada)` or `(Vigência encerrada)`. */
const notesOnly = new RegExp(
  String.raw`^[\s.;:,()]*(?:${revocation}|${parenthetical})${residue}`,
  'iu',
);

function isCentered(element: Cheerio<Element>): boolean {
  return (
    /text-align\s*:\s*center/i.test(element.attr('style') ?? '') ||
    element.attr('align')?.toLowerCase() === 'center'
  );
}

/** Only centered titles use spaced capitals for ANEXO. Preserve the printed heading in the text. */
function headingText(value: string, centered: boolean) {
  return centered ? value.replace(/^A N E X O\b/i, 'ANEXO') : value;
}

function compact(value: string): string {
  return value
    .replace(/\u00ad/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function safeHref(href: string | undefined, source: string): string | undefined {
  if (!href) return;
  try {
    const url = new URL(href, source);
    if (['https:', 'http:', 'mailto:'].includes(url.protocol) && !url.username && !url.password) {
      return url.href;
    }
  } catch {
    return;
  }
  return undefined;
}

/** Render one source node, resolving links against the verified edition URL. */
export function render(
  $: CheerioAPI,
  node: Element,
  source: string,
  historical: boolean,
  inTable = false,
  inQuote = false,
): string {
  if (node.type === 'text') {
    const value = node.data.replace(/[\t\n\r\u00a0 ]+/g, ' ');
    if (inTable) return escapeText(value);
    return value
      .replace(/&(?=(?:#[xX]?[\da-fA-F]+|[A-Za-z][A-Za-z\d]*);)/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/[\\`*_[\]~]/g, '\\$&');
  }
  if (node.type !== 'tag') return '';
  const element = $(node);
  if (element.is(ignored)) return '';
  const struck = element.is(strike);
  if (struck && !historical) return '';
  const html = inTable || node.name === 'table';
  const quote = !html && node.name === 'blockquote';
  const inner = node.children
    .map((child) => render($, child, source, historical, html, inQuote || quote))
    .join('');
  if (node.name === 'br') return html ? '<br>' : '  \n';
  if (struck) return `<del>${inner}</del>`;
  if (node.name === 'a') {
    const href = safeHref(element.attr('href'), source);
    if (!href) return inner;
    return html
      ? `<a href="${escapeText(href).replace(/"/g, '&quot;')}">${inner}</a>`
      : `[${inner}](<${href.replace(/</g, '%3C').replace(/>/g, '%3E').replace(/&/g, '&amp;')}>)`;
  }
  if (/^(?:b|strong|i|em|u|sup|sub)$/.test(node.name))
    return `<${node.name}>${inner}</${node.name}>`;
  if (
    html &&
    /^(?:table|thead|tbody|tfoot|tr|td|th|caption|p|ul|ol|li|blockquote)$/.test(node.name)
  ) {
    const spans = ['colspan', 'rowspan']
      .flatMap((key) => {
        const value = element.attr(key);
        return value && /^\d+$/.test(value) ? [` ${key}="${value}"`] : [];
      })
      .join('');
    return `<${node.name}${spans}>${inner}</${node.name}>`;
  }
  if (quote) {
    const text = inner.trim().replace(/\n(?:[ \t]*\n)+/g, '\n\n');
    return text ? `\n\n${text.replace(/^(.+)$/gm, '> $1').replace(/^$/gm, '>')}\n\n` : '';
  }
  if (inQuote && !html && quoteBlock.test(node.name)) return `\n\n${inner.trim()}\n\n`;
  return inner;
}

/** The article a printed label addresses, with a number split across inline elements joined. */
function printedArticle(printed: string): ProvisionComponent | undefined {
  return parseProvision(printed.replace(/(?<=\d)\s+(?=\d)/g, ''))?.components[0];
}

function label(value: string): string | undefined {
  if (/^Article\s+(?:premier|1er)\b/i.test(value)) return 'Art. 1º';
  const article = articleLabel.exec(value);
  if (article) return article[1];
  if (/^(?:par[aá]grafo [uú]nico|sole paragraph|paragraphe unique)\b/i.test(value))
    return 'Parágrafo único';
  const paragraph =
    /^(?:§\s*|(?:paragraph(?:e)?|par[aá]grafo)\s+)(\d+(?:[º°o])?(?:[-‑–][A-Z]+\b)?)(?=\s|[.:-]|$)/i.exec(
      value,
    );
  if (paragraph) return `§ ${paragraph[1]}`;
  const inciso = /^([IVXLCDM]+(?:-[A-Z]+)?)\s*[–—-]\s+/i.exec(value);
  if (inciso) return inciso[1];
  const alinea = /^([a-z])\)\s/i.exec(value);
  if (alinea) return `alínea ${alinea[1]}`;
  const item = /^(\d+)[.)]\s/.exec(value);
  if (item) return `item ${item[1]}`;
  return undefined;
}

/** Only split complete publisher notes. Keep breaks inside links, quoted amendments and prose. */
function publisherLines($: CheerioAPI, children: Element[]) {
  const lines: { nodes: Element[]; value: string }[] = [];
  let start = 0;
  for (let i = 0; i <= children.length; i++) {
    const child = children[i];
    if (child && !(child.type === 'tag' && child.name === 'br')) continue;
    if (!start && !child) return;
    const nodes = children.slice(start, i);
    const value = compact($(nodes).text());
    const printed = label(value);
    if (!printed || !revocationLine(value, printed)) return;
    lines.push({ nodes, value });
    start = i + 1;
  }
  return lines;
}

/** Isolate the nested Office document before parsing, since HTML parsers merge nested body tags. */
export function parseSenadoText(html: string, url: string): ParsedText | undefined {
  const start = /<html\b[^>]*\bxmlns:o\s*=/i.exec(html);
  if (!start) return;
  const office = html.slice(start.index);
  const end = /<\/html\s*>/i.exec(office);
  if (!end) return;
  const document = office.slice(0, end.index + end[0].length);
  if (!/<body\b/i.test(document)) return;
  const before = load(html.slice(0, start.index));
  const notice = before('.alert')
    .toArray()
    .map((node) => compact(before(node).text()))
    .find((value) => /texto não substitui.*diário oficial/i.test(value));
  const parsed = parseText(load(document), url, false);
  if (notice) parsed.notices.unshift(notice);
  return parsed.blocks.length ? parsed : undefined;
}

/** Remove ignored nodes from the parsed document, retaining struck text when historical is set. */
export function parseText($: CheerioAPI, url: string, historical: boolean): ParsedText {
  $('body').find(ignored).remove();
  /**
   * Planalto sometimes uses blockquotes as indentation around real, locally anchored articles. Its
   * anchors drop the suffix hyphen: Art. 55-A is `art55a`.
   */
  const indentation = new Set<Element>();
  // A paragraph can hold many anchors: read each paragraph's label once.
  const labels = new Map<Element | undefined, string | undefined>();
  $('body :is(blockquote, li) a[name]').each((_, node) => {
    const anchor = $(node);
    const name = anchor.attr('name')?.toLowerCase();
    const paragraph = anchor.closest('p');
    const element = paragraph.get(0);
    if (!labels.has(element))
      labels.set(element, articleLabel.exec(compact(paragraph.text()))?.[1]);
    const printed = labels.get(element);
    const number = printed && printedArticle(printed)?.value;
    if (number && name === `art${number.replaceAll('-', '').toLowerCase()}`) {
      for (const wrapper of paragraph.parentsUntil('table', 'blockquote, li').toArray())
        indentation.add(wrapper);
    }
  });
  // A label model or another paragraph can precede a nested structural heading.
  $('body blockquote p').each((_, node) => {
    const paragraph = $(node);
    if (!isCentered(paragraph)) return;
    const title = headingText(
      compact(paragraph.clone().find('br').replaceWith(' ').end().text()),
      true,
    );
    if (adct.test(title) || headings.some(([, pattern]) => pattern.test(title))) {
      for (const wrapper of paragraph.parentsUntil('table', 'blockquote').toArray())
        indentation.add(wrapper);
    }
  });
  const blocks: TextBlock[] = [];
  const notices: string[] = [];
  let scope: string | undefined;
  let path: { component: ProvisionComponent; superseded: boolean }[] = [];
  const order = ['article', 'paragraph', 'inciso', 'alinea', 'item'];

  function add(
    markdown: string,
    raw: string,
    active: string,
    {
      headingTag,
      role = '',
      centered,
      grouped,
    }: { headingTag?: boolean; role?: string; centered?: boolean; grouped?: boolean } = {},
  ) {
    const range = printedRange(active);
    const activeLabel = label(active);
    const struckLabel = activeLabel ? undefined : label(raw);
    if (!markdown.trim() && !struckLabel) return;
    const previous = blocks.at(-1);
    if (/(?:este texto n[aã]o substitui|n[aã]o substitui o publicado)/i.test(active))
      notices.push(active);
    const adctHeading = adct.test(active);
    const title = headingText(active, centered === true);
    const group = headings.find(([, pattern]) => pattern.test(title));
    const isHeading =
      adctHeading ||
      group ||
      headingTag ||
      /(?:Epigrafe|NomedeAgrupador|RotulodeAgrupador)/i.test(role);
    const item: TextBlock = {
      markdown: markdown.trim().replace(/^(\d+)([.)])(?=\s)/, '$1\\$2'),
    };
    const printed = activeLabel ?? struckLabel;
    let component: ProvisionComponent | undefined;
    if (range) {
      component = { kind: 'article', value: String(range.first) };
      item.rangeEnd = formatProvision([{ kind: 'article', value: String(range.last) }], scope);
      item.noteOnly = true;
    } else if (printed) {
      component = /^art/i.test(printed)
        ? printedArticle(printed)
        : parseProvision(`Art. 1, ${printed}`)?.components[1];
    }
    if (adctHeading || group?.[0] === 0) {
      scope = adctHeading
        ? 'ADCT'
        : parseProvision(annexHeading.exec(title)?.[0] ?? '')?.address.toUpperCase();
    }
    if (isHeading && !component) {
      if (adctHeading || group) path = [];
      if (/NomedeAgrupador/i.test(role) && previous?.heading) {
        previous.heading.label = `${previous.heading.label} — ${active}`;
        previous.markdown = `${previous.markdown}\n\n${markdown.trim()}`;
        return;
      }
      if (active) item.heading = { label: active, level: adctHeading ? 0 : (group?.[0] ?? 6) };
      const annexAddress = group?.[0] === 0 ? parseProvision(scope ?? 'Anexo') : undefined;
      if (annexAddress) item.provision = annexAddress;
    }
    if (!isHeading && !component && centered && previous?.heading && previous.heading.level < 6) {
      previous.heading.label = `${previous.heading.label} — ${active}`;
      previous.markdown = `${previous.markdown}\n\n${markdown.trim()}`;
      return;
    }
    if (component && (component.kind === 'article' || path.length)) {
      const level = order.indexOf(component.kind);
      const parents = path.filter((part) => order.indexOf(part.component.kind) < level);
      const superseded = struckLabel !== undefined || parents.some((part) => part.superseded);
      path = [...parents, { component, superseded }];
      if (superseded) item.superseded = true;
      if (struckLabel) {
        if (notesOnly.test(active)) {
          item.noteOnly = true;
          // Historical markup already prints the struck label; the current view needs it before the note.
          if (!historical)
            item.markdown = `${struckLabel}. ${item.markdown.replace(/^[\s.;:,]+/u, '')}`;
        }
      } else if (activeLabel && revocationLine(active, activeLabel)) item.noteOnly = true;
      if (range || grouped) item.groupedNote = true;
      item.provision = formatProvision(
        path.map((part) => part.component),
        scope,
      );
      // A following child cannot be assigned to an individual member of a shared range.
      if (range) path = [];
    }
    if (signOff.test(active)) item.signOff = true;
    if (!item.markdown && !item.provision) return;
    blocks.push(item);
  }

  function visit(node: Element) {
    if (node.type === 'text') {
      const value = compact(node.data);
      if (value) add(render($, node, url, historical), value, value);
      return;
    }
    if (node.type !== 'tag') return;
    const element = $(node);
    // A nested quotation at the start of an indent does not quote its following siblings.
    if (node.name === 'blockquote') {
      const first = node.children.find(
        (child) => child.type === 'tag' || (child.type === 'text' && compact(child.data)),
      );
      if (
        first &&
        !(first.type === 'tag' && first.name === 'blockquote') &&
        /^["“„«‘]/u.test(compact($(first).text()))
      ) {
        add(render($, node, url, historical), '', '');
        return;
      }
    }
    if (indentation.has(node) || (!element.is(block) && element.find(block).length)) {
      node.children.forEach(visit);
      return;
    }
    if (node.name === 'blockquote') {
      const children = element.children();
      const first = children.first();
      const opening = compact(first.clone().find('br').replaceWith(' ').end().text());
      const previous = element.prev();
      const heading =
        isCentered(first) &&
        (adct.test(opening) || headings.some(([, pattern]) => pattern.test(opening)));
      const articleGroup =
        isCentered(previous) &&
        !label(compact(previous.text())) &&
        articleLabel.test(opening) &&
        children
          .slice(1)
          .toArray()
          .some((child) => /^§\s*\d/u.test(compact($(child).text())));
      if (heading || articleGroup) {
        node.children.forEach(visit);
        return;
      }
      add(render($, node, url, historical), '', '');
      return;
    }
    const lines = node.name === 'p' && publisherLines($, node.children);
    // Search from the paragraph. Starting at every <br> makes Cheerio compare all sibling pairs.
    if (lines && !element.is(strike) && !element.find(`:scope :is(${strike})`).length) {
      for (const { nodes, value } of lines) {
        add(nodes.map((child) => render($, child, url, historical)).join(''), value, value, {
          grouped: true,
        });
      }
      return;
    }
    const current = element.clone();
    current.find('br').replaceWith(' ');
    const raw = compact(current.text());
    current.find(strike).remove();
    const active = element.is(strike) ? '' : compact(current.text());
    add(render($, node, url, historical), raw, active, {
      headingTag: /^h[1-6]$/.test(node.name),
      role: element.attr('class') ?? '',
      centered: isCentered(element),
    });
  }

  bodyNodes($).forEach(visit);
  return { blocks, notices };
}
