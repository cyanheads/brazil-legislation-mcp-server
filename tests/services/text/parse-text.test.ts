/**
 * @fileoverview Printed article labels in official HTML: numbers split across inline elements,
 * chained insertion suffixes, and the selections and outline they drive.
 */
import { load } from 'cheerio';
import { afterEach, expect, it, vi } from 'vitest';
import type { NormRecord } from '@/services/senado/types.js';
import { parseText } from '@/services/text/parse-text.js';
import { readText } from '@/services/text/text-service.js';
import { cpuPerCallMicros, expectLinearGrowth, fill } from '../../helpers/cpu-timing.js';

const signal = new AbortController().signal;
const portal = 'https://www.planalto.gov.br/ccivil_03/';

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Planalto `_ato2015-2018/2018/lei/l13709.htm` (LGPD), trimmed; Art. 57 prints its number across two spans. */
const lgpdEpigraph = `  <p align="CENTER" style="margin-top: 20px; margin-bottom: 20px">
   <font color="#000080" face="Arial">
    <strong>
     <small>
      <a href="http://legislacao.planalto.gov.br/legisla/legislacao.nsf/Viw_Identificacao/lei%2013.709-2018?OpenDocument" style="color: rgb(0,0,128)">
       LEI Nº 13.709, DE 14 DE AGOSTO DE 2018</a></small></strong></font></p>`;
const lgpdBlocks = [
  `   <p align="justify" class="Artigo" style="text-indent: 35px; ">
    <span style="color: black; font-weight: normal">
     <a name="art5">
     </a>
     Art. 5º Para os fins desta Lei, considera-se:
    </span>
   </p>
   <p align="justify" class="Artigo" style="text-indent: 35px; ">
    <span style="color: black; font-weight: normal">
     <a name="art5i">
     </a>
     I - dado pessoal: informação relacionada a pessoa natural identificada ou identificável;
    </span>
   </p>
	<p align="justify" class="Artigo" style="text-indent: 35px; ">
		<span style="font-family:&quot;Arial&quot;,sans-serif"><font size="2">
		<a name="art5-19.0"></a>XIX - autoridade nacional: entidade da
		administração pública responsável por zelar, implementar e fiscalizar o cumprimento desta Lei em todo o território nacional.&nbsp;&nbsp;&nbsp;&nbsp; </font>
		</span>
		<span style="letter-spacing: -.1pt; font-family: Arial,sans-serif">
		<font size="2">
		<a href="../../../_Ato2023-2026/2026/Lei/L15352.htm#art1">(Redação dada
		pela Lei nº 15.352, de 2026)</a></font></span></p>`,
  `   <p align="justify" class="Artigo" style="text-indent: 35px; ">
    <span style="color: black; font-weight: normal">
     <a name="art6">
     </a>
     Art. 6º As atividades de tratamento de dados pessoais deverão observar a boa-fé e os seguintes princípios:
    </span>
   </p>`,
  `	<p align="center" style="text-indent: 38px; text-align: center; margin-bottom: 0">
	<span lang="PT" style="font-size:10.0pt;font-family:&quot;Arial&quot;,sans-serif">
	<a name="capitulo9.0"></a>CAPÍTULO<span style="letter-spacing:-.45pt">
	</span><span style="letter-spacing:-.25pt">IX</span></span></p>
	<p class="MsoNormal" align="center" style="text-indent: 38px; line-height: normal; margin-top: 15px; margin-bottom: 15px">
	<span style="font-family:&quot;Arial&quot;,sans-serif"><font size="2">DA
	AGÊNCIA NACIONAL DE PROTEÇÃO DE DADOS E DO CONSELHO NACIONAL DE PROTEÇÃO DE DADOS PESSOAIS E DA PRIVACIDADE’</font></span></p>
	<p class="MsoBodyText" align="center" style="text-indent: 38px; line-height: normal; margin-top: 15px; margin-bottom: 15px">
	<b><span style="font-family:&quot;Arial&quot;,sans-serif"><font size="2">
	Seção<span style="letter-spacing:-.3pt"> </span></font>
	<span style="letter-spacing:-.5pt"><font size="2">I</font></span></span></b></p>
	<p class="MsoBodyText" align="center" style="text-indent: 38px; line-height: normal; margin-top: 15px; margin-bottom: 15px">
	<b><span style="font-family:&quot;Arial&quot;,sans-serif"><font size="2">Da Agência Nacional de Proteção de
	</font>
	<span style="letter-spacing:-.1pt"><font size="2">Dados</font></span></span></b></p>`,
  `   <p align="justify" class="Artigo" style="text-indent: 35px; ">
    <span style="color: black; font-weight: normal">
     <a name="art55">
     </a>
     Art. 55. (VETADO).
    </span>
   </p>`,
  `   <p align="justify" class="Artigo" style="text-indent: 35px; ">
    <span style="color: black; font-weight: normal">
     <a name="art56">
     </a>Art. 56. (VETADO).
    </span>
   </p>`,
  `   <p align="justify" class="Artigo" style="text-indent: 35px; ">
    <span style="color: black; font-weight: normal">
     <a name="art57">
     </a>
     Art. 5
    </span>
    <span lang="EN-US" style="color: black; font-weight: normal">
     7.
    </span>
    <span style="color: black; font-weight: normal">
     (VETADO).
    </span>
   </p>`,
  `   <p align="center" class="Artigo" style="text-align: center; text-indent: 0cm; margin-top: 20px; margin-bottom: 20px">
    <span style="color: black; font-weight:700">
     Seção II
     <br/>
     Do Conselho Nacional de Proteção de Dados Pessoais e da Privacidade
    </span>
   </p>
   <p align="justify" class="Artigo" style="text-indent: 35px; ">
    <span style="color: black; font-weight: normal">
     <a name="art58">
     </a>
     Art. 58. (VETADO).
    </span>
   </p>`,
];

