import type { Database } from '@careguide/database';
import { maintainDemo } from '@careguide/database';
import { beforeEach, expect, it, vi } from 'vitest';
import type { AppConfig } from '../config.js';
import { UpkeepMiddleware } from './upkeep.js';

vi.mock('@careguide/database', () => ({ maintainDemo: vi.fn() }));
const maintain = vi.mocked(maintainDemo);
const upkeep = () => new UpkeepMiddleware({} as Database, { RETENTION_DAYS: 7 } as AppConfig);
beforeEach(() => maintain.mockReset().mockResolvedValue(null));

it('uses the retention of the settings and runs once per local day', async () => {
  const task = upkeep();
  const evening = new Date('2026-12-22T16:59:00Z');
  await task.run(evening);
  await task.run(evening);
  expect(maintain).toHaveBeenCalledTimes(1);
  expect(maintain.mock.calls[0]![1]).toEqual({ now: evening, retentionDays: 7 });
  // Midnight in Vietnam.
  await task.run(new Date('2026-12-22T17:01:00Z'));
  expect(maintain).toHaveBeenCalledTimes(1);
  await task.run(new Date('2026-12-22T17:10:00Z'));
  expect(maintain).toHaveBeenCalledTimes(2);
});

it('tries again after a failure, but not at once', async () => {
  const task = upkeep();
  maintain.mockRejectedValueOnce(new Error('asleep'));
  await task.run(new Date('2026-12-22T05:00:00Z'));
  await task.run(new Date('2026-12-22T05:05:00Z'));
  expect(maintain).toHaveBeenCalledTimes(1);
  await task.run(new Date('2026-12-22T05:11:00Z'));
  expect(maintain).toHaveBeenCalledTimes(2);
});
