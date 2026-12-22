import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import type { AgentObservation } from './agent-suite.js';
import type { StopReason } from './quota.js';

/** Raise when recorded observations change shape or meaning, so that old ones are not reused. */
const OBSERVATION_FORMAT = 2;

/** One process that worked on a run. */
export interface RunSession {
  startedAt: string;
  finishedAt: string;
  completedCases: number;
  /** Requests sent, including those of a case that was cut off and discarded. */
  apiRequests: number;
  stopped: StopReason | null;
}

/** Every setting that can change what the model sees, how it answers or what is recorded. */
export type RunConfig = Record<string, string | number | null>;

export function fingerprint(config: RunConfig): string {
  const entries = Object.entries({ ...config, observationFormat: OBSERVATION_FORMAT }).sort(
    ([a], [b]) => (a < b ? -1 : 1),
  );
  return createHash('sha256').update(JSON.stringify(entries)).digest('hex').slice(0, 16);
}

export interface Checkpoint {
  /** Identifies the system, the dataset and the settings the model was tested with. */
  fingerprint: string;
  config: RunConfig;
  /** Commit at the start of the run, for information; the config holds the source hash. */
  sourceCommit: string;
  sessions: RunSession[];
  /** Raw observations, not scores: a scoring fix needs no new model calls. */
  observations: AgentObservation[];
}

/** Hash of file contents, independent of commits, so documentation changes do not matter. */
export function hashFiles(root: string, paths: readonly string[], skip = /generated|\.test\.ts$/) {
  const hash = createHash('sha256');
  for (const path of paths) {
    const full = join(root, path);
    const files = path.includes('.')
      ? [path]
      : (
          readdirSync(full, { recursive: true, withFileTypes: true }) as Array<{
            name: string;
            parentPath: string;
            isFile(): boolean;
          }>
        )
          .filter((entry) => entry.isFile())
          .map((entry) => join(entry.parentPath, entry.name).slice(root.length))
          .sort();
    for (const file of files) {
      if (skip.test(file)) continue;
      hash
        .update(file)
        .update('\0')
        .update(readFileSync(join(root, file)))
        .update('\0');
    }
  }
  return hash.digest('hex').slice(0, 16);
}

export function loadCheckpoint(file: string, config: RunConfig, sourceCommit: string): Checkpoint {
  const expected = fingerprint(config);
  if (!existsSync(file))
    return { fingerprint: expected, config, sourceCommit, sessions: [], observations: [] };
  const saved = JSON.parse(readFileSync(file, 'utf8')) as Checkpoint;
  if (saved.fingerprint !== expected) {
    const names = [...new Set([...Object.keys(saved.config), ...Object.keys(config)])];
    const changed = names
      .filter((name) => saved.config[name] !== config[name])
      .map((name) => `${name}: ${saved.config[name] ?? '-'} → ${config[name] ?? '-'}`);
    throw new Error(
      `${file} belongs to a run with other settings, so its cases cannot be mixed with new ones ` +
        `(${changed.join(', ') || 'format'}). Pass --restart to archive it and start over.`,
    );
  }
  return saved;
}

/**
 * Read a finished or paused run to score it again. Unlike a resumed run it may
 * come from older source code, because nothing new is added to it. The dataset
 * must be the same: its expectations are what the scores mean.
 */
export function readCheckpoint(file: string, datasetHash: string): Checkpoint {
  if (!existsSync(file)) throw new Error(`Nothing to score: there is no checkpoint ${file}`);
  const saved = JSON.parse(readFileSync(file, 'utf8')) as Checkpoint;
  if (saved.fingerprint !== fingerprint(saved.config))
    throw new Error(`${file} was written by another version of the evaluation`);
  if (saved.config['datasetHash'] !== datasetHash)
    throw new Error(`${file} belongs to another version of the dataset`);
  return saved;
}

/** Replace the file in one step, so an interruption cannot leave half a checkpoint. */
export function saveCheckpoint(file: string, checkpoint: Checkpoint): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, `${JSON.stringify(checkpoint, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
}

/** Keep the old run next to the new one; paid-for or quota-limited results are never deleted. */
export function archiveCheckpoint(file: string, now = new Date()): string | null {
  if (!existsSync(file)) return null;
  const archived = file.replace(/\.json$/, `.${now.toISOString().replace(/[:.]/g, '-')}.json`);
  renameSync(file, archived);
  return archived;
}