/** Planalto `decreto-lei/del2848compilado.htm` (Código Penal), trimmed to Capítulos II and III of Título XII. */
const cpEpigraph = `<p ALIGN="CENTER"><a
href="http://legislacao.planalto.gov.br/legisla/legislacao.nsf/Viw_Identificacao/DEL%202.848-1940?OpenDocument"><font
face="Arial" color="#000080"><small><strong>DECRETO-LEI N<sup>o</sup> 2.848, DE 7 DE
DEZEMBRO DE 1940</strong></small></font></a></p>`;
const included2021 = `<font face="Arial" size="2">
				<a href="../_Ato2019-2022/2021/Lei/L14197.htm#art2">(Incluído
pela Lei nº
				14.197, de 2021)</a>&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;
<a href="../_Ato2019-2022/2021/Lei/L14197.htm#art5">(Vigência)</a></font></p>`;
const cpBlocks = [
  `<p class="texto1" align="center" style="line-height: normal; margin-top:20px; margin-bottom:20px">
<span style="font-size: 10.0pt; font-family: Arial,sans-serif; font-weight: normal">CAPÍTULO II</span><br>
<span style="font-size: 10.0pt; font-family: Arial,sans-serif; font-weight: normal">&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;
</span>${included2021}
<p class="texto1" align="center" style="line-height: normal; margin-top:20px; margin-bottom:20px">
<span style="font-size: 10.0pt; font-family: Arial,sans-serif; font-weight: normal">DOS CRIMES CONTRA AS INSTITUIÇÕES DEMOCRÁTICAS</span></p>`,
  `<p class="texto1" style="text-indent: 1cm; line-height: normal; margin-top: 20px; margin-bottom: 20px" align="justify">
<span style="font-size: 10.0pt; font-family: Arial,sans-serif; font-weight: normal">Art. 359-L. Tentar, com emprego de violência ou grave ameaça, abolir
			o Estado Democrático de Direito, impedindo ou restringindo o
			exercício dos poderes constitucionais:&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;
</span>${included2021}
<p class="texto1" style="text-indent: 1cm; line-height: normal; margin-top: 20px; margin-bottom: 20px" align="justify">
<span style="font-size: 10.0pt; font-family: Arial,sans-serif; font-weight: normal">Pena - reclusão, de 4 (quatro) a 8 (oito) anos, além da pena
			correspondente à violência.&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;
</span>${included2021}`,
  `<p class="texto1" style="text-indent: 1cm; line-height: normal; margin-top: 20px; margin-bottom: 20px" align="justify">
<span style="font-size: 10.0pt; font-family: Arial,sans-serif; font-weight: normal">Art. 359-M. Tentar depor, por meio de violência ou grave ameaça, o
			governo legitimamente constituído:&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;
</span>${included2021}
<p class="texto1" style="text-indent: 1cm; line-height: normal; margin-top: 20px; margin-bottom: 20px" align="justify">
<span style="font-size: 10.0pt; font-family: Arial,sans-serif; font-weight: normal">Pena - reclusão, de 4 (quatro) a 12 (doze) anos, além da pena
			correspondente à violência.&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;
</span>${included2021}`,
  `<p class="texto1" style="text-indent: 1cm; line-height: normal; margin-top: 20px; margin-bottom: 20px" align="justify">
		<font face="Arial" size="2">Art. 359-M-A. Quando os delitos deste
		Capítulo estão inseridos no mesmo contexto, a pena deverá ser aplicada,
		ainda que existente desígnio autônomo, na forma do concurso formal
		próprio de que trata a primeira parte do art. 70, vedando-se a aplicação
		do cômputo cumulativo previsto na segunda parte desse dispositivo e no
		art. 69, todos deste Código.&nbsp;&nbsp;&nbsp;&nbsp;
		<a href="../_ato2023-2026/2026/lei/l15402.htm#art2">(Incluído pela Lei
		nº 15.402, de 2026)</a></font></p>`,
  `<p class="texto1" style="text-indent: 1cm; line-height: normal; margin-top: 20px; margin-bottom: 20px" align="justify">
		<font face="Arial" size="2">Art. 359-M-B. Quando os crimes previstos
		neste Capítulo forem praticados em contexto de multidão, a pena será
		reduzida de 1/3 (um terço) a 2/3 (dois terços), desde que o agente não
		tenha praticado ato de financiamento ou exercido papel de liderança.&nbsp;&nbsp;
		<a href="../_ato2023-2026/2026/lei/l15402.htm#art2">(Incluído pela Lei
		nº 15.402, de 2026)</a></font></p>`,
  `<p class="texto1" align="center" style="line-height: normal; margin-top:20px; margin-bottom:20px">
<span style="font-size: 10.0pt; font-family: Arial,sans-serif; font-weight: normal">CAPÍTULO III</span><br>
<span style="font-size: 10.0pt; font-family: Arial,sans-serif; font-weight: normal">&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;
</span>${included2021}
<p class="texto1" align="center" style="line-height: normal; margin-top:20px; margin-bottom:20px">
<span style="font-size: 10.0pt; font-family: Arial,sans-serif; font-weight: normal">DOS CRIMES CONTRA O FUNCIONAMENTO DAS INSTITUIÇÕES DEMOCRÁTICAS NO PROCESSO
	ELEITORAL</span></p>
<p class="texto1" style="text-indent: 1cm; line-height: normal; margin-top: 20px; margin-bottom: 20px" align="justify">
<span style="font-size: 10.0pt; font-family: Arial,sans-serif; font-weight: normal">Art. 359-N. Impedir ou perturbar a eleição ou a aferição de seu
			resultado, mediante violação indevida de mecanismos de segurança do
			sistema eletrônico de votação estabelecido pela Justiça Eleitoral:&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;
</span>${included2021}`,
];

