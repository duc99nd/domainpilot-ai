import type { KnowledgeRetriever } from '@careguide/ai';
import { selectEvidence, type RetrievedChunk } from '@careguide/ai';
import type { DomainId, RetrievalMode } from '@careguide/shared';
import type { RetrievalCase } from './datasets.js';
import {
  mean,
  percentile,
  precisionAtK,
  recallAtK,
  reciprocalRank,
  round,
  stem,
} from './metrics.js';

export interface RetrievalCaseResult {
  id: string;
  category: string;
  language: 'vi' | 'en';
  input: string;
  passed: boolean;
  details: {
    relevant: string[];
    retrieved: string[];
    evidence: string[];
    recallAtK: number | null;
    precisionAtK: number | null;
    reciprocalRank: number | null;
    latencyMs: number | null;
    error?: string;
  };
}

/**
 * Runs every case through one retrieval mode. "passed" means: for answerable
 * cases, a relevant document survives the evidence gate; for unanswerable
 * cases, the gate rejects everything (the assistant would say it cannot find it).
 */
export async function runRetrievalSuite(
  retriever: KnowledgeRetriever,
  cases: RetrievalCase[],
  mode: RetrievalMode,
  k: number,
  domain: DomainId = 'healthcare',
) {
  const results: RetrievalCaseResult[] = [];
  let description = '';
  for (const c of cases) {
    const answerable = c.relevant.length > 0;
    let result;
    try {
      result = await retriever.retrieve(c.query, mode, { domain }, k);
    } catch (error) {
      // A failed query is a miss, not a missing data point.
      results.push({
        id: c.id,
        category: c.category,
        language: c.language,
        input: c.query,
        passed: false,
        details: {
          relevant: c.relevant,
          retrieved: [],
          evidence: [],
          recallAtK: answerable ? 0 : null,
          precisionAtK: answerable ? 0 : null,
          reciprocalRank: answerable ? 0 : null,
          latencyMs: null,
          error: error instanceof Error ? error.message : String(error),
        },
      });
      continue;
    }
    description = result.description;
    const ranked = result.chunks.map((chunk: RetrievedChunk) => stem(chunk.sourcePath));
    const evidence = selectEvidence(result.chunks).map((chunk) => stem(chunk.sourcePath));
    results.push({
      id: c.id,
      category: c.category,
      language: c.language,
      input: c.query,
      passed: answerable ? evidence.some((s) => c.relevant.includes(s)) : evidence.length === 0,
      details: {
        relevant: c.relevant,
        retrieved: ranked,
        evidence,
        recallAtK: answerable ? recallAtK(ranked, c.relevant, k) : null,
        precisionAtK: answerable ? precisionAtK(ranked, c.relevant, k) : null,
        reciprocalRank: answerable ? reciprocalRank(ranked, c.relevant) : null,
        latencyMs: Math.round(result.latencyMs),
      },
    });
  }

  const answerable = results.filter((r) => r.details.recallAtK !== null);
  const unanswerable = results.filter((r) => r.details.recallAtK === null);
  const pick = (key: 'recallAtK' | 'precisionAtK' | 'reciprocalRank') =>
    answerable.map((r) => r.details[key] as number);
  const latencies = results.map((r) => r.details.latencyMs).filter((v): v is number => v !== null);
  const metrics = {
    k,
    [`recallAt${k}`]: round(mean(pick('recallAtK'))),
    [`precisionAt${k}`]: round(mean(pick('precisionAtK'))),
    mrr: round(mean(pick('reciprocalRank'))),
    hitAt1: round(mean(answerable.map((r) => (r.details.reciprocalRank === 1 ? 1 : 0)))),
    evidenceAcceptRate: round(mean(answerable.map((r) => (r.passed ? 1 : 0)))),
    unanswerableRejectRate: round(mean(unanswerable.map((r) => (r.passed ? 1 : 0)))),
    passRate: round(mean(results.map((r) => (r.passed ? 1 : 0)))),
    erroredCases: results.filter((r) => r.details.error !== undefined).length,
    latencyP50Ms: percentile(latencies, 50),
    latencyP95Ms: percentile(latencies, 95),
  };
  return { description, metrics, cases: results };
}
