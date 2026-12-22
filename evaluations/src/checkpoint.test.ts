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
  it('returns finished cases to a run with the same fingerprint only', () => {
    const file = join(dir, 'nested', 'run.json');
    const fresh = loadCheckpoint(file, 'v1', { model: 'm' });
    expect(fresh.observations).toEqual([]);
    fresh.observations.push(observation);
    saveCheckpoint(file, fresh);
    expect(loadCheckpoint(file, 'v1', {}).observations).toEqual([observation]);
    expect(() => loadCheckpoint(file, 'v2', {})).toThrow('--restart');
    expect(readdirSync(join(dir, 'nested'))).toEqual(['run.json']);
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
