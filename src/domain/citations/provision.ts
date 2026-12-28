/** src/domain/citations/provision.ts — Shared legal provision grammar and canonical matching keys. */

/**
 * `penalty` and `infraction` are the `Pena`/`Penalidade` and `Infração` lines Senado records under
 * their owner provision; each closes its address and keeps a key distinct from the owner's.
 */
export type ProvisionKind =
  | 'article'
  | 'paragraph'
  | 'inciso'
  | 'alinea'
  | 'item'
  | 'caput'
  | 'penalty'
  | 'infraction'
  | 'annex';

export interface ProvisionComponent {
  kind: ProvisionKind;
  value: string;
}

export interface ProvisionAddress {
  address: string;
  caputOnly?: true;
  components: ProvisionComponent[];
  key: string;
  scope?: string;
}

const romanDigits = [
  [1000, 'M'],
  [900, 'CM'],
  [500, 'D'],
  [400, 'CD'],
  [100, 'C'],
  [90, 'XC'],
  [50, 'L'],
  [40, 'XL'],
  [10, 'X'],
  [9, 'IX'],
  [5, 'V'],
  [4, 'IV'],
  [1, 'I'],
] as const;

function roman(number: number): string {
  let result = '';
  for (const [value, symbol] of romanDigits) {
    result += symbol.repeat(Math.floor(number / value));
    number %= value;
  }
  return result;
}

/** Split a component value into its number and its whole inserted-suffix chain (`359-M-A`). */
function splitSuffix(value: string): [number: string, suffix: string] {
  const hyphen = value.indexOf('-');
  return hyphen < 0 ? [value, ''] : [value.slice(0, hyphen), value.slice(hyphen)];
}

function numberOrRoman(value: string): string | undefined {
  const [digits, suffix] = splitSuffix(value.toUpperCase());
  if (/^\d+$/.test(digits)) return `${digits.replace(/^0+(?=\d)/, '')}${suffix}`;
  let total = 0;
  let remaining = digits;
  for (const [number, symbol] of romanDigits) {
    while (remaining.startsWith(symbol)) {
      total += number;
      remaining = remaining.slice(symbol.length);
    }
  }
  if (!remaining && total > 0 && total <= 3999 && roman(total) === digits) {
    return `${total}${suffix}`;
  }
  return undefined;
}

function annexValue(value: string): string {
  return /^[UÚ]NICO$/.test(value) ? '' : (numberOrRoman(value) ?? value);
}

/** Compare annex placements without rewriting their printed address. */
export function scopeKey(scope: string | undefined): string | undefined {
  if (!scope?.startsWith('ANEXO ')) return scope;
  const value = annexValue(scope.slice(6));
  return value ? `ANEXO ${value}` : 'ANEXO';
}

/** Annex spelling is retained on the component for display. */
export function componentValue({ kind, value }: ProvisionComponent): string {
  return kind === 'annex' ? annexValue(value) : value;
}

function formatComponent({ kind, value }: ProvisionComponent): string {
  const [number, suffix] = splitSuffix(value);
  const numeric = Number(number);
  const ordinal = numeric <= 9 ? 'º' : '';
  switch (kind) {
    case 'article':
      return `Art. ${number}${ordinal}${suffix}`;
    case 'paragraph':
      return value === 'unique' ? 'Parágrafo único' : `§ ${number}${ordinal}${suffix}`;
    case 'inciso':
      return `${numeric >= 1 && numeric <= 3999 ? roman(numeric) : `Inciso ${number}`}${suffix}`;
    case 'alinea':
      return `alínea ${value}`;
    case 'item':
      return `item ${value}`;
    case 'caput':
      return 'caput';
    case 'penalty':
      return 'pena';
    case 'infraction':
      return 'infração';
    case 'annex':
      return `Anexo${value ? ` ${value}` : ''}`;
  }
}

/** Build a canonical address for components extracted from visible text or upstream labels. */
export function formatProvision(
  components: ProvisionComponent[],
  scope?: string,
): ProvisionAddress {
  const address = components.map(formatComponent).join(', ');
  return {
    address: scope ? `${scope}, ${address}` : address,
    key: [
      scopeKey(scope) ?? '',
      ...components.map((part) => `${part.kind}:${componentValue(part)}`),
    ].join('/'),
    ...(scope ? { scope } : {}),
    components,
  };
}

/** An article number can use Brazilian thousands separators. Never match a partial group. */
export const articleNumberPattern = String.raw`(?:\d{1,3}(?:\.\d{3})+|\d+)(?!\d|\.\d)`;

