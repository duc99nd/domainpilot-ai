import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentObservation } from './agent-suite.js';
import { archiveCheckpoint, hashFiles, loadCheckpoint, saveCheckpoint } from './checkpoint.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'careguide-eval-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const observation: AgentObservation = {
  id: 'a',
  isMock: false,
  observedAt: '2026-12-22T00:00:00.000Z',
  turns: [],
  toolErrors: [],
  appointments: 0,
  requests: [],
};

describe('checkpoints', () => {
  const CONFIG = {
    model: 'm',
    embeddingModel: 'Xenova/multilingual-e5-small',
    requestTimeoutMs: 30_000,
    knowledgeIndexHash: 'k1',
  };

  it('returns finished cases to a run with the same settings', () => {
    const file = join(dir, 'nested', 'run.json');
    const fresh = loadCheckpoint(file, CONFIG, 'abc');
    expect(fresh.observations).toEqual([]);
    fresh.observations.push(observation);
    saveCheckpoint(file, fresh);
    const reordered = Object.fromEntries(Object.entries(CONFIG).reverse());
    // Another commit with the same sources, such as a documentation change, is compatible.
    const resumed = loadCheckpoint(file, reordered, 'def');
    expect(resumed.observations).toEqual([observation]);
    expect(resumed.sourceCommit).toBe('abc');
    expect(readdirSync(join(dir, 'nested'))).toEqual(['run.json']);
  });

  it.each([
    ['embeddingModel', 'Xenova/other-model'],
    ['requestTimeoutMs', 60_000],
    ['knowledgeIndexHash', 'k2'],
    ['model', 'other'],
  ])('refuses to mix cases after a change of %s, and names the change', (name, value) => {
    const file = join(dir, 'run.json');
    saveCheckpoint(file, loadCheckpoint(file, CONFIG, 'abc'));
    const load = () => loadCheckpoint(file, { ...CONFIG, [name]: value }, 'abc');
    expect(load).toThrow('--restart');
    expect(load).toThrow(`${name}: ${CONFIG[name as keyof typeof CONFIG]} → ${value}`);
  });

  it('refuses a checkpoint written before a setting was recorded', () => {
    const file = join(dir, 'run.json');
    saveCheckpoint(file, loadCheckpoint(file, { model: 'm' }, 'abc'));
    expect(() => loadCheckpoint(file, CONFIG, 'abc')).toThrow('requestTimeoutMs: - → 30000');
  });

  it('archives instead of deleting', () => {
    const file = join(dir, 'run.json');
    expect(archiveCheckpoint(file)).toBeNull();
    writeFileSync(file, '{}');
    const archived = archiveCheckpoint(file)!;
    expect(existsSync(file)).toBe(false);
    expect(existsSync(archived)).toBe(true);
  });

  it('changes the hash with the source, but not with tests or generated code', () => {
    mkdirSync(join(dir, 'src', 'generated'), { recursive: true });
    writeFileSync(join(dir, 'src', 'a.ts'), '1');
    writeFileSync(join(dir, 'lock.yaml'), '1');
    const hash = () => hashFiles(dir, ['src', 'lock.yaml']);
    const before = hash();
    writeFileSync(join(dir, 'src', 'a.test.ts'), '1');
    writeFileSync(join(dir, 'src', 'generated', 'b.ts'), '1');
    expect(hash()).toBe(before);
    writeFileSync(join(dir, 'src', 'a.ts'), '2');
    expect(hash()).not.toBe(before);
  });
});
