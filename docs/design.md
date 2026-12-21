# brazil-legislation-mcp-server design

## Scope and sources

The server exposes six read-only MCP tools for federal norms and the selective set of STF constitutional-review decisions indexed by Senado. Exact LexML URNs for state and municipal norms, and for federal norms Senado lacks, can resolve to bibliographic metadata. Users researching decisions outside this scope should go to the issuing court.

| Source | Role |
| --- | --- |
| [Senado Federal Dados Abertos](https://legis.senado.leg.br/dadosabertos/v3/api-docs) | `lista.json` provides browsing partitions and numbered candidates. ID, typed citation and URN endpoints confirm detail records. The document, publication, relation and action vocabularies supply labels and type hierarchy. |
| [Senado publication portal](https://legis.senado.leg.br/norma/27457334/publicacao/27457731) | Provides original publications, republications, rectifications, compilations and translations when an HTML file is available. Câmara dos Deputados compilations are identified by their own publication kind. |
| [Presidência da República](https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2018/lei/l13709.htm) | Planalto compilations are candidates only after the page identifies the requested norm. |
| [LexML Brasil](https://www.lexml.gov.br/) | Exact-URN ficha metadata, including an originating bill, links and doctrine where present. |

Public source calls use GET without credentials. Senado JSON is derived from XML. Decode each named envelope before normalization. Its collections can be absent, null, empty, singleton or arrays. Malformed upstream data and source failures are distinct from a verified miss. Retain Portuguese labels, string identifiers, official links and available dates. A normalized result is serialized in both `content[]` and `structuredContent`.

## Tool contracts

| Tool | Contract |
| --- | --- |
| `brlaw_get_norm` | Resolve `norm` and return the Senado record, publication IDs, text versions and summarized changes. `include_lexml` opts into a ficha lookup with separately paged doctrine rows. An outside-base URN returns only its LexML result, a ficha paged the same way when LexML has one. |
| `brlaw_get_text` | Resolve an original, compilation, translation or exact publication. Return whole Markdown, a version-bound outline, the selected text, or unavailable with alternatives. Every result carries `norm_revocation` when Senado records the norm revoked in full. |
| `brlaw_get_changes` | Project `changed_by` and `changes` edges by act or by provision. Keep whole-norm relations and unparsed labels on unscoped calls. Scope incoming items by their recorded provision hierarchy. Outgoing edges identify provisions on the other norm. The reference tool lists the explicit source item actions counted as evidence of changes to text, placement or force. Whole-norm revocation and restoration relation kinds are counted separately and are not in that list. |
| `brlaw_search_norms` | Search ementas and nicknames with SQLite FTS5 or fetch a live signature-year list when no text query is supplied and both bounds identify one year. An observed year in a completed index provides the fallback after a transient live failure. Compile terms, phrases, alternatives, exclusions and prefixes for FTS5. Project excerpts after page selection to preserve ordering across display modes. Expand types from the Senado hierarchy and echo the effective filters. Type codes match in any case, citation abbreviations with one reading (`MP`, `LC`, `DL`, `EC`) map to their codes with a notice, and an unknown type is rejected as `invalid_type` rather than returning an empty page. |
| `brlaw_lookup_citation` | Resolve the first 25 submissions in order within one 45-second call deadline. Return `found`, `ambiguous`, `not_found`, `outside_base` or `unavailable` per item, and list excess inputs and those the deadline left unresolved in `unprocessed`. A selector Senado rejects, such as a year before 1000, is `not_found` with its reason for that item alone. A URN is matched in any case and echoed in lowercase. It names the work, so an `@` expression, `$` manifestation or `~` partition suffix is `invalid_urn`. A federal URN (`urn:lex:br:`) goes to Senado, then to LexML when Senado lacks it; a state or municipal URN (`urn:lex:br;`) goes to LexML only. `outside_base` carries the LexML result: a ficha when `lexml.status` is `available`, otherwise `unavailable` or, for a state or municipal URN, `not_found`. A federal URN LexML answers as missing is `not_found` with the LexML status. `parsed.outside` marks only `urn:lex:br;` URNs. |
| `brlaw_list_reference` | Give source coverage and citation examples or page through the four vocabulary topics. Filter the selected snapshot before pagination and bind filtered continuations to the normalized query. Include observation time and whether the vocabulary snapshot is bundled or live. |

When a record supplies one or more `Nome Uniforme` values, one must match the requested URN exactly. For Rede Virtual de Bibliotecas records without this field, check the type and publication year. A book or journal must link to the exact edition URN. For an article or chapter, check the first journal or book listed for that year. Its verified edition must link back to the full article or chapter URN with the matching title, including any subtitle in the contents. Catalog numbers alone lose part of the identifier. This single parent lookup shares the original deadline and LexML request spacing. Direct lookups take priority over a pending parent check. A missing parent or an expired check leaves the child unverified (`unavailable`).

In `norm`, an all-digit value is a Senado ID. In a citation batch, a bare number needs more context. Typed citations identify a number and year, or a signature date and sequence for unnumbered acts. A sequence of zero is meaningful. A nickname matches a whole apelido, with or without its trailing parenthetical year or abbreviation, so `Marco Civil da Internet` finds `Marco Civil da Internet (2014)` and `Código Civil` returns both civil codes as candidates. Batch lookup uses a completed index for summaries and returns its coverage. Current metadata, text, and change history still require live detail. The reissue number in an MP title distinguishes siblings sharing a number and signature year. A batch stops dispatching live Senado reads after its first timeout so independent rows can finish.

Use a shared parser for article ordinals, chained inserted suffixes on article numbers (`Art. 359-M-A`), paragraphs, incisos, alíneas, items, penalty and infraction lines, and sections. A paragraph or inciso takes one suffix. A component word after a hyphen is a component, never a suffix. Penalty and infraction lines are address components for change histories; printed text carries them unlabeled within their owner, so text selection reads the owner or its `caput`. An article number printed across spaces in Planalto text (`Art. 5   7.`) reads as one number, and an article's text stops at its own suffixed successors. Normalized addresses retain the scope when two provisions share a number, as with the Constitution and ADCT. Keep the original Senado address even when normalization succeeds.

A slash year narrows nickname candidates by signature year after an exact nickname lookup. Scoped history includes changes placed on enclosing provisions and identifies that broader placement so a researcher can check which wording was affected.

Senado prints annex labels with or without a separator. `Anexo 1 Art. 337` and `Anexo 1, Art. 337` identify the same provision. Keep the annex in the normalized address so its history and dated evidence stay separate from the main article. For bare article queries, suggest qualified selectors only for corresponding annex items that pass the filters.

Paged search, changes and vocabulary responses use a limit of 25 by default, capped at 200. Continue with `next_offset`. The optional `page_token` binds the effective query and source state so a changed result set signals `page_changed` instead of silently continuing against a different snapshot.

## Editions and evidence

Portuguese consolidation tries Senado `ATMVA`, Câmara `ATMVACD`, verified Planalto, then the original `PUB`. Translations use the available Senado `ATMVATRA` language. Explicit publication IDs select a record on the requested norm and determine the language unless the request explicitly conflicts. An unavailable explicit publication or translation returns alternatives.

Historical Planalto decrees, laws and provisional measures use family- and year-specific paths. A verified epigraph must match the act's type, number, date and any MP reissue before the server serves its text.

Planalto can print consecutive provisions in one paragraph or a single note covering an inclusive range of articles. Each provision keeps its own notes and links. A range shares its printed wording across selections and appears once in the whole text or section. A shared note alone cannot establish revocation for any member.

Parse the legislative body and preserve visible publisher notices, content order, headings, annotations, links and tables. Planalto's historical struck wording is opt-in through `include_superseded`. Whole Markdown over 24,000 characters returns an outline. Section IDs are tied to the served edition. Explicit section and article selections request complete text, with at most ten article addresses processed per call. Section selections preserve request order and repeat IDs use `same_as_selection` to reference the one-based position of the first result in `selections`. Ambiguous provision addresses return candidates. A revocation inferred for a missing provision requires qualifying recorded evidence and a comparable source date. Provision status and `revoking_act` come from the current text in both modes. With `include_superseded`, a revoked provision, or one printed only as a note, shows every struck instance and the surviving note in page order, so its markdown does not depend on Senado's evidence. A provision with only struck wording and no revocation evidence is `not_found` with that markdown, read from the one scope that prints it; struck wording in more than one scope leaves an unscoped address without markdown and asks for its scope. A revoked label followed by a publisher note is read as note-only.

The provenance fields identify the served source, edition, language and retrieval observation. A source date can be an official publication date, a Senado publication record date, or Planalto's HTTP `Last-Modified` where available. An unknown compilation date means unknown freshness. Later recorded acts are compared by publication date or, when absent, signed date. Those comparisons document source evidence. Consult the Diário Oficial da União for authoritative text and legal effect.

A revocation of the whole norm is `norm_revocation`: the latest permanent or consolidation revocation in full, cancelled by a restoration dated on or after it or undated, with `date_basis` naming the recorded date and `unknown` for an undated act, which never counts as of a date. Provisional, conditional, with-reservation, partial and contrary-provision revocations are not counted, so its absence does not show the norm in force. Every result carrying it adds a notice naming the act and its recorded date. A revocation in full later than the source joins the later acts with no provisions, and a restoration recorded beside it is listed too; neither reaches `later_changes`, which come from provision items. Printed active wording stays found. A selected provision reads revoked from the whole-norm act, with a reason saying so, only in a dated consolidated Portuguese edition, when the provision lacks active wording but is printed as struck wording or a note or has its own items recorded by the source date, the revocation is dated on or before the source date, and its own items neither settle its status nor include one dated on or after that revocation. An address the norm never had stays not found.

Scoped histories place penalty and infraction lines under their owner and its caput selection. Dated article selections draw their later changes from the same items as the norm-wide comparison. An enclosing item keeps its recorded address. A later addition can supply evidence even when its provision is absent from the served edition.

## Mirror and reference lifecycle

The index uses native SQLite on Node.js 24+ and Bun, with FTS5 for Portuguese summaries and nicknames. The server, mirror CLI and stdio bundle share a per-user data directory by default. `BRLAW_DATA_DIR` selects another location, and Docker points it at `/usr/src/app/.mirror`.

Search expands supported Portuguese singular/plural pairs at query time. Keeping the expansion in the query preserves the existing index and its literal phrase, prefix and exclusion operators. A valid continuation issued for the earlier literal search finishes against that same expression and ranking.

- `init` requests one unfiltered partition per signature year from 1808 through the current signing year. The November 30, 2026 sweep committed 244,266 unique IDs across 1808–2026.
- The cursor records the planned bounds and next pending partition. Each completed partition validates row years, reconciles rows by Senado ID, and records coverage in the same fenced transaction. Confirm an unexpectedly empty previously populated year with a second unconditional observation before deleting its rows.
- A complete initial sweep enables mirror search. `refresh` normally covers the current and previous signing years. Once seven calendar days have elapsed since the last full sweep, it covers all years. Failed refreshes leave committed pages available. Readiness, partition coverage and the last complete sweep describe separate aspects of index state.
- HTTP runs daily refresh out of process under a SQLite-backed sync lease. Stdio operators call the same `refresh` command manually. `verify` reports database integrity and coverage. These commands ship in `dist/mirror-cli.js` and are exposed by the npm bin `brazil-legislation-mirror`.
- The four reference vocabularies are shipped as one validated snapshot. Refresh validates all four before publishing a newer observation in a single SQLite write to `reference.sqlite`. Upgraded installs can read their existing `reference.json` until the first newer snapshot is published. The server keeps the last readable snapshot and uses the bundled copy when local snapshots are unavailable on startup.

The distinction between live detail and cached discovery lets exact citations work on cold start while keeping corpus-wide browsing local. Dated observations and coverage accompany mirrored data so a complete historical sweep does not imply every current change is indexed.

## Implementation

| Module | Ownership |
| --- | --- |
| `src/services/senado/` | Fixed upstream endpoints, request pacing, envelope validation, records and vocabulary data. |
| `src/domain/citations/` | Citation syntax, provision addresses and resolution. |
| `src/domain/changes/` | Change graph projection and dated evidence used by metadata and text tools. |
| `src/services/text/` | Version selection, source validation, legal Markdown and provenance. |
| `src/services/lexml/` | Exact-URN ficha fetch, pacing and parsing. |
| `src/services/mirror/` | Schema, persistent index, cursor, leases, references and scheduled refresh. |
| `src/mcp-server/tools/` | Read-only tools, input validation, output contracts and formatting. |

The runtime exposes stdio and local Streamable HTTP. The MCPB host must launch `node dist/index.js` with Node.js 24 or later. The bundle relies on native SQLite and keeps the data directory outside the archive.

Use the canonical package name `@cyanheads/brazil-legislation-mcp-server` for npm installs. The registry name is `io.github.cyanheads/brazil-legislation-mcp-server`. The app name, executable, Docker image name and MCPB filename use the bare name.
