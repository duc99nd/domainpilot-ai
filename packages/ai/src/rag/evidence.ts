import type { RetrievedChunk } from './retrieval.js';

/** Minimum share of query terms a passage must contain, or cosine similarity, to count as evidence. */
export const EVIDENCE_MIN_COVERAGE = 0.34;
export const EVIDENCE_MIN_SIMILARITY = 0.83;

export function selectEvidence(chunks: RetrievedChunk[]): RetrievedChunk[] {
  return chunks.filter(
    (c) =>
      c.termCoverage >= EVIDENCE_MIN_COVERAGE || (c.similarity ?? 0) >= EVIDENCE_MIN_SIMILARITY,
  );
}
