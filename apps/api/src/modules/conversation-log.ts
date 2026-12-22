import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Database } from '@careguide/database';
import { hashToken } from '@careguide/domain';
import type { ConfirmActionResult } from '@careguide/shared';
import { DATABASE } from '../common/tokens.js';

/** Appends confirmation outcomes to the conversation that prepared them. */
@Injectable()
export class ConversationLog {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async recordConfirmation(
    userId: string,
    token: string,
    result: ConfirmActionResult,
  ): Promise<void> {
    const action = await this.db.pendingAction.findUnique({
      where: { tokenHash: hashToken(token) },
    });
    if (!action?.conversationId || action.userId !== userId) return;
    const conversation = await this.db.conversation.findFirst({
      where: { id: action.conversationId, userId, domain: action.domain },
    });
    if (!conversation) return;
    await this.db.message.create({
      data: {
        id: randomUUID(),
        conversationId: conversation.id,
        role: 'assistant',
        parts: [{ type: 'data-appointment', data: result }],
        meta: { provider: 'system', model: 'none', mock: false },
      },
    });
    await this.db.conversation.update({
      where: { id: conversation.id },
      data: { updatedAt: new Date() },
    });
  }
}
