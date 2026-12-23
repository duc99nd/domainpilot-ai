import { Logger } from '@nestjs/common';
import type { Database } from '@careguide/database';
import { expect, it, vi } from 'vitest';
import { ConversationLog } from './conversation-log.js';

it('does not turn a confirmed action into an error when the history cannot be written', async () => {
  const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  const db = {
    pendingAction: { findUnique: () => Promise.reject(new Error('lost: Alex Marker')) },
  } as unknown as Database;
  const outcome = { type: 'data-appointment', data: {} } as Parameters<
    ConversationLog['recordConfirmation']
  >[2];
  await expect(
    new ConversationLog(db).recordConfirmation('user', 'token', outcome),
  ).resolves.toBeUndefined();
  expect(error).toHaveBeenCalledOnce();
  expect(String(error.mock.calls[0]![0])).not.toContain('Alex');
});
