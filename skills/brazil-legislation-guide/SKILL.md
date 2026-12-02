---
name: brazil-legislation-guide
description: Use with brlaw_* when identifying an ambiguous Brazilian legal citation, choosing text to quote, checking wording on a date, or tracing amendments to a provision.
license: Apache-2.0
metadata:
  author: "cyanheads"
  version: "1.2"
---

## Scope

Senado indexes a subset of STF constitutional-review rulings. For broader case-law research, go to the issuing court. If you have an exact state or municipal LexML URN, use it with `brlaw_lookup_citation` for the ficha. A ficha outside the federal base supports bibliographic research. Follow its source links for text or history.

## Identifiers

- Resolve a printed number as part of a citation, such as `Lei 13.709/2018`. An all-digit value in a norm selector means a Senado record ID.
- Use `brlaw_get_norm` to choose the publication by its kind, date, and text availability. Carry its `publication_id` into `brlaw_get_text`. For Lei 13.709/2018, the original publication is `27457354`. The text URL ends in the file ID `27457731`.

## Gates

- Resolve ambiguity before reading or quoting. `Código Civil` can refer to the 1916 or 2002 code. Use the date or full citation to pick the candidate. In `MP 2.200-1/2001` and `MP 2.200-2/2001`, preserve the suffix to distinguish the reissues.
- When the source gives a code and year, keep them together in the lookup. For example, `art. 1.015 do CPC/2015` selects the 2015 code. In an ementa search, quote a single word if the distinction between singular and plural matters.
- Check search coverage before reporting a miss. An empty ementa search says only that the terms failed to match the indexed summaries and nicknames under the selected filters. For type filters use the codes from `brlaw_list_reference`. For history filters use the Portuguese action and relation labels.
- For a dated quotation, verify the edition actually served and the basis of its source date. A Senado compilation record update or Planalto modification date gives evidence about the source. Use the later acts as leads and check the Diário Oficial da União for the wording and legal effect on the requested date. Retrieval time cannot establish the compilation date. If the served edition or its date cannot support the quotation, identify the edition you have and leave the dated wording unresolved.

## Workflows

- When quoting a translated or older article, inspect the selected provision's `later_changes`. Follow each act to its recorded address, particularly when it names an enclosing article. An empty array means the comparison found no later item in the resolved scope. If a missing provision could belong to either CF or ADCT, specify the namespace before interpreting its history.

- To find what changed a provision, scope incoming `brlaw_get_changes` to the affected norm and provision. Review the norm alone for whole-norm relations and unplaced items omitted from the scoped result. Senado catalogs the transitional provisions under their own record. Use `ADCT, Art. 10` for the transitional article and `579494, Art. 10` for the main Constitution. For the text of the transitional article, pass norm `604119` and article `ADCT, Art. 10`.
- To find what an act changed, start with outgoing history for the amending act as a whole. In the by-article view, read each address under its affected norm. The address belongs to that norm. Inspect the Portuguese action label to distinguish a revision of the wording from a change in placement or force.
