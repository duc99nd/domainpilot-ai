import { tokenize } from '@careguide/shared';
import type { RetrievedChunk } from '../rag/retrieval.js';

/** Extractive answer for mock mode: the most relevant sentences of the top passages, cited. */
export function extractiveAnswer(
  question: string,
  chunks: RetrievedChunk[],
  intro: string,
): string {
  const terms = new Set(tokenize(question));
  const picked: string[] = [];
  chunks.slice(0, 2).forEach((chunk, index) => {
    const sentences = chunk.content
      .split(/(?<=[.!?])\s+|\n+/)
      .map((s) => s.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim())
      .filter((s) => s.length > 20);
    const scored = sentences
      .map((sentence, position) => ({
        sentence,
        position,
        score: tokenize(sentence).filter((t) => terms.has(t)).length,
      }))
      .sort((a, b) => b.score - a.score || a.position - b.position)
      .slice(0, index === 0 ? 3 : 1)
      .sort((a, b) => a.position - b.position);
    if (scored.length) picked.push(`${scored.map((s) => s.sentence).join(' ')} [${index + 1}]`);
  });
  return `${intro}\n\n${picked.join('\n\n')}`;
}
