import { describe, expect, it } from 'vitest';
import {
  mean,
  percentile,
  precisionAtK,
  recallAtK,
  reciprocalRank,
  sameTools,
  stem,
  subsetMatches,
} from './metrics.js';

describe('retrieval metrics', () => {
  const ranked = ['a', 'x', 'b', 'a', 'y'];

  it('normalizes source paths to language-independent stems', () => {
    expect(stem('clinics/moc-lan/parking.en.md')).toBe('clinics/moc-lan/parking');
    expect(stem('general/rescheduling.vi.md')).toBe('general/rescheduling');
  });

  it('computes recall@k over distinct relevant documents', () => {
    expect(recallAtK(ranked, ['a', 'b'], 3)).toBe(1);
    expect(recallAtK(ranked, ['a', 'b'], 2)).toBe(0.5);
    expect(recallAtK(ranked, ['z'], 5)).toBe(0);
    expect(recallAtK(ranked, [], 5)).toBe(0);
  });

  it('computes precision@k over ranked chunks, dividing by k', () => {
    expect(precisionAtK(ranked, ['a'], 5)).toBeCloseTo(0.4);
    expect(precisionAtK(ranked, ['a', 'b'], 3)).toBeCloseTo(2 / 3);
    expect(precisionAtK(['a'], ['a'], 5)).toBeCloseTo(0.2);
  });

  it('computes reciprocal rank', () => {
    expect(reciprocalRank(ranked, ['b'])).toBeCloseTo(1 / 3);
    expect(reciprocalRank(ranked, ['a'])).toBe(1);
    expect(reciprocalRank(ranked, ['z'])).toBe(0);
  });
});

describe('aggregation helpers', () => {
  it('computes mean and nearest-rank percentiles', () => {
    expect(mean([])).toBeNull();
    expect(mean([1, 2, 3])).toBe(2);
    expect(percentile([10, 20, 30, 40], 50)).toBe(20);
    expect(percentile([10, 20, 30, 40], 95)).toBe(40);
    expect(percentile([], 50)).toBeNull();
  });

  it('matches criteria subsets and tool multisets', () => {
    expect(subsetMatches({ specialty: 'ent' }, { specialty: 'ent', district: 'tay-ho' })).toBe(
      true,
    );
    expect(subsetMatches({ specialty: 'ent' }, { specialty: 'dentistry' })).toBe(false);
    expect(subsetMatches({ specialty: 'ent' }, null)).toBe(false);
    expect(sameTools(['a', 'b'], ['b', 'a'])).toBe(true);
    expect(sameTools(['a'], ['a', 'a'])).toBe(false);
    expect(sameTools([], [])).toBe(true);
  });
});