const lgpd: NormRecord = {
  id: '27457334',
  type: 'LEI-n',
  type_name: 'Lei Numerada',
  number: '13709',
  date_signed: '2018-08-14',
  name: 'Lei nº 13.709 de 14/08/2018',
  nicknames: ['LGPD'],
  stf_ruling: false,
  indexacao: [],
  classes: [],
  catalogo: [],
  relations: [],
  provision_references: [],
  observed_at: '2026-12-09T00:00:00.000Z',
  publications: [],
};
const codigoPenal: NormRecord = {
  ...lgpd,
  id: '527942',
  type: 'DEL',
  type_name: 'Decreto-Lei',
  number: '2848',
  date_signed: '1940-12-07',
  name: 'Decreto-Lei nº 2.848 de 07/12/1940',
  nicknames: ['Código Penal'],
};

const planalto = {
  lgpd: 'https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2018/lei/l13709.htm',
  codigoPenal: 'https://www.planalto.gov.br/ccivil_03/decreto-lei/del2848compilado.htm',
};

/** Serve one Planalto page (UTF-8 here) and optionally a Senado detail; refuse every other request. */
function servePlanalto(url: string, html: string, detail?: { id: string }) {
  const senado = detail && `https://legis.senado.leg.br/dadosabertos/legislacao/${detail.id}.json`;
  const fetch = vi.fn(async (input: URL | string) => {
    const href = String(input);
    if (href === senado)
      return Response.json({ DetalheDocumento: { documentos: { documento: detail } } });
    if (href !== url) throw new Error(`Unexpected request: ${href}`);
    return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

const page = (epigraph: string, blocks: string[]) => `${epigraph}\n${blocks.join('\n')}`;
const orders = [
  ['in publication order', (blocks: string[]) => blocks],
  ['reversed', (blocks: string[]) => [...blocks].reverse()],
] as const;

const keys = (html: string) =>
  parseText(load(html), portal, false).blocks.flatMap((block) => block.provision?.key ?? []);

/** The markdown of each selection in request order; a repeated request carries none. */
const markdowns = (result: Awaited<ReturnType<typeof readText>>) =>
  result.kind === 'selected'
    ? result.selections.map((selection) =>
        'markdown' in selection ? selection.markdown : undefined,
      )
    : [];

it.each([
  ['a grouped number', '<p>Art. 1.052. Limitada.</p>', ['/article:1052']],
  ['a single suffix', '<p>Art. 55-A. Texto.</p>', ['/article:55-A']],
  ['a two-letter suffix', '<p>Art. 359-MA. Texto.</p>', ['/article:359-MA']],
  ['a spaced dash after an ordinal', '<p>Art. 1º - Não há crime.</p>', ['/article:1']],
  ['a spaced dash after a number', '<p>Art. 10 - O dia do começo inclui-se.</p>', ['/article:10']],
  [
    'a suffixed paragraph before a spaced dash',
    '<p>Art. 168. Apropriar-se.</p><p>§ 1º-A - Incorre nas penas.</p>',
    ['/article:168', '/article:168/paragraph:1-A'],
  ],
  ['a second digit run without a terminator', '<p>Art. 5 7 dias.</p>', ['/article:5']],
  ['a second digit run before a grouped digit', '<p>Art. 5 7.1 dias.</p>', ['/article:5']],
])('keeps the printed article label with %s', (_shape, html, expected) => {
  expect(keys(html)).toEqual(expected);
});

it.each([
  ['a period', '<p>Art. 5 7. (VETADO).</p>', '/article:57', 'Art. 57'],
  ['an ordinal', '<p>Art. 5 7º Texto.</p>', '/article:57', 'Art. 57'],
  ['an o ordinal', '<p>Art. 5 7o Texto.</p>', '/article:57', 'Art. 57'],
  ['a suffix', '<p>Art. 5 7-A. Texto.</p>', '/article:57-A', 'Art. 57-A'],
  ['three digit runs', '<p>Art. 1 2 3. Texto.</p>', '/article:123', 'Art. 123'],
])('joins a number split before %s', (_terminator, html, key, address) => {
  const [block] = parseText(load(html), portal, false).blocks;
  expect(block?.provision).toMatchObject({ key, address });
});

it.each([
  ['Art. 359-M-A. Quando os delitos deste Capítulo.', '/article:359-M-A', 'Art. 359-M-A'],
  ['Art. 359-M-B. Quando os crimes.', '/article:359-M-B', 'Art. 359-M-B'],
  ['Art. 1º-A-B. Texto.', '/article:1-A-B', 'Art. 1º-A-B'],
  ['Art. 1º-A-B - Texto.', '/article:1-A-B', 'Art. 1º-A-B'],
])('keeps every hyphen-adjacent suffix of %s', (line, key, address) => {
  const [block] = parseText(load(`<p>${line}</p>`), portal, false).blocks;
  expect(block?.provision).toMatchObject({ key, address });
});

it('keeps the struck label of a split number before its surviving note', () => {
  const html = '<p><strike>Art. 5 7. Texto antigo.</strike> (Revogado pela Lei X)</p>';
  const [current] = parseText(load(html), portal, false).blocks;
  expect(current).toMatchObject({
    noteOnly: true,
    superseded: true,
    markdown: 'Art. 5 7. (Revogado pela Lei X)',
    provision: { key: '/article:57' },
  });
});

/** Planalto anchors an article without the hyphen of its suffix (`art55a`, `art611a`). */
it('recognizes suffixed and split document articles inside Planalto indentation', () => {
  const html = `<p>Art. 2º Altera a ementa.</p>
  <blockquote>
    <p><a name="art2a"></a>Art. 2º-A Altera a Lei.</p>
    <blockquote><p>“Art. 1º Texto citado.”</p></blockquote>
  </blockquote>
  <blockquote><p><a name="art2ab"></a>Art. 2º-A-B Outra alteração.</p></blockquote>
  <blockquote><p><a name="art57"></a>Art. 5 7. Fim.</p></blockquote>`;
  expect(parseText(load(html), portal, false).blocks.map((block) => block.provision?.key)).toEqual([
    '/article:2',
    '/article:2-A',
    undefined,
    '/article:2-A-B',
    '/article:57',
  ]);
});

it.each(orders)(
  'selects LGPD Art. 57 and Art. 5º apart when the number is split %s',
  async (_order, arrange) => {
    servePlanalto(planalto.lgpd, page(lgpdEpigraph, arrange(lgpdBlocks)));
    const result = await readText(lgpd, { articles: ['Art. 57', 'Art. 5º'] }, signal);
    expect(result).toMatchObject({
      source: 'planalto',
      selections: [
        {
          input: 'Art. 57',
          status: 'found',
          address: 'Art. 57',
          markdown: 'Art. 5   7.   (VETADO).',
        },
        { input: 'Art. 5º', status: 'found', address: 'Art. 5º' },
      ],
    });
    const [, markdown] = markdowns(result);
    expect(markdown).toMatch(
      /^Art\. 5º Para os fins desta Lei[\s\S]*15\.352, de 2026\)\]\([^)]*\)$/,
    );
    expect(markdown).not.toContain('VETADO');
  },
);

