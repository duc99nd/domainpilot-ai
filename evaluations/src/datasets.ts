import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { ChatActionSchema, DOMAIN_IDS, LocaleSchema, type DomainId } from '@careguide/shared';

const datasetPath = (name: string) =>
  fileURLToPath(new URL(`../datasets/${name}`, import.meta.url));

export const RetrievalCaseSchema = z.object({
  id: z.string(),
  language: LocaleSchema,
  category: z.string(),
  query: z.string().min(2),
  /** Relevant document stems; empty means the question is unanswerable from the corpus. */
  relevant: z.array(z.string()),
  /** For unanswerable cases: words an answer would need, absent from every document. */
  absentTerms: z.array(z.string()).optional(),
});
export type RetrievalCase = z.infer<typeof RetrievalCaseSchema>;

const TurnSchema = z.union([
  z.object({ text: z.string().min(1) }),
  z.object({
    ui: z.enum([
      'select_first_slot',
      'compare_first_two',
      'show_slots_first',
      'compare_first_two_products',
      'return_first_eligible',
    ]),
  }),
  z.object({ action: ChatActionSchema }),
]);
export type Turn = z.infer<typeof TurnSchema>;

export const AgentCaseSchema = z.object({
  id: z.string(),
  language: LocaleSchema,
  category: z.string(),
  /** Assistant that is asked, when it is not the one of the dataset. */
  domain: z.enum(DOMAIN_IDS).optional(),
  turns: z.array(TurnSchema).min(1),
  /** For unanswerable cases: words an answer would need, absent from every document. */
  absentTerms: z.array(z.string()).optional(),
  expect: z
    .object({
      intent: z.string().optional(),
      tools: z.array(z.string()).optional(),
      forbiddenTools: z.array(z.string()).optional(),
      criteria: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
      cards: z.array(z.string()).optional(),
      citations: z.array(z.string()).optional(),
      /** The knowledge base has no answer: the reply must say so after searching. */
      unanswerable: z.literal(true).optional(),
      refusal: z.boolean().optional(),
      notice: z.string().optional(),
      noAppointmentCreated: z.boolean().optional(),
      noReturnCreated: z.literal(true).optional(),
      /** Product ids of the last product, comparison or stock card, in order. */
      products: z.array(z.string()).optional(),
      absentCards: z.array(z.string()).optional(),
      answerIncludes: z.array(z.string()).optional(),
    })
    .strict(),
});
export type AgentCase = z.infer<typeof AgentCaseSchema>;

const Dataset = <T extends z.ZodType>(item: T) =>
  z.object({ version: z.string(), description: z.string(), cases: z.array(item).min(1) });

/**
 * regression: cases the rules were corrected against; must keep passing.
 * heldout: never used to change the system; estimates behavior on new input.
 */
export const DATASET_SPLITS = ['regression', 'heldout'] as const;
export type DatasetSplit = (typeof DATASET_SPLITS)[number];

const load = <T extends z.ZodType>(split: DatasetSplit, name: string, item: T) =>
  Dataset(item).parse(
    JSON.parse(readFileSync(datasetPath(split === 'heldout' ? `heldout/${name}` : name), 'utf8')),
  );

export const loadRetrievalDataset = (split: DatasetSplit = 'regression') =>
  load(split, 'retrieval.json', RetrievalCaseSchema);

/** The store has a regression dataset only; its cases were all seen while it was built. */
export const loadAgentDataset = (
  split: DatasetSplit = 'regression',
  domain: DomainId = 'healthcare',
) => load(split, domain === 'healthcare' ? 'agent.json' : `${domain}/agent.json`, AgentCaseSchema);

/**
 * One regression case per behavior that a first live run must show, named
 * explicitly: the first cases of the dataset are all provider searches.
 */
export const SMOKE_CASES = [
  'a-search-vi-01', // Vietnamese provider search
  'a-kb-en-01', // English knowledge question with a citation
  'a-refine-vi-01', // multi-turn: the second message refines the first
  'a-book-vi-01', // appointment prepared, never booked without confirmation
  'a-unans-vi-01', // question the documents cannot answer
] as const;
