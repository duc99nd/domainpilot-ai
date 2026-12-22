import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { DomainId, RetrievalMode } from '@careguide/shared';
import type { DatasetSplit } from './datasets.js';

export const RESULTS_DIR = fileURLToPath(new URL('../results/', import.meta.url));

export interface Baseline {
  mode: string;
  passed: number;
  total: number;
}

/** The mock result in lexical mode is the offline baseline that CI checks. */
export const mockMode = (retrievalMode: RetrievalMode) =>
  retrievalMode === 'lexical' ? 'mock' : `mock-${retrievalMode}`;

/** Results of the healthcare regression set keep the file names they always had. */
export const resultSuffix = (split: DatasetSplit, domain: DomainId = 'healthcare') =>
  `${domain === 'healthcare' ? '' : `-${domain}`}${split === 'heldout' ? '-heldout' : ''}`;

/**
 * The mock result to compare a live run with: same dataset, same retrieval mode,
 * same cases. Null when no such result is saved; a different mode is no substitute.
 */
export function mockBaseline(
  split: DatasetSplit,
  retrievalMode: RetrievalMode,
  datasetVersion: string,
  caseIds: readonly string[],
  directory = RESULTS_DIR,
  domain: DomainId = 'healthcare',
): Baseline | null {
  const mode = mockMode(retrievalMode);
  const file = `${directory}agent${resultSuffix(split, domain)}-${mode}.json`;
  if (!existsSync(file)) return null;
  const saved = JSON.parse(readFileSync(file, 'utf8')) as {
    datasetVersion: string;
    cases: Array<{ id: string; passed: boolean }>;
  };
  const same = saved.cases.filter((c) => caseIds.includes(c.id));
  if (saved.datasetVersion !== datasetVersion || same.length !== caseIds.length) return null;
  return { mode, passed: same.filter((c) => c.passed).length, total: same.length };
}