/** Words the grammar reads as components. One is never an inserted suffix (`Art. 5º - caput`). */
const componentWord = String.raw`(?:apenas|caput|pena|penalidade|infra[cç][aã]o|par[aá]grafo|al[ií]nea|inc(?:iso)?|item)\b`;
/** The hyphen before an inserted letter suffix (`55-A`, `55 – A`), which spacing can surround. */
const suffixHyphen = String.raw`\s*[-‑–]\s*(?!${componentWord})`;
/** Separators between components. A hyphen separates only when a component word follows it. */
const separator = new RegExp(String.raw`^(?:[\s,;:]|[-‑–](?=\s*${componentWord}))+`, 'i');
/** The first link of an article suffix chain that is a component word, which ends the chain. */
const componentLink = new RegExp(String.raw`[-‑–]\s*${componentWord}`, 'i');

/**
 * An inserted article can chain letter suffixes (`Art. 359-M-A`), each hyphen tolerating spacing.
 * The chain is cut at a component word after matching: a lookahead inside the repeated group
 * would move Bun's regex engine to its slower mode at a much shorter chain.
 */
const article = new RegExp(
  String.raw`^(?:art(?:igo|icle)?\.?\s*)?(${articleNumberPattern})(?:\s*[º°o])?((?:\s*[-‑–]\s*[a-z]+\b)*)`,
  'i',
);
/** Heading titles can follow a spaced dash. Only an attached suffix belongs to the number. */
export const annexHeading =
  /^(?:anexo|annex(?:e)?|schedule)\b(?:\s+((?:[0-9]+|[IVXLCDM]+)(?:-[A-Z]{1,2})?|[A-Z]|[UÚ]NICO)\b)?/i;
// Senado omits the delimiter before an explicit article. A bare number can be an annex item.
const annexQualifier = new RegExp(
  String.raw`${annexHeading.source}(?:\s*[,;:]\s*|\s+(?=art))`,
  'i',
);
const tails: [ProvisionKind, RegExp][] = [
  ['paragraph', /^par[aá]grafo\s+[uú]nico\b/i],
  [
    'paragraph',
    new RegExp(
      String.raw`^(?:§\s*|par[aá]grafo\s+)(\d+)\s*[º°o]?(?:${suffixHyphen}([a-z]+)\b)?`,
      'i',
    ),
  ],
  ['caput', /^(?:apenas\s+o\s+)?caput\b/i],
  ['penalty', /^(?:pena(?:\s*\/\s*penalidade)?|penalidade)\b/i],
  ['infraction', /^infra[cç][aã]o\b/i],
  ['alinea', /^(?:al[ií]nea\s+([a-z])\b|([a-z])\))/i],
  ['alinea', /^al[ií]nea\s+("[a-z]"|'[a-z]'|“[a-z]”|‘[a-z]’)/i],
  [
    'inciso',
    new RegExp(
      String.raw`^(?:inc(?:iso|\.)\s+([0-9]+|[IVXLCDM]+)|([IVXLCDM]+))\b(?:${suffixHyphen}([a-z]+)\b)?`,
      'i',
    ),
  ],
  ['item', /^(?:item\s+)?(\d+)(?:[.)])?/i],
];
/** Components in hierarchy order. A penalty or infraction line closes the address under its owner. */
const order: ProvisionKind[] = [
  'article',
  'annex',
  'paragraph',
  'caput',
  'inciso',
  'alinea',
  'item',
  'infraction',
  'penalty',
];
/** A bare lowercase letter is an alínea unless it can still be an inciso Roman numeral. */
const bareAlinea = /^([a-z])(?=\s*(?:[,;:]|$))/;
/** A hyphen and a component word can also follow the letter (`a - caput`); read from index 1. */
const hyphenComponent = new RegExp(String.raw`\s*[-‑–]\s*${componentWord}`, 'iy');

function bareLetter(value: string): RegExpExecArray | null {
  const letter = bareAlinea.exec(value);
  if (letter || !/^[a-z]/.test(value)) return letter;
  hyphenComponent.lastIndex = 1;
  return hyphenComponent.test(value) ? /^([a-z])/.exec(value) : null;
}

