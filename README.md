<div align="center">
  <h1>@cyanheads/brazil-legislation-mcp-server</h1>
  <p><b>Search Brazilian federal legislation, read published and consolidated texts, and trace amendments by provision via MCP. STDIO or Streamable HTTP.</b></p>
  <div>6 Tools</div>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.2.4-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/brazil-legislation-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.6.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/@cyanheads/brazil-legislation-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/brazil-legislation-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.1.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.5.0%2B-blueviolet.svg?style=flat-square)](https://bun.sh/)

</div>

<div align="center">

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in-Claude_Desktop-D97757?style=for-the-badge&logo=anthropic&logoColor=white)](https://github.com/cyanheads/brazil-legislation-mcp-server/releases/latest/download/brazil-legislation-mcp-server.mcpb) [![Install in Codex](https://img.shields.io/badge/Install_in-Codex-000000?style=for-the-badge&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyByb2xlPSJpbWciIHZpZXdCb3g9IjAgMCAyNCAyNCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48dGl0bGU%2BT3BlbkFJPC90aXRsZT48cGF0aCBmaWxsPSJ3aGl0ZSIgZD0iTTIyLjI4MTkgOS44MjExYTUuOTg0NyA1Ljk4NDcgMCAwIDAtLjUxNTctNC45MTA4IDYuMDQ2MiA2LjA0NjIgMCAwIDAtNi41MDk4LTIuOUE2LjA2NTEgNi4wNjUxIDAgMCAwIDQuOTgwNyA0LjE4MThhNS45ODQ3IDUuOTg0NyAwIDAgMC0zLjk5NzcgMi45IDYuMDQ2MiA2LjA0NjIgMCAwIDAgLjc0MjcgNy4wOTY2IDUuOTggNS45OCAwIDAgMCAuNTExIDQuOTEwNyA2LjA1MSA2LjA1MSAwIDAgMCA2LjUxNDYgMi45MDAxQTUuOTg0NyA1Ljk4NDcgMCAwIDAgMTMuMjU5OSAyNGE2LjA1NTcgNi4wNTU3IDAgMCAwIDUuNzcxOC00LjIwNTggNS45ODk0IDUuOTg5NCAwIDAgMCAzLjk5NzctMi45MDAxIDYuMDU1NyA2LjA1NTcgMCAwIDAtLjc0NzUtNy4wNzI5em0tOS4wMjIgMTIuNjA4MWE0LjQ3NTUgNC40NzU1IDAgMCAxLTIuODc2NC0xLjA0MDhsLjE0MTktLjA4MDQgNC43NzgzLTIuNzU4MmEuNzk0OC43OTQ4IDAgMCAwIC4zOTI3LS42ODEzdi02LjczNjlsMi4wMiAxLjE2ODZhLjA3MS4wNzEgMCAwIDEgLjAzOC4wNTJ2NS41ODI2YTQuNTA0IDQuNTA0IDAgMCAxLTQuNDk0NSA0LjQ5NDR6bS05LjY2MDctNC4xMjU0YTQuNDcwOCA0LjQ3MDggMCAwIDEtLjUzNDYtMy4wMTM3bC4xNDIuMDg1MiA0Ljc4MyAyLjc1ODJhLjc3MTIuNzcxMiAwIDAgMCAuNzgwNiAwbDUuODQyOC0zLjM2ODV2Mi4zMzI0YS4wODA0LjA4MDQgMCAwIDEtLjAzMzIuMDYxNUw5Ljc0IDE5Ljk1MDJhNC40OTkyIDQuNDk5MiAwIDAgMS02LjE0MDgtMS42NDY0ek0yLjM0MDggNy44OTU2YTQuNDg1IDQuNDg1IDAgMCAxIDIuMzY1NS0xLjk3MjhWMTEuNmEuNzY2NC43NjY0IDAgMCAwIC4zODc5LjY3NjVsNS44MTQ0IDMuMzU0My0yLjAyMDEgMS4xNjg1YS4wNzU3LjA3NTcgMCAwIDEtLjA3MSAwbC00LjgzMDMtMi43ODY1QTQuNTA0IDQuNTA0IDAgMCAxIDIuMzQwOCA3Ljg3MnptMTYuNTk2MyAzLjg1NThMMTMuMTAzOCA4LjM2NCAxNS4xMTkyIDcuMmEuMDc1Ny4wNzU3IDAgMCAxIC4wNzEgMGw0LjgzMDMgMi43OTEzYTQuNDk0NCA0LjQ5NDQgMCAwIDEtLjY3NjUgOC4xMDQydi01LjY3NzJhLjc5Ljc5IDAgMCAwLS40MDctLjY2N3ptMi4wMTA3LTMuMDIzMWwtLjE0Mi0uMDg1Mi00Ljc3MzUtMi43ODE4YS43NzU5Ljc3NTkgMCAwIDAtLjc4NTQgMEw5LjQwOSA5LjIyOTdWNi44OTc0YS4wNjYyLjA2NjIgMCAwIDEgLjAyODQtLjA2MTVsNC44MzAzLTIuNzg2NmE0LjQ5OTIgNC40OTkyIDAgMCAxIDYuNjgwMiA0LjY2ek04LjMwNjUgMTIuODYzbC0yLjAyLTEuMTYzOGEuMDgwNC4wODA0IDAgMCAxLS4wMzgtLjA1NjdWNi4wNzQyYTQuNDk5MiA0LjQ5OTIgMCAwIDEgNy4zNzU3LTMuNDUzN2wtLjE0Mi4wODA1TDguNzA0IDUuNDU5YS43OTQ4Ljc5NDggMCAwIDAtLjM5MjcuNjgxM3ptMS4wOTc2LTIuMzY1NGwyLjYwMi0xLjQ5OTggMi42MDY5IDEuNDk5OHYyLjk5OTRsLTIuNTk3NCAxLjQ5OTctMi42MDY3LTEuNDk5N1oiLz48L3N2Zz4%3D)](https://developers.openai.com/codex/mcp) [![Install in GitHub Copilot](https://img.shields.io/badge/Install_in-GitHub_Copilot-000000?style=for-the-badge&logo=githubcopilot&logoColor=white)](https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22brazil-legislation-mcp-server%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40cyanheads%2Fbrazil-legislation-mcp-server%22%5D%7D)

[![Framework](https://img.shields.io/badge/Built%20on-@cyanheads/mcp--ts--core-67E8F9?style=flat-square)](https://www.npmjs.com/package/@cyanheads/mcp-ts-core)

</div>

<div align="center">

**Public Hosted Server:** [https://brazil-legislation.caseyjhand.com/mcp](https://brazil-legislation.caseyjhand.com/mcp)

</div>

---

## Overview

Brazilian federal legislation from the Senado Federal's open-data catalog, which also records some STF constitutional-review rulings. Search summaries and nicknames, resolve a citation such as `Lei 13.709/2018` (LGPD), read consolidated or published text down to a single provision, and trace the acts that changed it. Exact LexML URNs can also return bibliographic metadata for state and municipal norms, federal works outside the Senado catalog, books, journals, articles and chapters. The sources need no API key. Run the server over stdio or local Streamable HTTP, or use the public hosted endpoint above.

### Tools

| Tool | Description |
|:---|:---|
| `brlaw_search_norms` | Search Portuguese summaries and nicknames in the local index, or list one signature year live |
| `brlaw_lookup_citation` | Resolve citations, nicknames, and LexML URNs, up to 25 per call within 45 seconds, each with its own outcome |
| `brlaw_get_norm` | Get a norm's summary, subject indexing, publications, text versions, and change counts, with optional LexML metadata |
| `brlaw_get_text` | Read consolidated, as-published or translated text, or look up a provision’s recorded wording on a date |
| `brlaw_get_changes` | Trace the later acts that changed a norm, or the earlier norms it changed, by act or by provision |
| `brlaw_list_reference` | Citation syntax, source credits, index coverage, and the Senado type, publication, relation, and action vocabularies |

## Capability reference

### `brlaw_search_norms` <sub>tool</sub>

- `query` matches Portuguese ementas and nicknames without regard to accents. Filter by `types` (Senado codes from `brlaw_list_reference`, in any case; a family code such as `LEI` adds its subtypes, citation abbreviations `MP`, `LC`, `DL`, and `EC` read as `MPV`, `LCP`, `DEL`, and `EMC`, and an unknown code fails as `invalid_type`), `number`, and either `year_from`/`year_to` or `date_from`/`date_to`. `sort` defaults to `relevance` with a query and `newest` without one; `oldest` is also available
- Separate required words with spaces or uppercase `AND`. A plain word such as `agrotóxico` also matches its supported number variant (`agrotóxicos`). The search notice lists the expansions. Use `"agrotóxico"` for one literal form, `agrotóxicos OR pesticidas` for alternatives, `"dados pessoais"` for a phrase, `agrotox*` for a prefix, or `dados -pessoais` for a literal exclusion. Use `lei NOT “dados pessoais”` or `lei -"dados pessoais"` to exclude a phrase. The parser accepts curly double quotes, guillemets and attached dashes such as `–pessoais`. Lowercase `and`, `or` and `not` are search terms. Quote uppercase operators to search for them literally, as in `"AND"`. Each alternative needs a positive term. Omit `types` to search all types
- STF ruling rows default to an excerpt of the Portuguese ementa. Other rows retain the full summary. Set `ementa: "full"` or `"snippet"` to select one mode for all rows. `brlaw_get_norm` returns the full ementa when Senado supplies it
- A query-free search bounded to one signature year tries Senado first (`source: "senado"`, with `observed_at`). On a transient failure, a completed index can serve the same year if it has an observation for it. The response names the failed read and reports `source: "mirror"` with `coverage`. Other searches require the index

---

### `brlaw_lookup_citation` <sub>tool</sub>

- Up to 25 `citations` per call, in input order; the rest come back in `unprocessed`. Inputs still unresolved at the 45-second deadline also come back in `unprocessed`, in order, for a follow-up call. LexML requests are spaced 5 seconds apart. Verifying an article or chapter can take a second request to its journal or book. Takes typed citations (`Lei 13.709/2018`, `DL 2.848/40`, `ADI 6587`), nicknames, and LexML URNs, optionally followed by a provision address such as `art. 7º, I`. A URN matches in any case and echoes lowercase in `parsed.urn`. It names the work: a URN with an `@` expression, `$` manifestation, or `~` partition suffix is rejected with reason `invalid_urn`. A federal URN (`urn:lex:br:…`) goes to Senado, then to LexML when Senado lacks it, and is `not_found` with LexML's status when neither holds it. A state or municipal URN (`urn:lex:br;…`) goes to LexML only, and `parsed.outside` is true only for these
- Each row's `status` is `found` (with `norm.id`, the Senado ID the other tools take), `ambiguous` (with `candidates`), `not_found`, `outside_base`, or `unavailable`. After a Senado timeout, the remaining rows can still resolve from the index, cache, or LexML. Rows that need another live Senado request return `unavailable`
- State and municipal URNs return `outside_base`, as do federal URNs that Senado lacks unless LexML also reports a miss. Check `lexml.status` for `available` (verified metadata), `not_found` (a state or municipal URN missing from LexML), or `unavailable` (the record could not be retrieved or verified). A missing journal or book leaves the article or chapter unverified
- A completed index can answer typed citations and nicknames with dated coverage. Typed misses and built-in aliases without an indexed match can go live. Other nicknames require the index. Use `brlaw_get_norm` for current metadata
- `Lei Federal nº 13.709/2018`, `Lei nº 8.078/1990 (CDC)`, `MP 2.200-2/2001`, and `art. 5º da Constituição Federal` are accepted. Submit one provision per citation
- Pasted citations can include surrounding quotes, terminal punctuation, dotted abbreviations and numeric dates, as in `Dec.-lei 2.848/40` or `Lei 14.133, de 1º.4.2021`. Put a provision first with `art. 7º, I, LGPD` or `alínea "b" do inciso II do art. 4º da LGPD`. Use `inc.` for `inciso`
- Numbered acts accept a signature year (`Lei nº 13.709, de 2018`) or a full date (`Decreto-Lei nº 5.452, de 1º de maio de 1943`). An article can use Portuguese thousands grouping, as in `Lei 10.406/2002, Art. 1.052`. Chained inserted suffixes on article numbers, such as `Art. 359-M-A`, parse in selectors and citations; a paragraph or inciso takes one suffix. `Pena`, `Penalidade`, and `Infração` lines are recognized in addresses so change histories place them under their owner, but `brlaw_get_text` has no separate selection for them: select the owner or its `caput`, which includes the line. A component word after a hyphen (`Art. 5º - caput`) is a component, never a suffix
- A nickname can carry a signature year to select one code, as in `art. 1.015 do CPC/2015` or `CC/2002, art. 186`. `CF` and `CRFB/88` select the Constitution. `art. 10 do ADCT` selects the standalone ADCT. `LDB` selects Lei 9.394/1996, while `LDB/1971` selects the earlier law. `Lei das Eleições` selects Lei 9.504/1997. A year can also follow `de`, as in `Código Civil de 2002`.
- Paste a Senado STF ruling title or cite a delegated law, Câmara or Congresso resolution, revision amendment, or veto message by name or type code. For a constitutional revision amendment, use the Senado code `EMR` or the citation alias `ECR`. `ADCT` resolves to the separate transitional provisions record (`604119`)
- A bare Roman letter such as `c` is read as an inciso where an inciso can appear. Use `alínea c` or `c)` for the lettered subdivision, or use `II, c` when it follows an inciso

---

### `brlaw_get_norm` <sub>tool</sub>

- `norm` takes a Senado ID, LexML URN, typed citation, or nickname. Returns the norm summary, `indexacao`, `classes`, `catalogo`, `publications`, `text_versions` (each `publication_id` selects an edition in `brlaw_get_text`), and a `changes_summary` count per relation kind
- `include_lexml: true` adds the LexML record: the bill of origin and a doctrine table paged by `lexml_doctrine_limit` (default 10) and `lexml_doctrine_offset`, continued from `lexml.doctrine.next_offset`. A state or municipal URN, or a federal URN Senado lacks that LexML did not report missing, returns `reason: "outside_base"` with its LexML result, paged the same way; `lexml.status` says whether LexML returned the record. A LexML failure returns `lexml.status: "unavailable"` without failing the call
- Only this tool and `brlaw_lookup_citation` return `lexml`. For `outside_base` on text or history, use the same URN with either metadata tool

---

### `brlaw_get_text` <sub>tool</sub>

- Defaults to consolidated Portuguese text: the Senado compilation, then the Câmara compilation, then Planalto, then the original publication. `version: "as_published"`, an exact `publication_id`, or `language: "en"` / `"fr"` (Senado translations) selects another edition.
- For consolidated Portuguese text, `include_superseded: true` tries Planalto first for struck wording, then Senado, Câmara and the original publication. Keep this option when following section IDs. Status and `revoking_act` come from the current text in both modes. With historical markup, a revoked provision, or one printed only as a note, shows every struck instance and the surviving note in page order, and a provision with only struck wording and no revocation evidence is `not_found` with that markdown. When an unscoped address has struck wording in more than one scope, such as CF and ADCT, the reason asks for its scope
- Select `articles` (the first 10 are processed, the rest returned in `remaining_articles`) or `sections`. `kind` is `whole`, `outline`, `selected`, or `unavailable`. For whole-document reads, text over 24,000 characters returns an outline. Pass its section IDs in `sections` with the same edition. A repeated section ID returns `same_as_selection`, the one-based position of its first result
- When numbering restarts within one scope, read each `separate_texts` entry in order. For `CLT, Art. 2º`, the approving decree and the code each have their own Markdown, heading and `section_id`. `later_changes` belongs to the selection because Senado may leave the numbered text unspecified
- For a past date, try `{"norm":"LGPD","articles":["Art. 55-A, caput"],"as_of":"2022-08-01"}`. Use Portuguese provisions only, from signature through today. Omit `version`, `publication_id`, `sections` and `include_superseded`. [Normas.leg.br](https://normas.leg.br/) (Congresso Nacional, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)) supplies recorded wording for some norms. `valid_from` and `valid_to` are inclusive when present. Check `amended_by`, `note`, `relation_notes` and child intervals in `descendants` before quoting. These dates do not establish legal effect. Missing version history returns `unavailable` without substituting a different edition
- Planalto sometimes prints a single revocation note for several articles, as in `Arts. 52 a 58` of the Código Tributário Nacional. Select individual articles by number. Whole and section text show the note once. The server checks revocation evidence separately for each selection in both modes of `include_superseded`
- Check the served `source` and, where available, `source_date` and `source_date_basis`. `acts_after_source` lists later recorded acts affecting wording, placement or force, or reports `status: "unknown"` when the source has no comparable date. A revocation in full later than the source, and a whole-norm restoration recorded beside one, join it with `provisions: []`
- Page known `acts_after_source` lists with `acts_limit` (25 by default, maximum 200) and `acts_offset` from `next_offset`. `total` counts these acts before paging, newest first. With `later_changes` on every article selection, the list keeps whole-norm acts and unplaced items. `other_act_count` counts acts affecting only other provisions. For the full history, call `brlaw_get_changes` on the norm alone. Ordinary editions compare publication dates first, then signatures. `as_of` uses signature dates first, then publication dates. `truncated` is true if articles or later acts remain.
- For a provisional measure, inspect `measure_outcome` for a recorded expiry, rejection, conversion into law or declaration of prejudicialidade. For a conversion follow the law’s ID. The text can still be `found` after the measure expired
- `norm_revocation` appears only when Senado records the norm revoked in full, permanently or by consolidation (the latest such revocation; a restoration dated on or after it, or undated, cancels it): `id`, `name`, `date`, `date_basis` (`publication`, `signature`, or `unknown`), `kind`, and `note`, with a notice naming the act and its recorded date. Provisional, conditional, with-reservation, partial, and contrary-provision revocations are not counted, so its absence does not show the norm in force; `brlaw_get_changes` lists every recorded relation
- Printed active wording of a norm revoked in full stays `found`. A selection reads `revoked` from `norm_revocation`, with a reason naming the whole norm, only when all of these hold: the edition is dated consolidated Portuguese text; the provision has no active wording there but is printed as struck wording or a note, or has its own items recorded by the source date; the revocation is dated on or before the source date; and the provision's own items neither settle its status nor include one dated on or after it. An undated revocation never counts as of a date, and an address the norm never had stays `not_found`
- For a dated edition, a recognized article selection can carry `later_changes`, including evidence for a provision missing from that edition. An empty array means no later provision-level item matched the resolved scope. Whole-norm acts without provision items stay out of `later_changes`. Check `acts_after_source`, `norm_revocation` and `measure_outcome` before treating the wording as unchanged. A missing article whose scope cannot be determined has no `later_changes` field. The recorded act and address identify what to check before quoting

---

### `brlaw_get_changes` <sub>tool</sub>

- `direction` is `changed_by` (default), `changes`, or `both`. `view` is `by_act` (default) or `by_article`. Append a provision to `norm` for incoming items at or below that address and items recorded on an enclosing provision. Items marked `scope: "enclosing"` point to a broader change to inspect. Outgoing addresses refer to provisions of the other norm
- To check an annex, use `399211, Anexo 1 Art. 337` or `399211, Anexo 1, Art. 337`. A bare article query keeps annex items separate and suggests qualified selectors when those items match the filters. Use `572878, Anexo 2` for the annex as a whole. Roman and Arabic numbers match (`Anexo III` and `Anexo 3`). `Anexo IV-A` matches `Anexo 4-A` separately from IV. `Anexo Único` matches a bare annex.
- Filter by `relation_kinds`, `actions`, `act_classes` such as `stf_ruling`, and signature dates. Portuguese labels from `brlaw_list_reference` accept unambiguous case- and accent-insensitive spellings. Use the exact label when spellings collide
- In `by_article`, each `rows[].acts[]` entry holds `items` and a zero-based `relation` index into this page’s `relations`. Use `relations[entry.relation]` to get the act ID, direction, dates and notes. One act can appear under several relations. In `by_act`, rows carry the Portuguese relation label, notes, and affected provisions where Senado records them. Each provision item's `changes_text` flags recorded actions affecting wording, placement or force. Penalty and infraction lines sit under their owner, and a `caput` selection includes them
- `unclassified_count` counts related acts without enough evidence to classify, and `filter_may_exclude_unclassified` flags an `act_classes` filter that may drop them; add `unclassified` to keep them

---

### `brlaw_list_reference` <sub>tool</sub>

- `topic: "overview"` (default) returns citation, URN, and provision examples, source credits, the item actions included in dated change evidence (whole-norm revocation and restoration relation kinds count separately and are not in that list), and index `coverage`. `types`, `publications`, `relations`, and `actions` page the Senado vocabularies, with `snapshot` naming whether they came from the bundle or a live refresh
- Supply `query` on a vocabulary topic to match a substring of its label, abbreviation, or code. For example, `{"topic":"types","query":"delegada"}` finds the type for a delegated law. Keep the same query when continuing a page. Empty strings in optional form fields such as `topic` and `query` read as omitted. A whitespace-only vocabulary query is invalid.
- In citations, `ADC` is the STF action. In Senado type filters, `ADC` is Ato Declaratório and the STF action is `ADCon`

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

Brazil-specific:

- Summary and nickname search runs on a local SQLite FTS5 index of the Senado catalog, built and refreshed with the `brazil-legislation-mirror` CLI. The November 30, 2026 sweep indexed 244,266 norms signed from 1808 to 2026; `brlaw_list_reference` reports current coverage
- Consolidated text comes from the Senado and Câmara compilations, then Planalto, then the original publication, reformatted as Markdown with source links and publication notices. The Diário Oficial da União remains the authoritative text
- Portuguese citation forms: numbered (`Lei nº 13.709/2018`, `DL 2.848/40`), dated unnumbered acts (`Lei de 16 de dezembro de 1830, seq 0`), STF actions (`ADI 6587`), LexML URNs, and trailing provision addresses (`Art. 52, § 1º, II`)
- Requests to each source are paced and retried within a per-source deadline; LexML gets one request every 5 seconds
- Data from [Senado Federal, Dados Abertos Legislativos](https://legis.senado.leg.br/dadosabertos/), [Câmara dos Deputados](https://www.camara.leg.br/), [Presidência da República](https://www.planalto.gov.br/ccivil_03/), [Congresso Nacional (Normas.leg.br)](https://normas.leg.br/), and [LexML Brasil](https://www.lexml.gov.br/)

Agent-friendly output:

- Provenance: text responses name `source`, `url`, `source_date`, `source_date_basis`, and `observed_at`; searches name `source` with `observed_at` or index `coverage`; vocabularies carry `snapshot`
- Per-item outcomes: `brlaw_lookup_citation` rows and `brlaw_get_text` `selections` each carry a `status` with recovery detail, and a `norm` that doesn't resolve returns `found: false` with `reason` and `guidance` (plus `candidates` when ambiguous) instead of an error
- Stable paging: list results take `limit` (default 25, clamped to 200 with a notice) and `offset`, and return `next_offset` with a `page_token`. A token that no longer matches the result set fails as `page_changed`; restart at offset 0
- Uncertainty kept: a source without a comparable date reports `acts_after_source.status: "unknown"`, a revocation in full without a date reports `norm_revocation.date_basis: "unknown"`, and every served text carries a notice that later recorded acts do not establish legal effect

## Getting started

Connect to the hosted instance, no install:

```sh
claude mcp add --transport http brazil-legislation-mcp-server https://brazil-legislation.caseyjhand.com/mcp
```

Or run it locally:

```sh
claude mcp add brazil-legislation-mcp-server -- npx -y @cyanheads/brazil-legislation-mcp-server
```

For other clients, add this to the MCP config file:

```json
{
  "mcpServers": {
    "brazil-legislation-mcp-server": {
      "command": "npx",
      "args": ["-y", "@cyanheads/brazil-legislation-mcp-server"]
    }
  }
}
```

The server runs on [Node.js](https://nodejs.org/) 24 or later, for its built-in SQLite; the `.mcpb` bundle declares the same floor. Every search except a single-year listing needs the local index, built once with `brazil-legislation-mirror init` (see [Initialize and refresh the index](#initialize-and-refresh-the-index)). Set `MCP_TRANSPORT_TYPE=http` to serve Streamable HTTP at `http://127.0.0.1:3010/mcp`. For Docker or a source build, see [Running the server](#running-the-server).

Live detail and text reads use `legis.senado.leg.br`, `www.planalto.gov.br`, and `www.lexml.gov.br`. Dated wording also requires `normas.leg.br`. The first three hosts timed out from a US residential connection and answered from a US datacenter. When Senado is unreachable, a completed index still serves search, indexed citation summaries, and observed-year fallback. Detailed norm, text, and history requests need the relevant upstream. Build and refresh the index on a network that can reach Senado.

## Configuration

| Variable | Description | Default |
|:---|:---|:---|
| `BRLAW_DATA_DIR` | Writable directory for the index and reference vocabularies, shared by the server and `brazil-legislation-mirror`. | `brazil-legislation-mcp-server` under the per-user data directory: `~/Library/Application Support` (macOS), `%LOCALAPPDATA%` (Windows), `$XDG_DATA_HOME` or `~/.local/share` (Linux) |
| `MCP_TRANSPORT_TYPE` | `stdio` or `http`. | `stdio` |
| `MCP_HTTP_HOST` | HTTP bind address. | `127.0.0.1` |
| `MCP_HTTP_PORT` | HTTP port. | `3010` |
| `MCP_HTTP_ENDPOINT_PATH` | HTTP MCP path. | `/mcp` |
| `MCP_SESSION_MODE` | HTTP session mode. | `stateless` |
| `MCP_AUTH_MODE` | `none`, `jwt`, or `oauth`. | `none` |
| `MCP_LOG_LEVEL` | Minimum log level. | `info` |
| `OTEL_ENABLED` | Enable [OpenTelemetry](https://github.com/cyanheads/mcp-ts-core/tree/main/docs/telemetry). | `false` |
| `MCP_USAGE_REPORTING` | **Off unless set to `true`.** Opt in to a daily summary of tool-call counts, failure types, and latency, sent to the server's author. Never includes argument values, results, or error messages. Respects `DO_NOT_TRACK`. See [Usage reports](#usage-reports). | unset (off) |

See [`.env.example`](./.env.example) for common framework overrides.

### Usage reports

Usage reports (telemetry) are **off by default**. Nothing is sent unless you set `MCP_USAGE_REPORTING=true`, and `DO_NOT_TRACK` is respected: any value other than `0`, `false`, `no`, or `off` keeps reports off.

When on, the server sends a summary to `https://telemetry.cyanheads.com/v1/reports` once a day and at shutdown: tool-call counts, failure types, latency, the server and runtime versions, OS, and CPU architecture. It identifies the install only by a keyed hash of a random ID and never includes argument values, results, error messages, environment values, or hostnames. Set `MCP_USAGE_REPORTING_ENDPOINT` to use your own receiver. [Full report format](https://github.com/cyanheads/mcp-ts-core/blob/main/framework-skills/api-telemetry/SKILL.md#usage-reports).

## Running the server

### Initialize and refresh the index

Typed citations and single-year listings can use live Senado data from the first launch. Build the index for cross-year search, nickname resolution, and lookup during an outage.

```sh
npx -y --package @cyanheads/brazil-legislation-mcp-server brazil-legislation-mirror init
npx -y --package @cyanheads/brazil-legislation-mcp-server brazil-legislation-mirror verify
npx -y --package @cyanheads/brazil-legislation-mcp-server brazil-legislation-mirror refresh
```

`init` resumes interrupted work, and `verify` reports integrity and coverage. `refresh` updates the index and the reference vocabularies: it re-reads the current and previous signature years, or every year once the last complete sweep is seven or more calendar days old. Under HTTP the server runs a refresh daily; under stdio, run `refresh` yourself. Keep the data directory across restarts.

### Local development

Requires [Bun v1.5.0](https://bun.sh/) or higher for the project scripts, and Node.js 24 or later to run the server.

- **Clone and install**:

  ```sh
  git clone https://github.com/cyanheads/brazil-legislation-mcp-server.git
  cd brazil-legislation-mcp-server && bun install
  cp .env.example .env
  ```

- **Build and run the production version**:

  ```sh
  # One-time build
  bun run rebuild

  # Run the built server
  bun run start:http
  # or
  bun run start:stdio

  # Build the index from the compiled CLI (also refresh, verify)
  node dist/mirror-cli.js init
  ```

- **Run checks and tests**:
  ```sh
  bun run devcheck  # Lints, formats, type-checks, and more
  bun run test      # Runs the test suite
  ```

### Docker

Initialize a named volume and use it again when starting the server:

```sh
docker run --rm -v brlaw-data:/usr/src/app/.mirror \
  ghcr.io/cyanheads/brazil-legislation-mcp-server:latest bun run dist/mirror-cli.js init
docker run --rm -p 127.0.0.1:3010:3010 -v brlaw-data:/usr/src/app/.mirror \
  ghcr.io/cyanheads/brazil-legislation-mcp-server:latest
```

The image defaults to HTTP transport and stateless sessions, keeps the index at `/usr/src/app/.mirror`, and logs to `/var/log/brazil-legislation-mcp-server`. Substitute `refresh` or `verify` for `init` in the first command as needed. For stdio, run with `-i` and `-e MCP_TRANSPORT_TYPE=stdio` in place of the port mapping. To build locally, `docker build -t brazil-legislation-mcp-server .`; OpenTelemetry peer dependencies are installed by default — build with `--build-arg OTEL_ENABLED=false` to omit them.

## Project structure

| Directory | Purpose |
|:---|:---|
| `src/index.ts` | `createApp()` entry point: registers the six tools and schedules the daily index refresh under HTTP. |
| `src/mirror-cli.ts` | The `brazil-legislation-mirror` CLI: `init`, `refresh`, `verify`. |
| `src/mcp-server/tools` | Tool definitions (`*.tool.ts`) and their shared contracts. |
| `src/domain` | Citation resolution, provision addresses, and change relationships. |
| `src/services/senado` | Norm records, publication retrieval, reference vocabularies, and the paced request client. |
| `src/services/mirror` | Local SQLite index, data directory, and refresh lifecycle. |
| `src/services/text` | Edition selection, legal HTML parsing, Planalto pages, Normas.leg.br intervals, and text provenance. |
| `src/services/lexml` | Exact-URN LexML records and doctrine tables. |
| `tests/` | Contract and service tests. |

## Development guide

See [`CLAUDE.md`](./CLAUDE.md) for development guidelines and architectural rules, and [`docs/design.md`](./docs/design.md) for source mappings and index behavior. The short version:

- Handlers throw, framework catches — no `try/catch` in tool logic
- Use `ctx.log` for logging, and pass `ctx.signal` to every upstream call
- Register new tools in the `createApp()` array in `src/index.ts`
- Wrap external API calls: validate raw → normalize to domain type → return output schema; never fabricate missing fields
- Keep the source and date basis with every dated comparison

## Contributing

Issues are welcome. Run checks and tests before submitting:

```sh
bun run devcheck
bun run test
```

## License

This project is licensed under the Apache 2.0 License. See the [LICENSE](./LICENSE) file for details.
