import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { catalog } from '@careguide/database';
import { normalizeText } from '@careguide/shared';
import {
  DATASET_SPLITS,
  loadAgentDataset,
  loadRetrievalDataset,
  type AgentCase,
} from './datasets.js';
import { stem } from './metrics.js';

const ROOT = fileURLToPath(new URL('../../data/knowledge-base', import.meta.url));
const documents = (readdirSync(ROOT, { recursive: true }) as string[])
  // These datasets ask the healthcare assistant, which never reads the store policies.
  .filter((path) => path.endsWith('.md') && !path.startsWith('store/'))
  .map((path) => ({ stem: stem(path), text: readFileSync(join(ROOT, path), 'utf8') }));
const stems = new Set(documents.map((d) => d.stem));

/** Whole-word, case-insensitive; accents matter in Vietnamese ("tết" is not "tet"). */
function contains(text: string, term: string): boolean {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'iu').test(
    text.normalize('NFC'),
  );
}

const texts = (cases: AgentCase[]) =>
  cases.flatMap((c) => c.turns.flatMap((t) => ('text' in t ? [t.text] : [])));
const key = (text: string) =>
  normalizeText(text)
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

describe.each(DATASET_SPLITS)('%s datasets', (split) => {
  const retrieval = loadRetrievalDataset(split).cases;
  const agent = loadAgentDataset(split).cases;

  it('has unique ids and questions', () => {
    for (const ids of [retrieval.map((c) => c.id), agent.map((c) => c.id)])
      expect(new Set(ids).size).toBe(ids.length);
    const queries = retrieval.map((c) => key(c.query));
    expect(new Set(queries).size).toBe(queries.length);
  });

  it('labels only documents that exist', () => {
    const labels = [
      ...retrieval.flatMap((c) => c.relevant),
      ...agent.flatMap((c) => c.expect.citations ?? []),
    ];
    expect(labels.filter((label) => !stems.has(label))).toEqual([]);
  });
});

describe('held-out datasets', () => {
  const retrieval = loadRetrievalDataset('heldout').cases;
  const agent = loadAgentDataset('heldout').cases;

  it('shares no question with the regression datasets', () => {
    const seen = new Set(
      [...loadRetrievalDataset().cases.map((c) => c.query), ...texts(loadAgentDataset().cases)].map(
        key,
      ),
    );
    const reused = [...retrieval.map((c) => c.query), ...texts(agent)].filter((t) =>
      seen.has(key(t)),
    );
    expect(reused).toEqual([]);
  });

  it('covers both languages and has more unanswerable questions than the regression set', () => {
    for (const cases of [retrieval, agent]) {
      const vi = cases.filter((c) => c.language === 'vi').length / cases.length;
      expect(vi).toBeGreaterThan(0.4);
      expect(vi).toBeLessThan(0.6);
    }
    const count = (split: 'regression' | 'heldout') =>
      loadRetrievalDataset(split).cases.filter((c) => c.relevant.length === 0).length +
      loadAgentDataset(split).cases.filter((c) => c.expect.unanswerable).length;
    expect(count('heldout')).toBeGreaterThan(3 * count('regression'));
  });

  it('really has no answer in the knowledge base for unanswerable questions', () => {
    const unanswerable = [
      ...retrieval.filter((c) => c.relevant.length === 0),
      ...agent.filter((c) => c.expect.unanswerable),
    ];
    for (const c of unanswerable) {
      expect(c.absentTerms?.length, c.id).toBeGreaterThan(0);
      const hits = c.absentTerms!.flatMap((term) =>
        documents.filter((d) => contains(d.text, term)).map((d) => `${c.id}: ${term} in ${d.stem}`),
      );
      expect(hits).toEqual([]);
    }
  });
});

describe('store regression dataset', () => {
  const { version, cases } = loadAgentDataset('regression', 'store');
  const storeDocuments = (readdirSync(join(ROOT, 'store')) as string[]).map((path) => ({
    stem: stem(`store/${path}`),
    text: readFileSync(join(ROOT, 'store', path), 'utf8'),
  }));

  it('has its own version, unique ids and both languages', () => {
    expect(version).toMatch(/^store-/);
    expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length);
    for (const language of ['vi', 'en'])
      expect(cases.filter((c) => c.language === language).length).toBeGreaterThanOrEqual(8);
  });

  it('labels existing products and store documents only', () => {
    const ids = new Set(catalog.PRODUCTS.map((p) => p.id));
    expect(cases.flatMap((c) => c.expect.products ?? []).filter((id) => !ids.has(id))).toEqual([]);
    const known = new Set(storeDocuments.map((d) => d.stem));
    const cited = cases.flatMap((c) => c.expect.citations ?? []);
    expect(cited.filter((label) => !known.has(label))).toEqual([]);
  });

  it('asks unanswerable questions that no document of that domain answers', () => {
    for (const c of cases.filter((x) => x.expect.unanswerable)) {
      expect(c.absentTerms?.length, c.id).toBeGreaterThan(0);
      const corpus = c.domain === 'healthcare' ? documents : storeDocuments;
      for (const term of c.absentTerms!)
        expect(
          corpus.filter((d) => contains(d.text, term)).map((d) => d.stem),
          c.id,
        ).toEqual([]);
    }
  });
});
