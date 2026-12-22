import { sanitizeRetrievedText } from './guard.js';
import type { RetrievedChunk } from '../rag/retrieval.js';

export function answerUserPrompt(
  question: string,
  toolSummary: unknown,
  passages: RetrievedChunk[],
): string {
  const docs = passages
    .map(
      (p, i) =>
        `<document index="${i + 1}" title="${p.title.replace(/"/g, "'")}" section="${p.heading.replace(/"/g, "'")}">\n${sanitizeRetrievedText(p.content)}\n</document>`,
    )
    .join('\n');
  return [
    `USER QUESTION:\n${question}`,
    `TOOL RESULTS (JSON):\n${JSON.stringify(toolSummary).slice(0, 6000)}`,
    `PASSAGES:\n${docs || '(none)'}`,
  ].join('\n\n');
}

/** Numbers of the passages a finished reply points to with [n]. */
export function citedIndexes(answer: string): Set<number> {
  return new Set([...answer.matchAll(/\[(\d{1,2})\]/g)].map((m) => Number(m[1])));
}

/**
 * Streaming filter that removes citation markers which do not refer to a
 * retrieved passage. It only buffers from "[" to "]" (max 6 chars), so
 * time-to-first-token is unaffected.
 */
export class CitationFilter {
  private buffer = '';
  readonly used = new Set<number>();
  removed = 0;

  constructor(private readonly validCount: number) {}

  push(delta: string): string {
    let out = '';
    for (const char of delta) {
      if (this.buffer) {
        this.buffer += char;
        if (char === ']' || this.buffer.length > 6) out += this.flushMarker();
        continue;
      }
      if (char === '[') this.buffer = '[';
      else out += char;
    }
    return out;
  }

  end(): string {
    const rest = this.buffer;
    this.buffer = '';
    return rest;
  }

  private flushMarker(): string {
    const marker = this.buffer;
    this.buffer = '';
    const match = /^\[(\d{1,2})\]$/.exec(marker);
    if (!match) return marker;
    const index = Number(match[1]);
    if (index >= 1 && index <= this.validCount) {
      this.used.add(index);
      return marker;
    }
    this.removed += 1;
    return '';
  }
}
