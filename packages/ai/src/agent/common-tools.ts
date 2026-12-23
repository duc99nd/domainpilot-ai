import { z } from 'zod';
import { LocaleSchema, type KnowledgeFilter } from '@careguide/shared';
import { selectEvidence } from '../rag/evidence.js';
import type { SearchScope } from '../rag/retrieval.js';
import { defineTool, type ToolDefinition } from './domain.js';

/** Tools every domain offers. The knowledge search is always bound to `ctx.domain`. */

export const KNOWLEDGE_TOOL = 'searchKnowledgeBase';
export const CLARIFY_TOOL = 'askClarification';

export const clarifyTool = defineTool({
  description: 'Ask the user one short question when required information is missing.',
  input: z
    .object({
      question: z.string().min(3).max(300),
      suggestions: z.array(z.string().min(1).max(80)).max(4).default([]),
    })
    .strict(),
  effect: 'read',
  status: 'understanding',
  templated: true,
  async execute({ question, suggestions }) {
    return {
      raw: { question, suggestions },
      modelOutput: { asked: true },
      cards: suggestions.length ? [{ type: 'suggestions', data: { items: suggestions } }] : [],
    };
  },
});

export const SuggestionsCardSchema = z.object({ items: z.array(z.string()) });

const knowledgeInput = <Filters extends z.ZodRawShape>(filters: Filters) =>
  z
    .object({
      query: z.string().min(2).max(300).describe('A standalone question'),
      language: LocaleSchema.optional(),
      ...filters,
    })
    .strict();

/** `filters` are the extra filters a domain offers, such as a clinic. */
export function knowledgeTool({
  description,
  filters,
  resolve = async (filter) => filter,
}: {
  description: string;
  filters: z.ZodRawShape;
  /** Check or correct the filters before the search; may throw a ToolError. */
  resolve?: (filter: KnowledgeFilter, query: string) => Promise<KnowledgeFilter>;
}): ToolDefinition {
  return defineTool({
    description,
    input: knowledgeInput(filters),
    effect: 'read',
    status: 'retrieving_knowledge',
    logged: ['language', 'docType'],
    lookup: true,
    async execute(input, ctx) {
      const { query, ...rest } = input as { query: string } & KnowledgeFilter;
      const filter = await resolve(rest, query);
      const search = (scope: Omit<SearchScope, 'domain'>) =>
        ctx.retriever.retrieve(
          query,
          ctx.retrievalMode,
          { ...scope, domain: ctx.domain },
          ctx.topK,
        );
      let result = await search({ filter });
      // A question in one language may only be answered in the other's documents. Every
      // other filter stays: a wider search must not bring in another clinic's rules.
      const anyLanguage = { ...filter, language: undefined };
      if (result.chunks.length === 0 && filter.language)
        result = await search({ filter: anyLanguage });
      // The rules shared by all clinics also apply to the one the user named.
      if (filter.clinicSlug && selectEvidence(result.chunks).length === 0) {
        const shared = await search({
          filter: { ...filter, clinicSlug: undefined },
          generalOnly: true,
        });
        if (selectEvidence(shared.chunks).length > 0) result = shared;
      }
      return {
        raw: result,
        modelOutput: { mode: result.description, passages: result.chunks.length },
        chunks: result.chunks,
      };
    },
  });
}
