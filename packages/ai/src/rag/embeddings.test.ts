import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEmbeddingProvider } from './embeddings.js';

afterEach(() => vi.unstubAllGlobals());

describe('local embeddings in offline mode', () => {
  it('fail with instructions instead of contacting the model hub', async () => {
    const fetch = vi.fn(() => Promise.reject(new Error('no network in tests')));
    vi.stubGlobal('fetch', fetch);
    const cacheDir = mkdtempSync(join(tmpdir(), 'careguide-models-'));
    try {
      const provider = await createEmbeddingProvider({
        provider: 'local',
        offline: true,
        cacheDir,
      });
      await expect(provider!.embedQuery('hello')).rejects.toThrow('pnpm ai:ingest');
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      rmSync(cacheDir, { recursive: true, force: true });
    }
    // The first import loads the native library, which takes long on a busy machine.
  }, 30_000);
});