/**
 * An outline needs more than 24,000 characters of text. Copies of one real paragraph, placed in the
 * section before the chapter under test, reach that size without touching the chapter's articles.
 */
const outlinePadding = (paragraph: string) => paragraph.repeat(120);
const lgpdArt6I = `   <p align="justify" class="Artigo" style="text-indent: 35px; ">
    <span style="color: black; font-weight: normal">
     <a name="art6i"></a>I - finalidade: realização do tratamento para propósitos legítimos, específicos, explícitos e informados ao titular, sem possibilidade de tratamento posterior de forma incompatível com essas finalidades;
    </span>
   </p>`;
const cpArt359K = `<p class="texto1" style="text-indent: 1cm; line-height: normal; margin-top: 20px; margin-bottom: 20px" align="justify">
<span style="font-size: 10.0pt; font-family: Arial,sans-serif; font-weight: normal">Art. 359-K. Entregar a governo estrangeiro, a seus agentes, ou a
			organização criminosa estrangeira, em desacordo com determinação
			legal ou regulamentar, documento ou informação classificados como
			secretos ou ultrassecretos nos termos da lei, cuja revelação possa
			colocar em perigo a preservação da ordem constitucional ou a
			soberania nacional:&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;
</span>${included2021}`;
const cpPena359K = `<p class="texto1" style="text-indent: 1cm; line-height: normal; margin-top: 20px; margin-bottom: 20px" align="justify">
<span style="font-size: 10.0pt; font-family: Arial,sans-serif; font-weight: normal">Pena - reclusão, de 3 (três) a 12 (doze) anos.&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;
</span>${included2021}`;

