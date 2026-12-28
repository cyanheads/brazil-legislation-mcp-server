/** @fileoverview Serves the Senado vocabularies and explains citation syntax and coverage. */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { textChangingActions } from '../../../domain/changes/change-graph.js';
import { foldSearchText } from '../../../services/mirror/fold-search-text.js';
import { mirror } from '../../../services/mirror/mirror.js';
import { getReferenceSnapshot } from '../../../services/mirror/reference.js';
import {
  annotations,
  coverageSchema,
  jsonContent,
  pageInfo,
  pageInput,
  pageOutput,
  publicationVersion,
  publicationVersionSchema,
} from '../contracts.js';

const topics = ['overview', 'types', 'publications', 'relations', 'actions'] as const;
export const listReference = tool('brlaw_list_reference', {
  description:
    'Look up Senado type codes, publication kinds, relation labels and item actions, or inspect citation syntax and index coverage. Choose a vocabulary topic to browse or filter by query. ADC denotes Ato Declaratório in type filters and ADCon denotes the STF ruling.',
  annotations,
  errors: [
    {
      reason: 'invalid_reference_query',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'A nonempty query has no searchable text or is used with the overview topic.',
      recovery: 'Provide a nonblank query with topic types, publications, relations, or actions.',
    },
    {
      reason: 'page_changed',
      code: JsonRpcErrorCode.Conflict,
      thrownBy: 'service',
      when: 'The topic, query or vocabulary snapshot changed between pages.',
      recovery: 'Request the first vocabulary page again without page_token.',
    },
  ],
  input: z.object({
    topic: z
      .enum(topics)
      .default('overview')
      .describe(
        'overview gives coverage and syntax. types, publications, relations and actions list their respective Senado vocabularies.',
      ),
    query: z
      .string()
      .optional()
      .describe(
        'Nonblank literal substring of a vocabulary label, abbreviation or code, ignoring case and accents. Use with types, publications, relations or actions.',
      ),
    ...pageInput,
  }),
  output: z.object({
    topic: z.enum(topics).describe('Selected reference topic.'),
    snapshot: z
      .object({
        source: z
          .enum(['bundle', 'live'])
          .describe('Whether the vocabulary was bundled or refreshed from Senado.'),
        observed_at: z.iso.datetime().describe('Time when the vocabulary was observed.'),
      })
      .describe('Provenance of this vocabulary snapshot.'),
    overview: z
      .object({
        scope: z
          .string()
          .describe('Coverage of the federal norm base and exact-URN LexML lookups.'),
        coverage: coverageSchema,
        types: z.int().describe('Number of norm types.'),
        publications: z.int().describe('Number of publication kinds.'),
        relations: z.int().describe('Number of relation kinds.'),
        actions: z.int().describe('Number of provision actions.'),
        text_changing_actions: z
          .array(z.string())
          .describe('Portuguese action labels used as evidence of text changes or loss of force.'),
        type_note: z.string().describe('How to distinguish codes with duplicate or absent siglas.'),
        citations: z.array(z.string()).describe('Examples of accepted Portuguese citations.'),
        urns: z.array(z.string()).describe('Examples of exact LexML URNs.'),
        provisions: z.array(z.string()).describe('Examples of accepted provision addresses.'),
        sources: z
          .array(
            z
              .object({
                name: z.string().describe('Official data provider or publisher.'),
                url: z.string().describe('Official source URL.'),
              })
              .describe('One official source.'),
          )
          .describe('Official source credits.'),
        text_notice: z
          .string()
          .describe('Authority of the official publication over reformatted text.'),
      })
      .optional()
      .describe(
        'Source scope, citation and provision syntax, source credits, vocabulary sizes and live mirror state.',
      ),
    rows: z
      .array(
        z
          .object({
            code: z.string().describe('Senado vocabulary code.'),
            label: z.string().describe('Official Portuguese vocabulary label.'),
            iri: z.string().describe('Vocabulary IRI published by Senado.'),
            instantiable: z.boolean().describe('Whether records can use the code directly.'),
            parent_code: z.string().optional().describe('Code of the parent entry when present.'),
            sigla: z.string().optional().describe('Senado abbreviation when present.'),
            changes_text: z
              .boolean()
              .optional()
              .describe(
                'For actions, whether the label is evidence of a text change or loss of force.',
              ),
            version: publicationVersionSchema
              .optional()
              .describe('For publications, the kind of text the publication represents.'),
          })
          .describe('One Senado vocabulary entry.'),
      )
      .describe('Vocabulary entries for the selected topic.'),
    ...pageOutput,
  }),
  async handler(input, ctx) {
    ctx.signal.throwIfAborted();
    const { topic, offset, limit } = input;
    const query = input.query ? foldSearchText(input.query) : undefined;
    if (query === '' || (query !== undefined && topic === 'overview'))
      throw ctx.fail('invalid_reference_query', 'A nonblank query requires a vocabulary topic.');
    const ref = await getReferenceSnapshot();
    const snapshot = { source: ref.source, observed_at: ref.observed_at };
    if (topic === 'overview') {
      const { observed_years: _, ...coverage } = await mirror.status();
      return {
        topic,
        snapshot,
        overview: {
          scope:
            'Federal norms in the Senado base, including selective STF constitutional-review rulings. State and municipal coverage, and federal norms Senado lacks, is limited to exact LexML metadata. LexML search is unavailable.',
          coverage,
          types: ref.types.length,
          publications: ref.publications.length,
          relations: ref.relations.length,
          actions: ref.actions.length,
          text_changing_actions: [...textChangingActions],
          type_note:
            'ADCon identifies the STF ruling. ADC in the Senado vocabulary is Ato Declaratório. Codes and parent codes distinguish entries with duplicate or absent siglas.',
          citations: [
            'Lei nº 13.709/2018',
            'DL 2.848/40',
            'MP 869/2018',
            'EC 95/2016',
            'LC 101/2000',
            'ADI 6587',
            'Lei de 16 de dezembro de 1830, seq 0',
          ],
          urns: [
            'urn:lex:br:federal:lei:2018-08-14;13709',
            'urn:lex:br:supremo.tribunal.federal:acordao;adi:2020-12-17;6587',
          ],
          provisions: [
            'Art. 7º',
            'Art. 5º-A',
            'Art. 52, § 1º, II',
            'Art. 4º, II, alínea b',
            'Anexo I',
          ],
          sources: [
            {
              name: 'Senado Federal, Dados Abertos Legislativos',
              url: 'https://legis.senado.leg.br/dadosabertos/',
            },
            {
              name: 'Câmara dos Deputados, compilations published by Senado Federal',
              url: 'https://www.camara.leg.br/',
            },
            {
              name: 'Presidência da República (Planalto)',
              url: 'https://www.planalto.gov.br/ccivil_03/',
            },
            { name: 'LexML Brasil', url: 'https://www.lexml.gov.br/' },
            {
              name: 'Congresso Nacional, Normas.leg.br (CC BY 4.0)',
              url: 'https://normas.leg.br/',
            },
          ],
          text_notice:
            'Texts are reformatted. The official Diário Oficial da União publication takes precedence.',
        },
        rows: [],
        ...pageInfo(input, ['brlaw_list_reference', topic, snapshot], 0, 0),
      };
    }
    const vocabulary = ref[topic];
    const all =
      query === undefined
        ? vocabulary
        : vocabulary.filter(
            ({ code, label, sigla }) =>
              code.includes(query) ||
              foldSearchText(label).includes(query) ||
              (sigla !== undefined && foldSearchText(sigla).includes(query)),
          );
    const rows = all.slice(offset, offset + Math.min(limit, 200)).map((r) => ({
      ...r,
      ...(topic === 'actions' && {
        changes_text: textChangingActions.some((action) => action === r.label),
      }),
      ...(topic === 'publications' && {
        version: publicationVersion(r.sigla),
      }),
    }));
    return {
      topic,
      snapshot,
      rows,
      ...pageInfo(
        input,
        ['brlaw_list_reference', topic, snapshot, ...(query === undefined ? [] : [query])],
        all.length,
        rows.length,
        query !== undefined && all.length === 0
          ? ['No vocabulary entries matched. Broaden or remove the query and retry.']
          : [],
      ),
    };
  },
  format: jsonContent,
});
