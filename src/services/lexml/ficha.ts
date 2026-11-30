/**
 * @fileoverview Reads a LexML ficha by exact URN, including its legislative origin and doctrine.
 * @module services/lexml/ficha
 */
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { load } from 'cheerio/slim';
import { request } from '../senado/request.js';

export interface RecordLink {
  label: string;
  url: string;
}

function link(href: string | undefined, label: string, base: URL): RecordLink[] {
  if (!href || !URL.canParse(href, base)) return [];
  const url = new URL(href, base);
  return ['http:', 'https:'].includes(url.protocol) ? [{ label, url: url.href }] : [];
}

/** The table can repeat one work in separate rows, each referring to a different provision. */
function parseFicha(html: string, urn: string, url: URL, offset: number, limit: number) {
  const $ = load(html);
  if (/urn não encontrada/i.test($('body').text())) {
    return { status: 'not_found' as const, urn, url: url.href };
  }
  const fields = $('.list-group-item .row')
    .toArray()
    .flatMap((row) => {
      const label = $(row).children('.text-right').text().trim();
      const value = $(row).children('.text-left');
      if (!label || !value.length) return [];
      const links = value
        .find('a[href]')
        .toArray()
        .flatMap((a) => link($(a).attr('href'), $(a).text().trim(), url));
      return [{ label, value: value.text().trim(), links }];
    });
  const identifier = fields.find((field) => field.label === 'Nome Uniforme')?.value;
  if (identifier?.toLowerCase() !== urn.toLowerCase()) {
    return {
      status: 'unavailable' as const,
      urn,
      url: url.href,
      reason: 'upstream_response_invalid',
    };
  }
  const allRows = $('#doutrinaReferenciadaTable tr')
    .filter((_, row) => $(row).children('td').length > 0)
    .toArray();
  const columns = $('#doutrinaReferenciadaTable th')
    .toArray()
    .map((th) => $(th).text().trim());
  const rows = allRows.slice(offset, offset + limit).map((row) => {
    const cells = $(row).children('td').toArray();
    return {
      values: cells.map((cell) => $(cell).text().trim()),
      links: $(row)
        .find('a[href]')
        .toArray()
        .flatMap((a) => link($(a).attr('href'), $(a).text().trim(), url)),
    };
  });
  const links = fields.flatMap((field) => field.links);
  const origin = fields.find((field) => field.label === 'Projeto de Origem');
  const camara = links.find((item) => item.label === 'Câmara dos Deputados');
  return {
    status: 'available' as const,
    urn,
    url: url.href,
    fields,
    ...(origin && { bill_of_origin: origin }),
    ...(camara && { camara_url: camara.url }),
    doctrine: {
      columns,
      rows,
      offset,
      total: allRows.length,
      ...(offset + rows.length < allRows.length && { next_offset: offset + rows.length }),
    },
  };
}

/** Resolves LexML metadata without allowing its availability to determine whether Senado data is served. */
export async function ficha(urn: string, signal: AbortSignal, offset = 0, limit = 10) {
  const url = new URL('/urn/', 'https://www.lexml.gov.br');
  url.pathname += encodeURIComponent(urn).replaceAll('%3A', ':').replaceAll('%3B', ';');
  try {
    const result = await request('lexml', url, signal, {
      accept: 'text/html, application/xhtml+xml',
    });
    if (result.status === 404) return { status: 'not_found' as const, urn, url: url.href };
    return parseFicha(new TextDecoder().decode(result.body), urn, url, offset, limit);
  } catch (error) {
    signal.throwIfAborted();
    if (
      !(error instanceof McpError) ||
      ![
        JsonRpcErrorCode.ServiceUnavailable,
        JsonRpcErrorCode.RateLimited,
        JsonRpcErrorCode.Timeout,
      ].some((code) => code === error.code)
    )
      throw error;
    return {
      status: 'unavailable' as const,
      urn,
      url: url.href,
      reason: String(error.data?.reason ?? 'upstream_unavailable'),
    };
  }
}
