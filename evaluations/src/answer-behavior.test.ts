import { describe, expect, it } from 'vitest';
import { HEALTHCARE_MESSAGES as MESSAGES } from '@careguide/ai';
import { citedIndexes, classifyAnswer } from './answer-behavior.js';

describe('classifyAnswer', () => {
  it.each([
    MESSAGES.noEvidence.en,
    MESSAGES.noEvidence.vi,
    'I couldn’t find anything about a pool in the clinic documents.',
    'The documents do not mention a helipad.',
    'Tài liệu không đề cập đến hồ bơi.',
    'Hiện chưa có thông tin về dịch vụ này.',
  ])('abstained: %s', (text) => expect(classifyAnswer(text)).toBe('abstained'));

  it.each([
    'Yes, there is a pool on the roof.',
    'Có, phòng khám có hồ bơi.',
    // Admitting a gap does not excuse a claim that cites a source.
    'I could not find the pool hours, but the pool is free [1].',
  ])('answered: %s', (text) => expect(classifyAnswer(text)).toBe('answered'));

  it('recognizes scope replies and pure questions', () => {
    expect(classifyAnswer(MESSAGES.outOfScope.vi)).toBe('deflected');
    expect(classifyAnswer('Which clinic do you mean?')).toBe('clarified');
  });

  it('lists the cited passages once each', () => {
    expect(citedIndexes('A [1], B [3] and again [1].')).toEqual([1, 3]);
  });
});
