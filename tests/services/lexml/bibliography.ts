/**
 * @fileoverview Reduced LexML publication rows, including the chapter's inline subtitle.
 * @module tests/services/lexml/bibliography
 */
const prefix = 'urn:lex:br:rede.virtual.bibliotecas:';
export const journal = `${prefix}revista:1999;000558867`;
export const article = `${prefix}artigo.revista:2019;2001137432`;
export const chapter = `${prefix}capitulo.livro:1995;1000167075`;
export const book = `${prefix}livro:1995;000163154`;

export function row(label: string, value: string) {
  return `<div class="list-group-item"><div class="row"><div class="text-right">${label}</div><div class="text-left">${value}</div></div></div>`;
}

export function edition(year: string, urn: string, contents = '') {
  return row(
    '&nbsp;',
    `${year}</div><div class="text-left"><b><a href="/urn/${urn}">Publication</a></b>${contents}`,
  );
}

const title = 'Considerações sobre a nova Lei geral de proteção de dados pessoais';
const chapterTitle = 'Uma análise comparativa';
const fullTitle = `${chapterTitle}: mandado de segurança coletivo`;
export const articlePage = `${row('Tipo', 'Artigo&nbsp;de&nbsp;revista')}${row('Título', title)}${row('Data', '2019')}${edition('2019', journal)}`;
export const journalPage = `${row('Tipo', 'Revista')}${row('Data', '2000, 1999')}${edition('1999', journal, `<div class="artigosRevistaAnoConteudo"><a href="/urn/${article}">${title}</a></div>`)}`;
export const chapterPage = `${row('Tipo', 'Capítulo&nbsp;de&nbsp;Livro')}${row('Título', chapterTitle)}${row('Data', '1995')}${edition('1995', book, `<div class="capitulosLivroConteudo"><span style="font-weight: bold;">${fullTitle}</span></div>`)}`;
export const bookPage = `${row('Tipo', 'Livro')}${row('Data', '1995')}${edition('1995', book, `<div class="capitulosLivroConteudo"><a href="/urn/${chapter}">${fullTitle}</a></div>`)}`;
