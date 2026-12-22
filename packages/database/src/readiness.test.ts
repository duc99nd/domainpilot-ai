import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { LATEST_MIGRATION } from './readiness.js';

it('the readiness check expects the newest migration', () => {
  const folder = fileURLToPath(new URL('../prisma/migrations', import.meta.url));
  const names = readdirSync(folder, { withFileTypes: true }).filter((e) => e.isDirectory());
  expect(LATEST_MIGRATION).toBe(
    names
      .map((e) => e.name)
      .sort()
      .at(-1),
  );
});
