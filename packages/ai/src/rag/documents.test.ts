import { describe, expect, it } from 'vitest';
import {
  chunkConfigKey,
  chunkDocument,
  parseDocument,
  parseFrontMatter,
  splitText,
} from './documents.js';

const DOC = `---
title: Parking at Moc Lan
docType: parking
language: en
clinic: moc-lan
---

# Parking at Moc Lan

## Parking

Free motorbike parking in basement B1.

## Public transport

Bus 49 stops at the lane.
`;

describe('front matter', () => {
  it('parses flat key/value headers and null', () => {
    const { meta, body } = parseFrontMatter(DOC);
    expect(meta).toEqual({
      title: 'Parking at Moc Lan',
      docType: 'parking',
      language: 'en',
      clinic: 'moc-lan',
    });
    expect(body.startsWith('# Parking at Moc Lan')).toBe(true);
    expect(parseFrontMatter('---\nclinic: null\n---\nx').meta.clinic).toBeNull();
  });

  it('rejects documents with invalid metadata', () => {
    expect(() =>
      parseDocument(
        'bad.md',
        '---\ntitle: X\ndocType: unknown\nlanguage: en\nclinic: null\n---\nbody',
      ),
    ).toThrow(/docType/);
  });

  it('changes the content hash when the body or metadata changes', () => {
    const a = parseDocument('a.md', DOC);
    expect(parseDocument('a.md', DOC).contentHash).toBe(a.contentHash);
    expect(parseDocument('a.md', DOC.replace('B1', 'B2')).contentHash).not.toBe(a.contentHash);
    expect(
      parseDocument('a.md', DOC.replace('docType: parking', 'docType: facilities')).contentHash,
    ).not.toBe(a.contentHash);
  });

  it('normalizes Unicode to NFC so equivalent text hashes identically', () => {
    const nfd = DOC.replace('Free', 'Miễn phí'.normalize('NFD'));
    const nfc = DOC.replace('Free', 'Miễn phí'.normalize('NFC'));
    expect(parseDocument('a.md', nfd).contentHash).toBe(parseDocument('a.md', nfc).contentHash);
  });
});

describe('chunking', () => {
  it('creates one chunk per section with title and heading context', () => {
    const chunks = chunkDocument(parseDocument('a.md', DOC), { chunkSize: 700, overlap: 100 });
    expect(chunks.map((c) => c.heading)).toEqual(['Parking', 'Public transport']);
    expect(chunks[0]!.indexText).toBe(
      'Parking at Moc Lan › Parking\nFree motorbike parking in basement B1.',
    );
    expect(chunks[0]!.searchText).toContain('parking at moc lan');
    expect(chunks.map((c) => c.index)).toEqual([0, 1]);
  });

  it('splits long sections at paragraph boundaries with overlap', () => {
    const paragraphs = Array.from({ length: 6 }, (_, i) => `Paragraph ${i} ` + 'word '.repeat(30));
    const pieces = splitText(paragraphs.join('\n\n'), 400, 60);
    expect(pieces.length).toBeGreaterThan(1);
    for (const piece of pieces) expect(piece.length).toBeLessThanOrEqual(400 + 60 + 2);
    // Overlap carries text from the end of one piece into the next.
    expect(pieces[1]!.startsWith('Paragraph')).toBe(false);
  });

  it('keys stored chunks by chunking configuration', () => {
    expect(chunkConfigKey({ chunkSize: 700, overlap: 100 })).not.toBe(
      chunkConfigKey({ chunkSize: 500, overlap: 100 }),
    );
  });
});
