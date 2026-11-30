/** @file src/services/senado/types.ts — Normalized Senado metadata contracts. */
import { z } from 'zod';

const id = z.string().regex(/^\d+$/u);
const date = z.iso.date();

export const normSummarySchema = z
  .object({
    id: id.describe('Senado norm ID for retrieving the record, text or changes.'),
    type: z.string().min(1).optional().describe('Senado type code, when recorded.'),
    type_name: z.string().min(1).describe('Portuguese name of the norm type.'),
    number: id.optional().describe('Norm number as digits, absent for unnumbered acts.'),
    sequence: id.optional().describe('Sequence distinguishing same-date acts, when recorded.'),
    date_signed: date.describe('Signature date in YYYY-MM-DD form.'),
    name: z.string().min(1).describe('Portuguese title in the Senado record.'),
    ementa: z.string().optional().describe('Official Portuguese summary, when available.'),
    nicknames: z.array(z.string().min(1)).describe('Portuguese apelidos recorded for the norm.'),
    stf_ruling: z.boolean().describe('Whether Senado identifies the record as an STF ruling.'),
  })
  .describe('Summary of a federal norm or an STF ruling indexed by Senado.');

export type NormSummary = z.infer<typeof normSummarySchema>;

export type DirectSelector =
  | { kind: 'id'; id: string }
  | { kind: 'urn'; urn: string }
  | { kind: 'number'; type: string; number: string; year: number }
  | { kind: 'date'; type: string; date: string; sequence?: string };

export type Publication = {
  publication_id: string;
  binary_id?: string;
  kind: string;
  description: string;
  language?: 'en' | 'fr';
  publisher?: string;
  publisher_code?: string;
  date?: string;
  page?: string;
  column?: string;
  official_url?: string;
  has_text: boolean;
  html_url?: string;
  record_updated_at?: string;
  mime?: string;
};

export type RelationItem = {
  dispositivo: string;
  source_address?: string;
  action: string;
  note?: string;
};

export type RawRelation = {
  direction: 'changed_by' | 'changes';
  act_id: string;
  act_name: string;
  date_signed?: string;
  date_published?: string;
  kind: string;
  note?: string;
  publication?: {
    id?: string;
    kind_code?: string;
    name?: string;
    page?: string;
    column?: string;
    official_url?: string;
  };
  complementary_act?: { id: string; name?: string };
  items: RelationItem[];
};

export type ProvisionReference = {
  provision_id: string;
  dispositivo: string;
  act_id: string;
  act_name: string;
  action: string;
  note?: string;
};

export type NormRecord = NormSummary & {
  urn?: string;
  url?: string;
  observacao?: string;
  indexacao: string[];
  classes: string[];
  catalogo: string[];
  record_updated_at?: string;
  publications: Publication[];
  relations: RawRelation[];
  provision_references: ProvisionReference[];
  observed_at: string;
};

export type PublicationBody = { html: string; url: string; observed_at: string };