/** Reorder a unit-first address, leaving the norm after its article or annex untouched. */
export function articleFirst(input: string): string | undefined {
  if (!/^(?:§|par[aá]grafo\b|inc(?:iso\b|\.)|al[ií]nea\b|item\b|caput\b)/i.test(input))
    return input;
  const units: string[] = [];
  let remaining = input;
  // Each connector must follow one complete unit. Never drop text between levels.
  for (;;) {
    const part = tails
      .values()
      .map(([, pattern]) => pattern.exec(remaining))
      .find(Boolean);
    if (!part) return;
    const connector = /^\s*(?:d[ao]s?|de)\s+/i.exec(remaining.slice(part[0].length));
    if (!connector) return;
    units.push(part[0].trimEnd());
    remaining = remaining.slice(part[0].length + connector[0].length);
    const root = /^(?:art(?:igo|icle)?\.?\s*\d)/i.test(remaining)
      ? article.exec(remaining)
      : annexHeading.exec(remaining);
    if (root) return `${root[0]}, ${units.reverse().join(', ')}${remaining.slice(root[0].length)}`;
  }
}

/** Parse a complete address, keeping free-form labels available to callers via the original input. */
export function parseProvision(input: string): ProvisionAddress | undefined {
  const ordered = articleFirst(input.trim().replace(/\.$/, ''));
  if (!ordered) return;
  let value = ordered;
  const explicit = /^(ADCT|CF|Texto principal)\s*[,;:]\s*/i.exec(value);
  const qualified = explicit ?? annexQualifier.exec(value);
  let scope: string | undefined;
  if (qualified) {
    scope =
      explicit?.[1]?.toUpperCase() ??
      formatComponent({ kind: 'annex', value: qualified[1] ?? '' }).toUpperCase();
    value = value.slice(qualified[0].length);
  } else {
    const adctSuffix = /\s(?:do|of(?: the)?)\s+ADCT$/i.exec(value);
    if (adctSuffix) {
      scope = 'ADCT';
      value = value.slice(0, adctSuffix.index);
    }
  }

  const articleMatch = article.exec(value);
  const start = articleMatch ?? annexHeading.exec(value);
  if (!start) return;
  const chain = articleMatch?.[2] ?? '';
  const chainStart = start[0].length - chain.length;
  // A component word can run past the ASCII chain, as `-Infra` of `-Infração` does.
  const link = chain ? componentLink.exec(value.slice(chainStart)) : null;
  const chainEnd = link && link.index < chain.length ? link.index : chain.length;
  const suffix = chain
    .slice(0, chainEnd)
    .trimEnd()
    .replace(/\s*[-‑–]\s*/g, '-');
  const components: ProvisionComponent[] = articleMatch
    ? [
        {
          kind: 'article',
          value: `${start[1]?.replaceAll('.', '').replace(/^0+(?=\d)/, '')}${suffix.toUpperCase()}`,
        },
      ]
    : [{ kind: 'annex', value: start[1]?.toUpperCase() ?? '' }];
  value = value.slice(chainStart + chainEnd).replace(separator, '');
  let caputOnly = false;
  while (value) {
    const prior = components.at(-1)?.kind;
    const letter = bareLetter(value);
    const match =
      letter && (prior === 'inciso' || !/^[ivxlcdm]$/.test(letter[1] ?? ''))
        ? { kind: 'alinea' as const, parsed: letter }
        : tails
            .values()
            .map(([kind, pattern]) => ({ kind, parsed: pattern.exec(value) }))
            .find(({ parsed }) => parsed !== null);
    if (!match?.parsed) return;
    const { kind, parsed } = match;
    const rest = value.slice(parsed[0].length).replace(separator, '');
    // Below the article, a caput closes the address of its paragraph, inciso or alínea.
    const subdivision = prior === 'paragraph' || prior === 'inciso' || prior === 'alinea';
    if (prior && order.indexOf(prior) >= order.indexOf(kind) && !(kind === 'caput' && subdivision))
      return;
    if (rest && (kind === 'penalty' || kind === 'infraction')) return;
    if (kind === 'caput') {
      caputOnly = /^apenas\b/i.test(parsed[0]);
      if (rest && (caputOnly || subdivision)) return;
    }
    const token =
      kind === 'paragraph'
        ? parsed[1]
          ? `${parsed[1]}${parsed[2] ? `-${parsed[2]}` : ''}`
          : 'unique'
        : kind === 'inciso'
          ? `${parsed[1] ?? parsed[2]}${parsed[3] ? `-${parsed[3]}` : ''}`
          : (parsed[1] ?? parsed[2] ?? '');
    const normalized =
      kind === 'inciso' || (kind === 'paragraph' && token !== 'unique')
        ? numberOrRoman(token)
        : kind === 'alinea' && token.length === 3
          ? token.charAt(1).toLowerCase()
          : token.toLowerCase();
    if (normalized === undefined) return;
    if (kind !== 'caput' || !rest) components.push({ kind, value: normalized });
    value = rest;
  }
  return { ...formatProvision(components, scope), ...(caputOnly && { caputOnly: true }) };
}
