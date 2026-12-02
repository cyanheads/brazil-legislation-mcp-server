/** src/domain/citations/provision.ts — Shared legal provision grammar and canonical matching keys. */

export type ProvisionKind =
  | 'article'
  | 'paragraph'
  | 'inciso'
  | 'alinea'
  | 'item'
  | 'caput'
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

function numberOrRoman(value: string): string | undefined {
  const [digits = '', suffix] = value.toUpperCase().split('-');
  if (/^\d+$/.test(digits))
    return `${digits.replace(/^0+(?=\d)/, '')}${suffix ? `-${suffix}` : ''}`;
  let total = 0;
  let remaining = digits;
  for (const [number, symbol] of romanDigits) {
    while (remaining.startsWith(symbol)) {
      total += number;
      remaining = remaining.slice(symbol.length);
    }
  }
  if (!remaining && total > 0 && total <= 3999 && roman(total) === digits) {
    return `${total}${suffix ? `-${suffix}` : ''}`;
  }
  return undefined;
}

function formatComponent({ kind, value }: ProvisionComponent): string {
  const [number = '', suffix] = value.split('-');
  const label = suffix ? `-${suffix}` : '';
  const numeric = Number(number);
  const ordinal = numeric <= 9 ? 'º' : '';
  switch (kind) {
    case 'article':
      return `Art. ${number}${ordinal}${label}`;
    case 'paragraph':
      return value === 'unique' ? 'Parágrafo único' : `§ ${number}${ordinal}${label}`;
    case 'inciso':
      return `${numeric >= 1 && numeric <= 3999 ? roman(numeric) : `Inciso ${number}`}${label}`;
    case 'alinea':
      return `alínea ${value}`;
    case 'item':
      return `item ${value}`;
    case 'caput':
      return 'caput';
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
    key: [scope ?? '', ...components.map((part) => `${part.kind}:${part.value}`)].join('/'),
    ...(scope ? { scope } : {}),
    components,
  };
}

/** An article number can use Brazilian thousands separators. Never match a partial group. */
export const articleNumberPattern = String.raw`(?:\d{1,3}(?:\.\d{3})+|\d+)(?!\d|\.\d)`;

const article = new RegExp(
  String.raw`^(?:art(?:igo|icle)?\.?\s*)?(${articleNumberPattern})(?:\s*[º°o])?(?:\s*[-‑–]\s*([a-z]+)\b)?`,
  'i',
);
const annex = /^(?:anexo|annex(?:e)?|schedule)\b(?:\s+([0-9]+|[IVXLCDM]+|[A-Z])\b)?/i;
const tails: [ProvisionKind, RegExp][] = [
  ['paragraph', /^par[aá]grafo\s+[uú]nico\b/i],
  ['paragraph', /^(?:§\s*|par[aá]grafo\s+)(\d+)\s*[º°o]?(?:\s*-\s*([a-z]+)\b)?/i],
  ['caput', /^(?:apenas\s+o\s+)?caput\b/i],
  ['alinea', /^(?:al[ií]nea\s+([a-z])\b|([a-z])\))/i],
  ['inciso', /^(?:inciso\s+([0-9]+|[IVXLCDM]+)|([IVXLCDM]+))\b(?:\s*-\s*([a-z]+)\b)?/i],
  ['item', /^(?:item\s+)?(\d+)(?:[.)])?/i],
];
/** A bare lowercase letter is an alínea unless it can still be an inciso Roman numeral. */
const bareAlinea = /^([a-z])(?=\s*(?:[,;:]|$))/;

/** Parse a complete address, keeping free-form labels available to callers via the original input. */
export function parseProvision(input: string): ProvisionAddress | undefined {
  let value = input.trim().replace(/\.$/, '');
  const qualified =
    /^(ADCT|CF|Texto principal|(?:Anexo|Annex(?:e)?)(?:\s+(?:[IVXLCDM]+|\d+|[A-Z]))?)\s*[,;:]\s*/i.exec(
      value,
    );
  const adctSuffix = qualified ? null : /\s(?:do|of(?: the)?)\s+ADCT$/i.exec(value);
  const scope =
    qualified?.[1]?.toUpperCase().replace(/^ANNEXE?\b/, 'ANEXO') ??
    (adctSuffix ? 'ADCT' : undefined);
  if (qualified) value = value.slice(qualified[0].length);
  else if (adctSuffix) value = value.slice(0, adctSuffix.index);

  const articleMatch = article.exec(value);
  const start = articleMatch ?? annex.exec(value);
  if (!start) return;
  const components: ProvisionComponent[] = articleMatch
    ? [
        {
          kind: 'article',
          value: `${start[1]?.replaceAll('.', '').replace(/^0+(?=\d)/, '')}${start[2] ? `-${start[2].toUpperCase()}` : ''}`,
        },
      ]
    : [{ kind: 'annex', value: start[1]?.toUpperCase() ?? '' }];
  value = value.slice(start[0].length).replace(/^[\s,;:]+/, '');
  const order: ProvisionKind[] = [
    'article',
    'annex',
    'paragraph',
    'caput',
    'inciso',
    'alinea',
    'item',
  ];
  let caputOnly = false;
  while (value) {
    const prior = components.at(-1)?.kind;
    const letter = bareAlinea.exec(value);
    const match =
      letter && (prior === 'inciso' || !/^[ivxlcdm]$/.test(letter[1] ?? ''))
        ? { kind: 'alinea' as const, parsed: letter }
        : tails
            .values()
            .map(([kind, pattern]) => ({ kind, parsed: pattern.exec(value) }))
            .find(({ parsed }) => parsed !== null);
    if (!match?.parsed) return;
    const { kind, parsed } = match;
    const rest = value.slice(parsed[0].length).replace(/^[\s,;:]+/, '');
    if (prior && order.indexOf(prior) >= order.indexOf(kind)) return;
    if (kind === 'caput') {
      caputOnly = /^apenas\b/i.test(parsed[0]);
      if (rest && (caputOnly || prior === 'paragraph')) return;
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
        : token.toLowerCase();
    if (normalized === undefined) return;
    if (kind !== 'caput' || !rest) components.push({ kind, value: normalized });
    value = rest;
  }
  return { ...formatProvision(components, scope), ...(caputOnly && { caputOnly: true }) };
}