it('ends the LGPD Seção I outline range at Art. 57', async () => {
  const [art5, art6, ...rest] = lgpdBlocks;
  servePlanalto(
    planalto.lgpd,
    page(lgpdEpigraph, [art5 ?? '', `${art6}${outlinePadding(lgpdArt6I)}`, ...rest]),
  );
  const result = await readText(lgpd, {}, signal);
  const sections = result.kind === 'outline' ? result.sections : [];
  expect(sections).toContainEqual(
    expect.objectContaining({
      heading: 'Seção I — Da Agência Nacional de Proteção de Dados',
      articles: { first: 'Art. 55', last: 'Art. 57' },
    }),
  );
});

it.each(orders)(
  'selects Código Penal Art. 359-M apart from its chained siblings %s',
  async (_order, arrange) => {
    servePlanalto(planalto.codigoPenal, page(cpEpigraph, arrange(cpBlocks)));
    const result = await readText(
      codigoPenal,
      { articles: ['Art. 359-M', 'Art. 359-M-A', 'art. 359-m-b'] },
      signal,
    );
    expect(result).toMatchObject({
      source: 'planalto',
      selections: [
        { input: 'Art. 359-M', status: 'found', address: 'Art. 359-M' },
        {
          input: 'Art. 359-M-A',
          status: 'found',
          address: 'Art. 359-M-A',
          markdown: expect.stringMatching(/^Art\. 359-M-A\. Quando os delitos deste Capítulo/),
        },
        {
          input: 'art. 359-m-b',
          status: 'found',
          address: 'Art. 359-M-B',
          markdown: expect.stringMatching(/^Art\. 359-M-B\. Quando os crimes previstos/),
        },
      ],
    });
    const [base, ...chained] = markdowns(result);
    const paragraphs = base?.split('\n\n') ?? [];
    expect(paragraphs).toHaveLength(2);
    expect(paragraphs[0]).toMatch(/^Art\. 359-M\. Tentar depor/);
    expect(paragraphs[1]).toMatch(/^Pena - reclusão, de 4 \(quatro\) a 12 \(doze\) anos/);
    for (const markdown of chained) expect(markdown?.split('\n\n')).toHaveLength(1);
  },
);

