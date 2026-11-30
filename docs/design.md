# brazil-legislation-mcp-server design

## MCP surface

| Tool | Goal | Key inputs |
| --- | --- | --- |
| `brlaw_get_norm` | Inspect a federal norm, its publications, and its change history at a glance | `norm`, `include_lexml` |
| `brlaw_get_text` | Read a publication, consolidated text, or selected provisions | `norm`, `version`, `publication_id`, `language`, `articles`, `sections` |
| `brlaw_get_changes` | Trace the acts that affected a norm or the earlier norms it affected | `norm`, `direction`, `view`, filters |
| `brlaw_search_norms` | Browse federal norms or search Portuguese summaries and nicknames | `query`, `types`, date or year range, `number`, paging |
| `brlaw_lookup_citation` | Resolve citations in bulk and extract provision addresses | `citations` |
| `brlaw_list_reference` | Discover types, citation syntax, source coverage, and the index's state | None |

All tools are read-only, idempotent, non-destructive, and open-world. There are no resources, prompts, or additional client-side skills.

## Scope and sources

Search and lookup cover the federal norms in Senado's SIGEN base, including the STF constitutional-review decisions indexed there. STF coverage is selective. State and municipal LexML records can be identified by exact URN for metadata only. Legislative proposals and general case-law search are out of scope.

