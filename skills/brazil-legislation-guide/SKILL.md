---
name: brazil-legislation-guide
description: Use with brlaw_* when identifying an ambiguous Brazilian legal citation, choosing text to quote, checking wording on a date, or tracing amendments to a provision.
license: Apache-2.0
metadata:
  author: "cyanheads"
  version: "1.5"
---

## Scope

Senado indexes a subset of STF constitutional-review rulings. For broader case-law research, go to the issuing court.

Use an exact LexML URN with `brlaw_lookup_citation`. State and municipal URNs (`urn:lex:br;…`) go straight to LexML. For a federal URN (`urn:lex:br:…`), a miss at both Senado and LexML returns `not_found`. On `outside_base` from text or history, pass the URN to `brlaw_get_norm` or `brlaw_lookup_citation` and check `lexml.status`. Use an `available` ficha for bibliographic research and follow its source links for text or history. If the record is `unavailable`, check the reason. A timeout or an identity check that failed leaves the citation unresolved.

## Identifiers

- Resolve a printed number as part of a citation, such as `Lei 13.709/2018`. An all-digit value in a norm selector means a Senado record ID.
- Use `brlaw_get_norm` to choose the publication by its kind, date, and text availability. Carry its `publication_id` into `brlaw_get_text`. For Lei 13.709/2018, the original publication is `27457354`. The text URL ends in the file ID `27457731`.

## Gates

- Resolve ambiguity before reading or quoting. `Código Civil` can refer to the 1916 or 2002 code. Use the date or full citation to pick the candidate. In `MP 2.200-1/2001` and `MP 2.200-2/2001`, preserve the suffix to distinguish the reissues.
- When the source gives a code and year, keep them together in the lookup. For example, `art. 1.015 do CPC/2015` selects the 2015 code. `LDB` selects Lei 9.394/1996. For the earlier education law keep `LDB/1971`. In an ementa search, quote a single word if the distinction between singular and plural matters.
- Check search coverage before reporting a miss. An empty ementa search says only that the terms failed to match the indexed summaries and nicknames under the selected filters. For type filters use the codes from `brlaw_list_reference`. For history filters use the Portuguese action and relation labels.
- When asked what a provision said on a date, start with `brlaw_get_text` using `{"norm":"LGPD","articles":["Art. 55-A, caput"],"as_of":"2022-08-01"}` as a pattern. Read the recorded interval and check `relation_notes` for commencement exceptions. If the source has no version history, omit `as_of` and try `include_superseded: true` for leads. A strike alone cannot date the wording.
- For a dated quotation, verify the edition actually served and the basis of its source date. A Senado compilation record update or Planalto modification date gives evidence about the source. Use the later acts as leads and check the Diário Oficial da União for the wording and legal effect on the requested date. Retrieval time cannot establish the compilation date. A top-level `norm_revocation` means Senado records the whole norm revoked permanently or by consolidation, even when the selected wording reads `found`; check its `date`, `date_basis` and `note`, and an `unknown` basis never places the revocation on a requested date. Its absence does not show the norm in force: provisional, conditional and partial revocations are not counted, so check `brlaw_get_changes` for those relations. If the served edition or its date cannot support the quotation, identify the edition you have and leave the dated wording unresolved.

## Workflows

- For an approving act such as the CLT decree, check `separate_texts` before quoting. Read the matching section to distinguish the decree from the code it approves. Keep `include_superseded` unchanged when following a section ID.
- For a provisional measure, check `measure_outcome` even when the text is available. On conversion, take the named law’s ID to `brlaw_get_norm` to check the successor.
- When quoting a translated or older article, inspect the selected provision's `later_changes`. Follow each act to its recorded address, particularly when it names an enclosing article. An empty array means no later provision-level item matched the resolved scope. Acts recorded against the whole norm, such as a revocation in full, never appear there: check `acts_after_source`, `norm_revocation` and `measure_outcome` before treating the wording as unchanged. Follow `acts_after_source.next_offset` with `acts_offset`. For changes to other articles, request the whole norm’s history. If a missing provision could belong to either CF or ADCT, specify the namespace before interpreting its history.

- To find what changed a provision, scope incoming `brlaw_get_changes` to the affected norm and provision. For LC 123/2006, compare `572878, Art. 2` with `572878, Anexo 2, Art. 2`. `Anexo II` matches `Anexo 2`. An inserted annex such as `IV-A` is distinct from `IV`. The same article number has separate histories in the main text and the annex. Follow any qualified selector in the notices to check the corresponding annex. Review the norm alone for whole-norm relations such as a revocation in full and for unplaced items such as `Inciso Único`.
- Senado catalogs the transitional provisions under their own record. Use `ADCT, Art. 10` for the transitional article and `579494, Art. 10` for the main Constitution. For the text of the transitional article, pass norm `604119` and article `ADCT, Art. 10`.
- To find what an act changed, start with outgoing history for the amending act as a whole. In the by-article view, read each address under its affected norm. Resolve each `acts` entry against `relations[entry.relation]` on the same page. A repeated act ID can have different notes or directions. Inspect the Portuguese action label to distinguish a revision of the wording from a change in placement or force.
