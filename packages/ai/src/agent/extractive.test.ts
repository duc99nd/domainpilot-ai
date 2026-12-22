import { describe, expect, it } from 'vitest';
import type { RetrievedChunk } from '../rag/retrieval.js';
import { extractiveAnswer } from './extractive.js';

const chunk = (content: string) => ({ content }) as RetrievedChunk;

describe('extractiveAnswer', () => {
  it('removes list markers but keeps numbers that belong to the sentence', () => {
    const address = extractiveAnswer('address', [chunk('18 Hoa Moc Lane, Cau Giay district.')], '');
    expect(address).toContain('18 Hoa Moc Lane');
    const steps = extractiveAnswer(
      'steps',
      [chunk('1. Open the order page first.\n- Choose the item to return.')],
      '',
    );
    expect(steps).toContain('Open the order page first. Choose the item to return. [1]');
  });
});
