import { describe, expect, it } from 'vitest';
import {
  expandQueryTerms,
  reciprocalRankFusion,
  toCitations,
  type RetrievedChunk,
} from './retrieval.js';

function chunk(id: string, score = 1): RetrievedChunk {
  return {
    chunkId: id,
    documentId: `d-${id}`,
    title: `Title ${id}`,
    heading: 'H',
    content: 'x'.repeat(400),
    sourcePath: `${id}.md`,
    docType: 'general',
    language: 'en',
    clinicName: null,
    score,
    termCoverage: 1,
  };
}

describe('expandQueryTerms', () => {
  it('folds accents and expands bilingual synonyms', () => {
    const terms = expandQueryTerms('Gửi xe ở Mộc Lan thế nào?', 'healthcare');
    expect(terms).toEqual(expect.arrayContaining(['gui', 'xe', 'moc', 'lan', 'parking']));
  });

  it('only emits tsquery-safe terms', () => {
    for (const term of expandQueryTerms("parking'); DROP TABLE x; -- & | !", 'healthcare'))
      expect(term).toMatch(/^[a-z0-9]+$/);
  });
});

describe('reciprocalRankFusion', () => {
  it('rewards documents ranked well by both retrievers', () => {
    const fused = reciprocalRankFusion([
      [chunk('a'), chunk('b'), chunk('c')],
      [chunk('b'), chunk('d'), chunk('a')],
    ]);
    expect(fused.map((c) => c.chunkId)).toEqual(['b', 'a', 'd', 'c']);
    expect(fused[0]!.score).toBeCloseTo(1 / 62 + 1 / 61);
  });
});

describe('toCitations', () => {
  it('numbers citations from 1 and truncates snippets', () => {
    const citations = toCitations([chunk('a'), chunk('b')], 100);
    expect(citations.map((c) => c.index)).toEqual([1, 2]);
    expect(citations[0]!.snippet.length).toBeLessThanOrEqual(101);
  });
});