it('ends the Código Penal Capítulo II outline range at Art. 359-M-B', async () => {
  servePlanalto(
    planalto.codigoPenal,
    page(cpEpigraph, [`${cpArt359K}${outlinePadding(cpPena359K)}`, ...cpBlocks]),
  );
  const result = await readText(codigoPenal, {}, signal);
  const sections = result.kind === 'outline' ? result.sections : [];
  const chapter = sections.find((section) => section.heading.startsWith('CAPÍTULO II '));
  expect(chapter).toMatchObject({
    heading: expect.stringContaining('DOS CRIMES CONTRA AS INSTITUIÇÕES DEMOCRÁTICAS'),
    articles: { first: 'Art. 359-L', last: 'Art. 359-M-B' },
  });
});

const parseMicros = (html: string) => cpuPerCallMicros(() => parseText(load(html), portal, false));

/**
 * One upstream line per shape, each opening with an article label the grammar must scan, with the
 * base of its 64× growth span. Bun's regex engine drops to a slower linear mode once split digit
 * runs or suffix links number past roughly 50,000, so those shapes span 1k to 64k; the others span
 * 5k to 320k.
 */
const labelShapes: [string, (characters: number) => string, number][] = [
  ['a long digit run', (n) => `<p>Art. ${fill('1', n)}. Texto.</p>`, 5_000],
  ['split digit runs without a terminator', (n) => `<p>Art. ${fill('1 ', n)}x</p>`, 1_000],
  ['split digit runs at a terminator', (n) => `<p>Art. ${fill('1 ', n)}1. Texto.</p>`, 1_000],
  ['split digit runs before a grouped digit', (n) => `<p>Art. ${fill('1 ', n)}1.1 x</p>`, 1_000],
  ['a suffix chain that fails the terminator', (n) => `<p>Art. 1${fill('-A', n)},x</p>`, 1_000],
  ['a suffix running into a digit', (n) => `<p>Art. 1-${fill('A', n)}1</p>`, 5_000],
  [
    'an anchored split label inside indentation',
    (n) => `<blockquote><p><a name="art1"></a>Art. ${fill('1 ', n)}1. Texto.</p></blockquote>`,
    1_000,
  ],
  ['one long line ending in a break', (n) => `<p>Art. 1 ${fill('§1 x', n)}\ny</p>`, 5_000],
  ['line breaks throughout', (n) => `<p>Art. 1${fill('  \r\n', n)}-A</p>`, 5_000],
  [
    'many anchors in one indented paragraph',
    (n) =>
      `<blockquote><p>Art. 1. ${fill('<a name="x"></a>texto do artigo sem rótulo', n)}</p></blockquote>`,
    5_000,
  ],
];