| Source | Endpoints and role |
| --- | --- |
| [Senado Dados Abertos](https://legis.senado.leg.br/dadosabertos/v3/api-docs) | Under `/dadosabertos/legislacao/`, `lista.json` lists metadata, `{codigo}.json`, `urn.json?urn=…`, and `{tipo}/{numdata}/{anoseq}.json` return detail, and `tiposVide.json` and `tiposdeclaracao/detalhe.json` serve vocabularies. The canonical type and publication lists are `/dadosabertos/dados/ListaTiposDocumento.json` and `ListaTiposAtoPublicacao.json`. |
| [Senado publication portal](https://legis.senado.leg.br/norma/27457334/publicacao/27457731) | `/norma/{id}/publicacao/{idBinario}` serves originals, republications, rectifications, compilations, and translations that carry text. |
| [Presidência da República](https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2018/lei/l13709.htm) | Confirmed Planalto pages supply an additional compilation source. |
| [LexML Brasil](https://www.lexml.gov.br/urn/urn:lex:br:federal:lei:2018-08-14;13709) | `/urn/{urn}` supplies an optional ficha, including links and doctrine references when present. [LexML crawler policy](https://www.lexml.gov.br/robots.txt) governs this access. |

Use public, keyless GET requests for both stdio and stateless HTTP. Credit Senado Federal, Câmara dos Deputados for its compilations, Presidência da República, and LexML Brasil in source metadata and documentation. Identify reformatted text and carry the publisher's Diário Oficial da União (DOU) notice. See the [Senado usage policy](https://www12.senado.leg.br/institucional/documentos/politica-de-uso-do-portal-do-senado-federal) and [Lei 9.610/1998, Art. 8º, IV](https://www.planalto.gov.br/ccivil_03/leis/l9610.htm).

## Shared contracts

- `norm` is a string accepting a Senado ID, a LexML URN, a typed citation, or a nickname. A bare digits-only value here means a Senado ID. In the citation batch, treat a bare number as underspecified and ask for a norm type and year. Once resolved, pass the returned Senado ID across tools.
- IDs, numbers, and sequences are strings. Accept digit strings and Portuguese thousands grouping on citation numbers. Normalize signed dates to ISO calendar dates. Omit absent scalars. Return arrays for collections and discriminated states for optional upstream sections. Preserve siglas and Portuguese labels as supplied.
- A `NormSummary` contains `id`, `type` (exact sigla), `type_name`, optional `number`, `sequence`, `date_signed`, `name`, optional `ementa`, `nicknames`, and `stf_ruling`. Every referencing row carries the stable ID or URN needed for its next tool call.
- Use one canonical output object and derive both MCP representations from it. A JSON text block is the default for nested records. Markdown can render the same object if a CommonMark round-trip preserves all fields, rows, URLs, and line breaks. Legal Markdown itself is a field in the object and must survive both representations.
- Search and changes accept integer `limit` (default 25, ceiling 200 with an explicit notice), `offset` (default 0), and optional `page_token`. Return `total`, `offset`, `limit`, and `next_offset` when applicable. Also return a `page_token` bound to the tool, resolved norm ID where applicable, effective filters, ordering, and mirror identity and generation (or hash of the normalized live result set). Offset is outside the token binding so the same token can continue the query. Page after filtering and sorting. Report the order and all effective filters, including type family expansions.
- A definitive lookup miss returns `found: false` with `reason` and guidance. Ambiguity returns `found: false, reason: "ambiguous"` and candidate summaries. Lack of upstream or index access is a distinct recoverable state. Batch resolution returns one result per processed input in input order, preserves duplicates, and explicitly lists unprocessed inputs.

| Condition | Contract | Recovery text |
| --- | --- | --- |
| Contradictory filters, invalid selector, or malformed tool arguments | `InvalidParams` | Name the conflict and the accepted input forms. |
| Result set changed since the previous page | `Conflict`, reason `page_changed` | “Restart this query at offset 0.” |
| Corpus index required but never initialized or unavailable | `ServiceUnavailable`, reason `index_unavailable` for search. Citation items use `unavailable`. | “Use a single-year listing or resolve a typed citation while the search index is unavailable.” Include the local init command in operator docs. |
| Upstream connectivity or pacing failure after retry | Framework timeout, rate-limit, or service-unavailable code with source and reason | “Retry this request later.” Keep successful optional sections and batch items. |
| Validated upstream record lacks text | `status: "unavailable"` with available publications and official links | “Try a listed publication with text or consult the official publication.” |
| Upstream responds successfully with malformed data | `ServiceUnavailable`, reason `upstream_response_invalid` | “The source returned an unexpected response. Retry later.” |

## Tools

### brlaw_get_norm

**Description.** Get a federal norm, its official publications, available text versions, and related-act summary by Senado ID, URN, citation, or nickname.

| Input | Contract |
| --- | --- |
| `norm` | Required selector. Resolve against Senado detail. |
| `include_lexml` | Boolean, defaults to false. Only then fetch the exact URN ficha. |
| `lexml_doctrine_limit` | Positive integer, default 10, affects doctrine rows only. |
| `lexml_doctrine_offset` | Nonnegative integer, default 0, continues the doctrine list. |

Return `found: true`, the summary, `urn`, `url` for normas.leg.br, optional `observacao`, `indexacao` phrases and `classes`, official `publications`, `text_versions`, and `changes_summary` by direction and raw relation kind with counts and newest dated act per kind. Include `record_updated_at` for the Senado detail record, and `latest_related_act_date` for the graph. A record update timestamp does not track changes to the graph.

Each publication has `publication_id` (the record's `id`), `kind`, description, optional language, publisher, date, page, column, official publication URL, `has_text`, optional HTML URL, and `record_updated_at`. A known official compilation is distinct from a Planalto possibility. LexML, when requested, returns `available`, `not_found`, or `unavailable`. The available case includes the ficha URL, bill-of-origin chain when present, Câmara link when present, links, and doctrine rows with total and `next_offset` when more rows exist. Return title, author, responsibility, class, provision, edition/year and links for each doctrine row where reported.

### brlaw_get_text

**Description.** Read a norm's consolidated or original text, a listed publication, or selected articles and sections. Use the returned source and date when citing the result.

| Input | Contract |
| --- | --- |
| `norm` | Required selector. |
| `version` | `consolidated` by default or `as_published`. Exclusive with an explicit `publication_id`. |
| `publication_id` | ID from `brlaw_get_norm`. Verify it belongs to this norm. |
| `language` | `pt` by default, `en`, or `fr` when offered by the Senado. An explicit publication determines its own language. Reject an explicitly conflicting language. |
| `articles` | Nonempty list of article or provision addresses. Process the first 10, preserving order and listing remaining inputs. |
| `sections` | Nonempty list of outline IDs such as a Título, Capítulo, or Anexo. Exclusive with `articles`. |
| `include_superseded` | Boolean, default false. Planalto can mark struck wording in the returned Markdown. |

Return requested and served version and language, `source` (`senado_compilation`, `camara_compilation`, `planalto`, `as_published`, `translation`, or `publication` for explicit other kinds), URL, optional `publication_id`, source date and its basis, observed time, notices, and `acts_after_source` with act ID, date, name, and matching text-changing provisions. Use the DOU publication date for the original and the Senado publication record date for compilations/translations. For Planalto use a valid `Last-Modified` and label it as page metadata. If no comparable date exists, return a dated comparison state of `unknown` with the reason. Use DOU date for related acts when present, otherwise signed date, with a basis on each row. A same-day act does not prove it came after an undated-in-time version. The reported differences measure recorded acts after the named source date and do not establish legal effectiveness.

For Portuguese consolidation, try eligible `ATMVA`, then `ATMVACD`, then a confirmed Planalto mapping, then `PUB`. Prefer the newest dated usable record within one kind, breaking ties by ID. Preserve fallback reasons. Original specifically selects `PUB`. A missing translation or unusable explicit publication returns unavailable with alternatives, without changing the requested language or publication. Discover `ATMVATRA` language from `publicacao.dispositivo` (observed `[Inglês]` and `[Francês]`).

Return one of `whole` (all reformatted Markdown), `outline` (section IDs, headings, article ranges, estimated sizes), `selected` (per selection results), or `unavailable`. Offer the outline when whole text exceeds the documented whole-text threshold (24,000 characters at launch), with complete section IDs and stable IDs for otherwise ungrouped runs of blocks. IDs are tied to the served source version, so a stale ID prompts a new outline. An explicitly selected provision or section returns its complete text. A multi-hit address (for example in the Constitution and ADCT) lists qualified addresses rather than guessing. Selection statuses are `found`, `revoked` (identified revoking act and evidence), `not_found`, and `ambiguous`. For a missing provision, derive `revoked` only from a matching explicit revocation for a consolidated source, on or before its comparison date, without a later recorded conflicting change in that interval. Preserve visible revoked markers and amendments where the selected document actually shows them. Historical omissions alone carry no revocation claim.

### brlaw_get_changes

**Description.** Trace the later acts affecting a norm and the earlier norms it affected, including the affected provisions and recorded actions.

| Input | Contract |
| --- | --- |
| `norm` | Required selector. |
| `direction` | `changed_by` (default, `vides`), `changes` (`edivs`), or `both`. |
| `view` | `by_act` (default) or `by_article`. |
| `relation_kinds`, `actions`, `act_classes` | Optional lists of reference labels to match. With an action filter, return matching items and only their acts. |
| `date_from`, `date_to` | Inclusive related-act signature dates. |
| Paging | Shared paging contract. |

Each edge has direction, related act ID, name, date, sigla and class when established, official publication details if supplied, original relation label, note (including STF theses), and items with `address`, `senado_address`, original action, optional note, and `changes_text`. Preserve unknown labels and addresses. Resolve related siglas from already indexed IDs and recognized unambiguous Senado names where available. If an act cannot be classified within the request deadline, report the unclassified count and state whether the class filter could exclude unknown matches. The class vocabulary is law, complementary law, constitutional amendment, provisional measure, decree, decree-law, veto message, STF ruling, and other classified act. A known STF sigla (`ADI`, `ADCon`, `ADO`, `ADPF`) determines that class.

`by_act` pages edges, newest signed date first with stable tie-breaking by direction, act ID, and source order. `by_article` groups by norm ID and canonical address (the requested norm for `changed_by`, each earlier target for `changes`), orders by parsed provision hierarchy and stable ID, and retains act and item data. Include an explicit group for whole-norm edges and retain unparsed labels as distinct groups. A relation can cover the whole norm with no item array. Return its metadata rather than fabricating provisions.

The text-change flag follows the item action vocabulary in the reference tool: Alteração, Acréscimo, Revogação, Revogação de Parte do Texto, Renumeração, Encerramento de Vigência, and Declarado Não Recepcionado pela Constituição. Veto, Acréscimo Vetado, Ressalva, and constitutional interpretation do not qualify under this list.

### brlaw_search_norms

**Description.** Search Portuguese ementas and nicknames, or browse a signature year. Use exact citation lookup for a known law number.

| Input | Contract |
| --- | --- |
| `query` | Optional nonblank Portuguese text. Accent-insensitive token matching. Quote literal tokens before constructing FTS5 MATCH. |
| `types` | Optional list of siglas or parent siglas. Expand by reference parent code, preserving the originally requested filters. |
| `year_from`, `year_to` | Inclusive signature-year bounds. Either may be open on an initialized index. |
| `date_from`, `date_to` | Inclusive ISO signature dates. Exclusive with year bounds. |
| `number` | Optional normalized norm number. |
| `sort` | `relevance` by default when there is a query. Otherwise `newest` by date, or `oldest`. Tie-break by stable ID. |
| Paging | Shared paging contract. |

With no query and an unambiguous single-year window, read `lista.json?ano=…` live and apply the remaining filters locally. This works on first launch. Every other search path requires a completed mirror. Relevance uses FTS5 BM25 over ementa and nickname, with a higher weight for nickname. Return summaries, total and continuation, effective filters/order, coverage, and source provenance with observed time for live or index freshness for mirrored results. A valid zero result includes “Search in Portuguese, try the nickname, or broaden the type or date filters. For a known law number, use brlaw_lookup_citation.”

### brlaw_lookup_citation

**Description.** Resolve Portuguese legal citations, nicknames, and LexML URNs to Senado IDs, with provision addresses ready for brlaw_get_text.

| Input | Contract |
| --- | --- |
| `citations` | Nonempty list. Process up to 25 and return the remaining strings verbatim. |

For each item echo the original input and parsed type, number, year or date, sequence and optional provision when present. Return one of `found` (summary and provision), `ambiguous` (candidates), `outside_base` (non-federal LexML URN, metadata status, title, scope and links when found), `not_found` with reason, or `unavailable` with recovery. A parse miss defers to nickname lookup where the string has no citation structure. A syntactically recognized but invalid citation gets a per-item reason. Candidate sorting is deterministic. Use one fetch per distinct direct selector. Candidate matches from a warmed index still resolve to live detail when the result claims a definitive norm. Recheck the submitted selector against the live detail, including nickname matches, and fall back to an exact live selector if available after an indexed miss or a stale match. On a cold install, typed number and year use the typed detail endpoint. If the caller supplied a number and full date, use the year in that endpoint and match the full date against detail. Use the date-and-sequence form for unnumbered acts with an explicit sequence. Without a sequence, enumerate candidates for the exact date, using `lista.json?data=AAAAMMDD` or the complete year response with local type/date filtering. Sequence 0 is a real value. Typed numbers without a year can use the documented `lista` type/number filters only if candidate completeness is verified. Unverified completeness yields `unavailable` with guidance to supply a year, full date with sequence, or exact URN as applicable. An index-dependent nickname query returns unavailable unless resolved by a curated exact alias. Use curated verified aliases for LGPD, Código Penal, and the 1988 Constitution, and confirm them through normal live ID lookup.

### brlaw_list_reference

Return vocabularies with source codes, labels, IRIs, parent codes, instantiability, families, mapping to text versions, and actions that qualify as text-changing. Preserve duplicate and absent siglas in the reference data. Explain that legal citations use ADC for the STF action but Senado labels it `ADCon`; `ADC` and its children label Ato Declaratório in a Senado sigla filter. Include citation and provision grammar with examples, upstream sources and attribution, coverage and observed STF years, mirror status/readiness, last complete sweep, and reference snapshot provenance and date. Mark years beyond verified coverage as unknown and explain the exact-URN scope of LexML.

## Source boundaries and normalization

Senado uses JSON derived from XML. Parse each endpoint's named envelope, then normalize an absent, null, or empty-string collection to an empty list. Accept singleton objects and arrays at the documented element key. Missing or incorrect required envelopes, unexpected nonempty strings, malformed rows, and an invalid year response fail validation. In particular, a valid miss includes `ListaDocumento.documentos: ""`, as well as an omitted `documentos` key. Treat HTTP 404 as a miss only when the endpoint and response establish that it denotes an absent record. Reject HTML shell or gateway bodies in JSON paths.

| Endpoint | Normalized mapping |
| --- | --- |
| List | `ListaDocumento.documentos.documento[]`; `id`, `tipo`, `descricao`, `numero`, `sequencia`, `norma`, `normaNome`, `ementa`, `dataassinatura`, `anoassinatura`, `apelido`. Deduplicate identical rows by ID. A differing duplicate must have a tested deterministic resolution or fail validation rather than silently overwriting. The 2018 year sample had 1,118 rows, 1,083 distinct IDs, and included ADI, ADCon, and ADPF. The 1830 sample had 140 rows. |
| Detail | `DetalheDocumento.documentos.documento[]`; core metadata under `identificacao`. Extract the URN from `identificacao.urlDocumento` using URL parsing. Split `apelido` on comma boundaries, trim, and remove the first segment only when equal to `norma`. Index full aliases and parenthesized abbreviations. |
| Publication | `publicacoes.publicacao[]`; `id` identifies the publication, and `idBinario` identifies HTML. `temTexto: "S"` and a binary ID make a publication eligible for a text fetch. Keep `urlPubOficial`, display `dispositivo`, and the separate publication and record dates. The metadata MIME can describe DOCX or RTF while the portal returns HTML. |
| Edges and items | `vides.vide[]` uses `codnormaposterior`, `nomeNormaPosterior`; `edivs.ediv[]` uses `codnormaAnterior`, `nomeNormaAnterior`. `datAssinatura` is the related-act date, `datapub` its publication date, `comentario` the relation kind, `nota` the note. Each `itens.item[]` has its own `dispositivo`, `comentario`, and any note. `disps.disp[].refs.ref[]` supplies supplemental provision cross-references. Avoid counting the same edge again from these references. |
| References | `ListaTiposDocumento.TiposDocumento.TipoDocumento`, `ListaTiposAtoPublicacao.TiposAtoPublicacao.TipoDocumento`, `ListaTiposDeclaracao.TiposDeclaracao.TipoDeclaracao`, and `ListaTiposDeclaracaoDetalhe.TiposDeclaracaoDetalhe.TipoDeclaracaoDetalhe`. Build family relationships from `CodigoPai`; use codes, never a map keyed only by sigla or label. |

Send only OpenAPI list keys `tipo`, `numero`, `ano`, `data`, `seq`, `reedicao`, `ident`, and `complemento`; unknown keys are silently ignored upstream. Verify that each typed hit agrees with the requested identity. Normalize grouped numbers before path construction. Use exact API type codes for identifiers and conservative, tested aliases for human citations.

Keep the typed route's family input distinct from the response's concrete type. For example, the OpenAPI route documents `LEI`, while numbered detail identification uses `LEI-n`; check returned type family, number or sequence, and signed date or year. A state or municipal authority can route directly to exact LexML metadata. The STF tribunal authority in a Brazilian LexML URN routes to Senado exact-URN resolution even though it differs from `br:federal`. Match an exact URN against the URN parsed from the detail record.

### Citations and provisions

Parse `Lei nº 13.709, de 14 de agosto de 2018`, `Lei 13.709/2018`, `Lei 13709/18`, `DL 2.848/40`, `MP 869/2018`, `EC 95/2016`, `LC 101/2000`, and `ADI 6587`. For two-digit years, consider every matching century in the supported range through the current year and keep any distinct confirmed hits. For unnumbered acts, parse a complete signed date and optional sequence and preserve ambiguity when multiple acts share that date. For example, `LEI/18301216/0.json` returns Senado ID `572982`. Strip a trailing provision only if it parses. Examples of URN shapes include `urn:lex:br:federal:lei:2018-08-14;13709` and `urn:lex:br:supremo.tribunal.federal:acordao;adi:2020-12-17;6587`.

Use one structured provision parser for graph items, citations, and text anchors. It understands article ordinals, inserted suffixes (Art. 5º-A), caput, parágrafo único, numbered paragraphs, Roman or Senado Arabic incisos (including inserted suffixes), lettered alíneas, items, and Anexos. Accept equivalents such as `Art. 26, § 1, Inciso 2` and `Art. 26, § 1º, II`. Emit a human address, preserve the original Senado label, and key by the parsed components and section scope. Keep free-form labels verbatim when they cannot be parsed.

### Publication HTML and LexML

- Isolate the nested Office export within Senado's publication page before parsing. In the samples it begins with a nested `<html xmlns:o=…>` and body following the DOU notice. Use source-specific structure validation so outer portal chrome and error pages cannot become legislation. Original articles and groupings have Word role classes such as `Epigrafeparagrafo` and `RotulodeAgrupadorparagrafo`; compilation, Câmara, and translation exports need heading and legal-label recognition as well. Support English and French heading/article labels for the published translations. Preserve content order, headings, paragraphs, amendments, links, tables, and legal numbering. Skip script, CSS, portal chrome, and decorative emblems.
- Decode Planalto using declared charset with windows-1252 for verified legacy pages. Preserve annotations and block order. Ignore struck wording by default without discarding the remainder of its paragraph; with `include_superseded`, mark it explicitly. Preserve the Planalto DOU notice.
- Generate candidates under `/ccivil_03/` from the signature year and validated identity. Try known exact mappings first. For numbered modern law, provisional measure, and decree families, the verified pattern is `_ato{start}-{end}/{year}/{folder}/{prefix}{number}.htm` with four-year blocks and pairs `lei/l`, `mpv/mpv`, and `decreto/d`. Cover verified older layouts with `leis/l{number}.htm`, `leis/{year}/l{number}compilada.htm`, `leis/lcp/lcp{number}.htm`, `decreto-lei/del{number}.htm`, and `constituicao/emendas/emc/emc{number}.htm`. Pin exceptions such as `leis/l8078compilado.htm`, `decreto-lei/del2848compilado.htm`, and `constituicao/constituicao.htm`. The three modern examples are Lei 12.965/2014, MP 869/2018, and Decreto 9.847/2019. Older paths are conditional candidates, since the convention varies by act and era. Check the page's own epigraph against the requested type, number and signature date before serving. Continue on a verified miss or identity mismatch, recording transient source failures separately.
- Parse LexML's ficha using its semantic headings, links and `#doutrinaReferenciadaTable`. Preserve edition/year, all cited provision values, and links for each returned row. A confirmed ficha miss is distinct from a malformed page or 503. Treat source URLs as data. A LexML link does not authorize fetching another origin. The resolver uses exact URNs and the documented crawl delay. [LexML crawler policy](https://www.lexml.gov.br/robots.txt).

## Mirror and reference lifecycle

Use framework `defineMirror` for its sync runner, readiness, cursor, and lease lifecycle. Implement its `MirrorStore` and `SyncLeaseStore` contracts on the built-in `node:sqlite` `DatabaseSync` for Node and Bun. Keep one schema and query implementation without a separate native dependency. Open lazily with WAL and bounded busy timeout, migrate atomically, and fence every sync write by lease owner, generation, and expiry in the transaction that writes the records, coverage, dataset generation, and sync state. Cover lease expiry and stale-writer rejection in cross-process tests. Exercise the actual Node runtime launching the MCPB against FTS5, alongside the package's Node and Bun runtime floors.

Index ID, signed date, year, and type/number/year. Apply FTS5 to ementa and nicknames with diacritics removed. Store a normalized row plus SQLite scalar fields for indexed predicates. Keep alias lookup exact after accent/case folding. Bind every value in prepared queries. Query and count within the same read snapshot. A page token uses the dataset generation read from that snapshot.

- Init out of band, traversing the validated coverage floor through the current signing year using one unfiltered year request per year. Validate date and year for each row. Emit one page per year with normalized rows and a versioned cursor containing the run's planned bounds, the validated year and observation, and the next year. Pass partition context via the cursor because the framework lease commit receives only `SyncState`, records, and primary-key tombstones. A page commit with a validated-year cursor applies that year's rows and deletes absent IDs only when the stored row still belongs to that year. Treat an empty year as a records page so it advances coverage in the same transaction. State-only lease commits must leave rows and coverage intact. If a previously populated year unexpectedly reports empty, verify it independently before removing the year. A failed year leaves its cursor pending. There is no upstream updated-since checkpoint.
- Full-text search activates after the first full sweep completes. Refresh this year and the previous year daily, plus all years weekly to pick up historical corrections. Use one leased process, monotonic generation updates for applied pages, and persisted schedule intent with the cursor. Complete or resume an interrupted init before refreshing. During interrupted refreshes continue serving committed rows and distinguish the last complete sweep from individual partition observations. Only publish the verified floor, indexed year range, last successful sweep, and observed STF years from recorded coverage. No startup scan or rebuild.
- Use one configured persistent data directory, defaulting to a per-user application data path for stdio and an operator-mounted writable volume for HTTP. The npm and Docker packages include the compiled lifecycle entry point. Operators can run `npx --package @cyanheads/brazil-legislation-mcp-server brazil-legislation-mirror init` (also `refresh` and `verify`). MCPB and the CLI share that per-user index by default. Print progress to stderr, support interruption and resume, and include coverage in verify. Schedule HTTP refreshes once per process and use the store's sync lease across processes. Run writes in the lifecycle job if they affect request latency. Close connections and cancel scheduled work on teardown.
- Ship the four reference vocabularies as a dated validated bundle reachable as soon as the server initializes. A daily HTTP job refreshes them together through Senado and swaps the complete replacement atomically after validation. The CLI refresh also updates reference data for stdio users. Keep the last good reference snapshot on transient or schema failures and expose its fetch date and freshness. On first launch or without writable persistence, use the bundle. The supported tool/action mappings remain code-defined and covered by tests.

## Services and implementation seams

| Module | Interface and ownership |
| --- | --- |
| `src/services/senado/` | `listYear(year, signal): Promise<NormSummary[]>`, `listByNumber(type, number, signal)`, `detail(selector: DirectSelector, signal): Promise<NormRecord[]>`, `publication(normId, binaryId, signal): Promise<PublicationBody>`, `reference(signal): Promise<ReferenceSnapshot>`. Owns schema decoding and pacing, detail/HTML transport, source observations, and typed upstream errors. |
| `src/domain/citations/` | `parseCitation(value): CitationParse`, `parseProvision(value): ProvisionParse`, `formatProvision(address): string`, `resolve(selector, dependencies, signal): Promise<Resolution>`. Owns grammar, nickname resolution, and disambiguation. Direct selectors discriminate ID, URN, number/year, and dated sequence. |
| `src/domain/changes/` | `normalizeChanges(record): ChangeEdge[]`, `summarizeChanges(edges): ChangeSummary`, `changesAfter(edges, date): ActChange[]`. Owns graph semantics shared by three tools. |
| `src/services/text/` | `readText(record, request, signal): Promise<TextResult>`. Independent pure Senado/Planalto HTML parsers return `ParsedText` (ordered typed blocks with scoped provision addresses). Owns Planalto mapping, publication selection, selection and outline rendering. |
| `src/services/lexml/` | `ficha(urn, signal): Promise<FichaResult>`. Owns the resolver, pacing, and parsing. |
| `src/services/mirror/` | `status(): Promise<Coverage>`, `search(query, signal): Promise<SearchPage>`, `findCandidates(parsed, signal): Promise<NormSummary[]>`, `runSync(mode, signal): Promise<void>`. Owns lifecycle, persisted coverage, and SQL. |
| Tool definitions and app | Zod input/output, MCP annotations, orchestration, error mapping, and parity. The tool layer consumes the shared domain types. |

Use one process-wide pacer per source. Pace Senado below its documented 10 requests per second (start at 4/s, one sync request in flight) and cache successful metadata for its observed three-hour age. Conditional and refresh fetches honor applicable cache directives. When separate serving and sync processes share an upstream quota, size both pacers to stay below it together and stagger host jobs. LexML makes one request per five seconds across tool calls in a process. Keep optional LexML work under a short total deadline including queue time. Planalto limits concurrency to two with bounded fallback lookup. Use a descriptive User-Agent, `Mozilla/5.0 (compatible; brazil-legislation-mcp-server; +https://github.com/cyanheads/brazil-legislation-mcp-server)`. Honor Retry-After within an overall deadline, retry only transient idempotent fetch/read failures, and propagate caller cancellation. Build URLs from configured source constants and validated identifiers with an allowlist for any followed redirects. Runtime logs carry upstream classifications and timing without transferring source HTML or arbitrary user input.

## Configuration and identity

Use `BRLAW_DATA_DIR` for writable mirror and refreshed reference state. Framework transport settings handle stdio and HTTP. The deployment requires access to the named public sources. A local installation that cannot reach them reports upstream availability by source, while a previously completed mirror and bundled reference remain usable. SQLite confines index operations to Bun and Node.

Set `createApp()` name and title to `brazil-legislation-mcp-server`. Use `@cyanheads/brazil-legislation-mcp-server` for npm, install examples, README heading, and npm badge. Registry name is `io.github.cyanheads/brazil-legislation-mcp-server`. Use the bare name for display and machine identifiers, Docker, and MCPB.

## Server instructions

> Search Brazilian federal norms with Portuguese words or a nickname, or use brlaw_lookup_citation for a known citation or LexML URN. Pass a returned Senado ID to brlaw_get_norm, brlaw_get_text, or brlaw_get_changes. Get publication IDs from brlaw_get_norm and section IDs from the text outline. Text defaults to a consolidated Portuguese source when available. Check the returned source, date, and later recorded acts before relying on it. An official Diário Oficial da União publication takes precedence over a reformatted compilation. The index covers the Senado base, including a selective set of STF constitutional-review decisions. On a cold installation, direct lookup and single-year browsing use live Senado data. brlaw_list_reference lists supported types, citation grammar, and current coverage. Sources are Senado Federal, Câmara dos Deputados, Presidência da República, and LexML Brasil.

## Implementation and acceptance

1. Establish schema, reference bundle, direct transport and parsing. Verify the LGPD detail by ID and URN, the Código Penal by typed citation, an unnumbered 1830 act, and empty results.
2. Implement citation, graph, and HTML normalization independently against captured source fixtures and shared contracts. Verify LGPD Art. 26 § 1º II in both address dialects, the original LGPD publication versus Planalto, Câmara's Código Penal, Constitution compilation and translations, and ADI 6587's note. Cover ADCT collisions, revoked versus missing, nested HTML, struck wording, annotations, tables, and explicit publication identity.
3. Implement mirror and index, exercise first boot, interrupted init, retry, duplicate IDs, empty years, blocked store, failed refresh, moved or deleted IDs, year rollover, accents, pagination generation and Node/Bun package entry points. Use temporary databases and injected clocks/transports. Run a measured initial sweep and record the verified bounds and observed STF years.
4. Wire the six tools and check MCP schemas and parity. Verify nonempty, empty, ambiguous, partial, unavailable, and continuation cases through initialize, tools/list and tools/call. Smoke-test npm, portable MCPB's live and indexed paths, and Docker's lifecycle CLI. Verify the reference tool and exact ID lookup in the absence of an index.
