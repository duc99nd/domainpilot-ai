import { describe, expect, it } from 'vitest';
import { mockBaseline } from './baseline.js';
import { SMOKE_CASES, loadAgentDataset } from './datasets.js';

/** Reads the committed results, so a changed baseline has to be changed here on purpose. */
const { version, cases } = loadAgentDataset('regression');
const ids = cases.map((c) => c.id);

describe('mockBaseline', () => {
  it('compares a hybrid run with the hybrid mock result, not with the lexical 38 of 38', () => {
    expect(mockBaseline('regression', 'hybrid', version, ids)).toEqual({
      mode: 'mock-hybrid',
      passed: 34,
      total: 38,
    });
    expect(mockBaseline('regression', 'lexical', version, ids)).toEqual({
      mode: 'mock',
      passed: 38,
      total: 38,
    });
  });

  it('counts only the cases of a partial run', () => {
    expect(mockBaseline('regression', 'hybrid', version, SMOKE_CASES)).toMatchObject({
      passed: 3,
      total: 5,
    });
  });

  it('has no substitute for a missing or outdated result', () => {
    expect(mockBaseline('regression', 'vector', version, ids)).toBeNull();
    expect(mockBaseline('regression', 'hybrid', 'agent-v0', ids)).toBeNull();
    expect(mockBaseline('regression', 'hybrid', version, ['unknown'])).toBeNull();
  });
});
