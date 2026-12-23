import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Database } from '@careguide/database';
import { hashToken } from '@careguide/domain';
import type { ConfirmActionResult, ReturnResult } from '@careguide/shared';
import { describeError } from '../common/describe-error.js';
import { DATABASE } from '../common/tokens.js';

/** The card that shows the outcome when the conversation is opened again. */
type OutcomePart =
  | { type: 'data-appointment'; data: ConfirmActionResult }
  | { type: 'data-return_result'; data: ReturnResult };

/** Appends confirmation outcomes to the conversation that prepared them. */
@Injectable()
export class ConversationLog {
  private readonly logger = new Logger('ConversationLog');

  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /**
   * The action is already committed when this runs. A failure here must not tell the user
   * that it did not happen; only the card is missing from the history then.
   */
  async recordConfirmation(userId: string, token: string, outcome: OutcomePart): Promise<void> {
    try {
      await this.append(userId, token, outcome);
    } catch (error) {
      this.logger.error(`An outcome is missing from a conversation: ${describeError(error)}`);
    }
  }

  private async append(userId: string, token: string, outcome: OutcomePart): Promise<void> {
    const action = await this.db.pendingAction.findUnique({
      where: { tokenHash: hashToken(token) },
    });
    if (!action?.conversationId || action.userId !== userId) return;
    const conversation = await this.db.conversation.findFirst({
      where: { id: action.conversationId, userId, domain: action.domain },
    });
    if (!conversation) return;
    await this.db.$transaction([
      this.db.message.create({
        data: {
          id: randomUUID(),
          conversationId: conversation.id,
          role: 'assistant',
          parts: [outcome],
          meta: { provider: 'system', model: 'none', mock: false },
        },
      }),
      this.db.conversation.update({
        where: { id: conversation.id },
        data: { updatedAt: new Date() },
      }),
    ]);
  }
}
