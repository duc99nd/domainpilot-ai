import { describe, expect, it } from 'vitest';
import type { KnowledgeRetriever } from '@careguide/ai';
import type { RetrievalCase } from './datasets.js';
import { runRetrievalSuite } from './retrieval-suite.js';

const make = (id: string, relevant: string[]): RetrievalCase => ({
  id,
  language: 'en',
  category: 'test',
  query: id,
  relevant,
});

describe('runRetrievalSuite', () => {
  it('counts failed queries as misses instead of aborting or skipping them', async () => {
    const retriever = {
      retrieve: async (query: string) => {
        if (query.startsWith('broken')) throw new Error('connection lost');
        return {
          mode: 'lexical',
          description: 'fake',
          latencyMs: 7,
          chunks: [{ sourcePath: 'general/a.en.md', termCoverage: 1 }],
        };
      },
    } as unknown as KnowledgeRetriever;
    const { metrics } = await runRetrievalSuite(
      retriever,
      [make('ok', ['general/a']), make('broken', ['general/a']), make('broken-too', [])],
      'lexical',
      5,
    );
    expect(metrics).toMatchObject({
      recallAt5: 0.5,
      mrr: 0.5,
      evidenceAcceptRate: 0.5,
      unanswerableRejectRate: 0,
      passRate: 0.3333,
      erroredCases: 2,
      latencyP95Ms: 7,
    });
  });
});