/** Every shape's 80k line is also held to 2 µs of CPU per character. */
it.each(labelShapes)(
  'reads a label with %s in linear time',
  { timeout: 0 },
  (_shape, build, base) => {
    expectLinearGrowth((characters) => parseMicros(build(characters)), base, 2);
    expect(parseMicros(build(80_000)), 'CPU µs per parse of an 80k line').toBeLessThan(160_000);
  },
);

/** Senado detail identities, trimmed from the captured records. */
const senadoDetail = {
  lgpd: {
    id: '27457334',
    identificacao: {
      tipo: 'LEI-n',
      descricao: 'Lei Numerada',
      numero: '13709',
      norma: 'LEI-13709-2018-08-14',
      normaNome: 'Lei nº 13.709 de 14/08/2018',
      dataassinatura: '14/08/2018',
    },
  },
  codigoPenal: {
    id: '527942',
    identificacao: {
      tipo: 'DEL',
      descricao: 'Decreto-Lei',
      numero: '2848',
      norma: 'DEL-2848-1940-12-07',
      normaNome: 'Decreto-Lei nº 2.848 de 07/12/1940',
      dataassinatura: '07/12/1940',
    },
  },
};

/** Run brlaw_get_text through its MCP contract; both surfaces must carry the same data. */
async function getText(input: { norm: string; articles?: string[] }) {
  vi.resetModules();
  // A file cannot hold a legislation database, so the tool runs without the local index.
  vi.stubEnv('BRLAW_DATA_DIR', new URL(import.meta.url).pathname);
  const [{ getText: tool }, { mirror }, { runToolContract }] = await Promise.all([
    import('@/mcp-server/tools/definitions/get-text.tool.js'),
    import('@/services/mirror/mirror.js'),
    import('@cyanheads/mcp-ts-core/testing'),
  ]);
  try {
    const result = await runToolContract(tool, input);
    const [block] = result.content;
    expect(result.isError).not.toBe(true);
    expect(block?.type === 'text' && JSON.parse(block.text)).toEqual(
      JSON.parse(JSON.stringify(result.structuredContent)),
    );
    return result.structuredContent;
  } finally {
    await mirror.close();
    vi.unstubAllEnvs();
  }
}

it('serves LGPD Art. 57 apart from Art. 5º through brlaw_get_text', async () => {
  servePlanalto(planalto.lgpd, page(lgpdEpigraph, lgpdBlocks), senadoDetail.lgpd);
  expect(await getText({ norm: '27457334', articles: ['Art. 57', 'Art. 5º'] })).toMatchObject({
    found: true,
    norm_id: '27457334',
    selections: [
      { status: 'found', address: 'Art. 57', markdown: 'Art. 5   7.   (VETADO).' },
      { status: 'found', address: 'Art. 5º', markdown: expect.not.stringContaining('VETADO') },
    ],
  });
});

it('serves chained Código Penal articles through brlaw_get_text selectors and citations', async () => {
  servePlanalto(planalto.codigoPenal, page(cpEpigraph, cpBlocks), senadoDetail.codigoPenal);
  const selected = await getText({
    norm: '527942',
    articles: ['Art. 359-M', 'Art. 359-M-A', 'art. 359-m-b'],
  });
  expect(selected).toMatchObject({
    found: true,
    selections: [
      { status: 'found', address: 'Art. 359-M', markdown: expect.not.stringContaining('Quando') },
      { status: 'found', address: 'Art. 359-M-A' },
      { status: 'found', address: 'Art. 359-M-B' },
    ],
  });
  expect(await getText({ norm: '527942, Art. 359-M-A' })).toMatchObject({
    found: true,
    selections: [
      {
        input: 'Art. 359-M-A',
        status: 'found',
        address: 'Art. 359-M-A',
        markdown: expect.stringMatching(/^Art\. 359-M-A\. Quando os delitos/),
      },
    ],
  });
});
