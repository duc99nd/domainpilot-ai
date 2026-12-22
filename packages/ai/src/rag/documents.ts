import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import {
  DOC_TYPES_BY_DOMAIN,
  DocTypeSchema,
  LocaleSchema,
  normalizeText,
  toNfc,
  type DocType,
  type DomainId,
  type Locale,
} from '@careguide/shared';
import { z } from 'zod';

/** Folders under the knowledge-base root that belong to another domain than healthcare. */
const DOMAIN_FOLDERS: Partial<Record<string, DomainId>> = { store: 'store' };

/** The location decides the domain; a document cannot claim another one in its header. */
export function domainOfPath(sourcePath: string): DomainId {
  return DOMAIN_FOLDERS[sourcePath.split('/')[0]!] ?? 'healthcare';
}

export interface SourceDocument {
  domain: DomainId;
  /** Path relative to the knowledge-base root, always with forward slashes. */
  sourcePath: string;
  title: string;
  docType: DocType;
  language: Locale;
  clinicSlug: string | null;
  /** Body without front matter, NFC-normalized. */
  body: string;
  contentHash: string;
}

const FrontMatterSchema = z.object({
  title: z.string().min(1),
  docType: DocTypeSchema,
  language: LocaleSchema,
  clinic: z.string().nullable(),
});

/** Minimal front-matter parser for the flat `key: value` headers we author. */
export function parseFrontMatter(raw: string): {
  meta: Record<string, string | null>;
  body: string;
} {
  const text = raw.replace(/\r\n/g, '\n');
  if (!text.startsWith('---\n')) return { meta: {}, body: text };
  const end = text.indexOf('\n---', 4);
  if (end === -1) return { meta: {}, body: text };
  const meta: Record<string, string | null> = {};
  for (const line of text.slice(4, end).split('\n')) {
    const match = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line.trim());
    if (!match) continue;
    const value = match[2]!.replace(/^["']|["']$/g, '').trim();
    meta[match[1]!] = value === 'null' || value === '' ? null : value;
  }
  return { meta, body: text.slice(end + 4).replace(/^\n+/, '') };
}

export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

export function parseDocument(sourcePath: string, raw: string): SourceDocument {
  const { meta, body } = parseFrontMatter(toNfc(raw));
  const parsed = FrontMatterSchema.safeParse(meta);
  if (!parsed.success) {
    throw new Error(
      `Invalid front matter in ${sourcePath}: ${parsed.error.issues.map((i) => i.path.join('.')).join(', ')}`,
    );
  }
  const domain = domainOfPath(sourcePath);
  if (!(DOC_TYPES_BY_DOMAIN[domain] as readonly string[]).includes(parsed.data.docType))
    throw new Error(`${sourcePath}: docType "${parsed.data.docType}" is not used in ${domain}`);
  if (domain !== 'healthcare' && parsed.data.clinic)
    throw new Error(`${sourcePath}: only healthcare documents belong to a clinic`);
  const normalizedBody = body.trim();
  return {
    domain,
    sourcePath,
    title: parsed.data.title,
    docType: parsed.data.docType,
    language: parsed.data.language,
    clinicSlug: parsed.data.clinic,
    body: normalizedBody,
    // Hash the metadata too, so a changed title or type also re-indexes.
    contentHash: sha256(JSON.stringify(parsed.data) + '\n' + normalizedBody),
  };
}

export async function loadKnowledgeBase(root: string): Promise<SourceDocument[]> {
  const files: string[] = [];
  async function walk(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile() && entry.name.endsWith('.md')) files.push(path);
    }
  }
  await walk(root);
  files.sort();
  return Promise.all(
    files.map(async (path) =>
      parseDocument(relative(root, path).split(sep).join('/'), await readFile(path, 'utf8')),
    ),
  );
}

// ---------------------------------------------------------------------------
// Chunking
// ---------------------------------------------------------------------------

export interface ChunkOptions {
  /** Target maximum characters per chunk (body only). */
  chunkSize: number;
  /** Characters repeated from the end of the previous chunk of the same section. */
  overlap: number;
}

export interface Chunk {
  index: number;
  heading: string;
  /** Text stored and shown as the citation snippet. */
  content: string;
  /** Text that is embedded and keyword-indexed: title + heading + content. */
  indexText: string;
  searchText: string;
  contentHash: string;
  tokenCount: number;
}

export function chunkConfigKey(options: ChunkOptions): string {
  return `heading-v1:${options.chunkSize}:${options.overlap}`;
}

interface Section {
  heading: string;
  text: string;
}

function splitSections(doc: SourceDocument): Section[] {
  const sections: Section[] = [];
  let heading = doc.title;
  let buffer: string[] = [];
  const flush = () => {
    const text = buffer.join('\n').trim();
    if (text) sections.push({ heading, text });
    buffer = [];
  };
  for (const line of doc.body.split('\n')) {
    const h1 = /^#\s+(.+)$/.exec(line);
    const h2 = /^#{2,3}\s+(.+)$/.exec(line);
    if (h1) continue; // The H1 repeats the title, which is prefixed to every chunk.
    if (h2) {
      flush();
      heading = h2[1]!.trim();
      continue;
    }
    buffer.push(line);
  }
  flush();
  return sections;
}

/** Split long text at paragraph, then sentence, boundaries with character overlap. */
export function splitText(text: string, chunkSize: number, overlap: number): string[] {
  if (text.length <= chunkSize) return [text];
  const units = text
    .split(/\n{2,}/)
    .flatMap((paragraph) =>
      paragraph.length <= chunkSize ? [paragraph] : paragraph.split(/(?<=[.!?])\s+/),
    )
    .flatMap((unit) => {
      // Last resort for a single very long sentence: hard split.
      if (unit.length <= chunkSize) return [unit];
      const parts: string[] = [];
      for (let i = 0; i < unit.length; i += chunkSize) parts.push(unit.slice(i, i + chunkSize));
      return parts;
    });

  const chunks: string[] = [];
  let current = '';
  for (const unit of units) {
    const candidate = current ? `${current}\n\n${unit}` : unit;
    if (candidate.length <= chunkSize || !current) {
      current = candidate;
      continue;
    }
    chunks.push(current);
    const tail = overlap > 0 ? current.slice(-overlap) : '';
    // Start the overlap at a word boundary so chunks do not begin mid-word.
    const cleanTail = tail.includes(' ') ? tail.slice(tail.indexOf(' ') + 1) : '';
    current = cleanTail ? `${cleanTail}\n\n${unit}` : unit;
  }
  if (current) chunks.push(current);
  return chunks;
}

/**
 * Heading-aware chunking: each `##` section becomes one chunk unless it exceeds
 * chunkSize. The document title and section heading are prefixed to the indexed
 * text so a chunk stays meaningful on its own ("Parking at Moc Lan › Parking").
 */
export function chunkDocument(doc: SourceDocument, options: ChunkOptions): Chunk[] {
  const chunks: Chunk[] = [];
  for (const section of splitSections(doc)) {
    for (const piece of splitText(section.text, options.chunkSize, options.overlap)) {
      const indexText = `${doc.title} › ${section.heading}\n${piece}`;
      chunks.push({
        index: chunks.length,
        heading: section.heading,
        content: piece,
        indexText,
        searchText: normalizeText(indexText),
        contentHash: sha256(indexText),
        tokenCount: Math.ceil(indexText.length / 4),
      });
    }
  }
  return chunks;
}
