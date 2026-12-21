/**
 * @fileoverview Identity checks for Rede Virtual de Bibliotecas records without uniform names.
 * @module services/lexml/bibliography
 */
import type { CheerioAPI } from 'cheerio/slim';

const library = 'urn:lex:br:rede.virtual.bibliotecas:';
const types = new Map([
  ['artigo.revista', 'Artigo de revista'],
  ['capitulo.livro', 'Capítulo de Livro'],
  ['revista', 'Revista'],
  ['livro', 'Livro'],
]);

type Field = { label: string; value: string };
type Page = { $: CheerioAPI; fields: Field[] };

function normalized(text: string) {
  return text.trim().replace(/\s+/gu, ' ');
}

function publicationRows({ $, fields }: Page, type: string, year: string) {
  const kind = fields.find((field) => field.label === 'Tipo');
  const dates = fields.find((field) => field.label === 'Data');
  if (!kind || normalized(kind.value) !== types.get(type)) return [];
  // Brackets after the edition years list issues, sometimes with an ellipsis.
  const editions = dates?.value.split('[', 1)[0];
  if (!editions?.split(',').some((date) => date.trim() === year)) return [];

  /** Catalog links below the edition can identify a different work, including a chapter's book. */
  return $('.list-group-item .row')
    .toArray()
    .flatMap((row) => {
      const cells = $(row).children('.text-left');
      if (
        $(row).children('.text-right').text().trim() ||
        cells.length !== 2 ||
        cells.first().text().trim() !== year
      )
        return [];
      const details = cells.last();
      const href = details.children('b').children('a').attr('href');
      if (!href?.startsWith(`/urn/${library}`)) return [];
      return [{ urn: href.slice('/urn/'.length), details }];
    });
}

/** A child needs a backlink from the same verified edition. Never follow arbitrary hrefs. */
export async function verifyBibliography(
  page: Page,
  urn: string,
  read: (urn: string) => Promise<Page | undefined>,
) {
  if (!urn.startsWith(library)) return false;
  const match = /^(artigo\.revista|capitulo\.livro|revista|livro):(\d{4});\d+$/u.exec(
    urn.slice(library.length),
  );
  const type = match?.[1];
  const year = match?.[2];
  if (!type || !year) return false;
  const rows = publicationRows(page, type, year);
  if (type === 'revista' || type === 'livro') return rows.some((row) => row.urn === urn);

  const article = type === 'artigo.revista';
  const parentType = article ? 'revista' : 'livro';
  const prefix = `${library}${parentType}:`;
  const publication = rows.find((row) => row.urn.startsWith(prefix));
  const title = page.fields.find((field) => field.label === 'Título');
  if (!publication || !title?.value) return false;
  const parentYear = /^(\d{4});\d+$/u.exec(publication.urn.slice(prefix.length))?.[1];
  if (!parentYear) return false;

  const contents = article ? '.artigosRevistaAnoConteudo' : '.capitulosLivroConteudo';
  /** The chapter list prints the current chapter in bold, including any subtitle omitted from Título. */
  const highlighted = publication.details.find(`${contents} > span[style="font-weight: bold;"]`);
  const heading = normalized(title.value);
  const fullTitle = highlighted.length ? normalized(highlighted.text()) : heading;
  if (fullTitle !== heading && !fullTitle.startsWith(`${heading}: `)) return false;

  const parent = await read(publication.urn);
  if (!parent) return false;
  const names = parent.fields.filter((field) => field.label === 'Nome Uniforme');
  if (names.length && !names.some((name) => name.value.toLowerCase() === publication.urn))
    return false;
  const backlink = `/urn/${urn}`;
  return publicationRows(parent, parentType, parentYear).some(
    (row) =>
      row.urn === publication.urn &&
      row.details
        .find(`${contents} > a`)
        .toArray()
        .some(
          (a) =>
            parent.$(a).attr('href') === backlink && normalized(parent.$(a).text()) === fullTitle,
        ),
  );
}
