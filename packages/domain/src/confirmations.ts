import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Database, Prisma } from '@careguide/database';
import type { DomainId } from '@careguide/shared';
import { z } from 'zod';
import { DomainError } from './errors.js';

export type Tx = Prisma.TransactionClient;
type ActionKind = Prisma.PendingActionCreateInput['kind'];

export interface Clock {
  now(): Date;
}
export const systemClock: Clock = { now: () => new Date() };

/** Without the letters and digits that are easy to mix up (I, O, 0, 1). */
const REFERENCE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function randomReference(prefix: string, length: number): string {
  let code = '';
  for (const byte of randomBytes(length)) code += REFERENCE_ALPHABET[byte % 32];
  return `${prefix}-${code}`;
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** Bookkeeping kept next to the payload of an action. */
const OutcomeSchema = z.object({
  /** Record that the action produced; makes a repeated confirmation return it again. */
  resultId: z.string().optional(),
  /** Name of `resultId` in rows written before the store domain existed. */
  resultAppointmentId: z.string().optional(),
  cancelled: z.boolean().optional(),
});

interface ConfirmHandlers<Payload> {
  /** What this domain stores. Anything else is treated like an unknown token. */
  payload: z.ZodType<Payload>;
  /** Checks the user's input. A failure leaves the confirmation usable. */
  validate?: (payload: Payload) => void;
  /** Runs once, inside the transaction that consumes the token. Returns the record's id. */
  execute(tx: Tx, payload: Payload, actionId: string, now: Date): Promise<string>;
}

class ReplaySignal extends Error {}

/**
 * Human confirmation of prepared actions, shared by every domain:
 *  - `create` stores a short-lived, single-use token; only its SHA-256 hash is persisted;
 *  - a token works for its own user and its own domain, and looks unknown to anyone else;
 *  - `confirm` consumes the token and runs the action in one transaction, so concurrent
 *    requests execute it once and repeated ones get the first result back;
 *  - confirmations of one user run one after another (row lock on the user), so limits
 *    that span several rows also hold under concurrency.
 */
export class Confirmations {
  constructor(
    private readonly db: Database,
    private readonly domain: DomainId,
    private readonly ttlMinutes: number,
    private readonly clock: Clock,
  ) {}

  async create<Payload extends { kind: ActionKind }>(
    userId: string,
    payload: Payload,
    conversationId?: string,
  ): Promise<{ token: string; expiresAt: Date }> {
    if (conversationId) await this.assertConversation(userId, conversationId);
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(this.clock.now().getTime() + this.ttlMinutes * 60_000);
    await this.db.pendingAction.create({
      data: {
        id: randomUUID(),
        userId,
        domain: this.domain,
        conversationId: conversationId ?? null,
        kind: payload.kind,
        payload: payload as unknown as Prisma.InputJsonValue,
        tokenHash: hashToken(token),
        expiresAt,
      },
    });
    return { token, expiresAt };
  }

  async confirm<Payload>(
    userId: string,
    token: string,
    handlers: ConfirmHandlers<Payload>,
  ): Promise<{ payload: Payload; resultId: string; replayed: boolean }> {
    const now = this.clock.now();
    const action = await this.find(userId, token);
    const parsed = handlers.payload.safeParse(action.payload);
    if (!parsed.success) throw new DomainError('CONFIRMATION_INVALID', 'Confirmation not found');
    const payload = parsed.data;
    if (action.consumedAt) return this.replay(payload, action.payload);
    if (action.expiresAt <= now)
      throw new DomainError('CONFIRMATION_EXPIRED', 'This confirmation has expired');
    handlers.validate?.(payload);

    try {
      const resultId = await this.db.$transaction(async (tx) => {
        await this.lockUser(tx, userId);
        // Claim the confirmation. Only one concurrent request can win this update.
        const claimed = await tx.pendingAction.updateMany({
          where: { id: action.id, consumedAt: null },
          data: { consumedAt: now },
        });
        if (claimed.count === 0) throw new ReplaySignal();
        const id = await handlers.execute(tx, payload, action.id, now);
        await tx.pendingAction.update({
          where: { id: action.id },
          data: { payload: { ...(action.payload as object), resultId: id } },
        });
        return id;
      });
      return { payload, resultId, replayed: false };
    } catch (error) {
      if (!(error instanceof ReplaySignal)) throw error;
      const fresh = await this.db.pendingAction.findUniqueOrThrow({ where: { id: action.id } });
      return this.replay(payload, fresh.payload);
    }
  }

  /**
   * The user declined: the token can no longer be confirmed, even by a request that
   * was sent earlier. Declining twice is fine; declining an executed action is not.
   */
  async cancel(userId: string, token: string): Promise<void> {
    const action = await this.find(userId, token);
    await this.db.$transaction(async (tx) => {
      await this.lockUser(tx, userId);
      const claimed = await tx.pendingAction.updateMany({
        where: { id: action.id, consumedAt: null },
        data: {
          consumedAt: this.clock.now(),
          payload: { ...(action.payload as object), cancelled: true },
        },
      });
      if (claimed.count > 0) return;
      const fresh = await tx.pendingAction.findUniqueOrThrow({ where: { id: action.id } });
      if (!OutcomeSchema.parse(fresh.payload).cancelled)
        throw new DomainError('CONFIRMATION_USED', 'This action has already been confirmed');
    });
  }

  private replay<Payload>(payload: Payload, stored: unknown) {
    const outcome = OutcomeSchema.parse(stored);
    if (outcome.cancelled)
      throw new DomainError('CONFIRMATION_CANCELLED', 'This confirmation was dismissed');
    const resultId = outcome.resultId ?? outcome.resultAppointmentId;
    if (!resultId)
      throw new DomainError('CONFIRMATION_USED', 'This confirmation is already being processed');
    return { payload, resultId, replayed: true };
  }

  /** A token of another user or another domain is indistinguishable from an unknown one. */
  private async find(userId: string, token: string) {
    const action = await this.db.pendingAction.findUnique({
      where: { tokenHash: hashToken(token) },
    });
    if (!action || action.userId !== userId || action.domain !== this.domain)
      throw new DomainError('CONFIRMATION_INVALID', 'Confirmation not found');
    return action;
  }

  /** The outcome is written to this conversation later, so it must be the user's own. */
  private async assertConversation(userId: string, id: string): Promise<void> {
    const conversation = await this.db.conversation.findFirst({ where: { id, userId } });
    if (!conversation) throw new DomainError('NOT_FOUND', 'Conversation not found');
    if (conversation.domain !== this.domain)
      throw new DomainError('DOMAIN_MISMATCH', 'This conversation belongs to another assistant');
  }

  /**
   * A limit counted over several rows cannot be expressed as a unique or exclusion
   * constraint: without this lock two transactions could both count two appointments
   * and both add a third. Under READ COMMITTED every statement after the lock sees what
   * the previous holder committed. NO KEY UPDATE does not block foreign-key checks, so
   * chat messages of the same user are unaffected; other users never wait.
   */
  private async lockUser(tx: Tx, userId: string): Promise<void> {
    await lockUser(tx, userId);
  }
}

export async function lockUser(tx: Tx, userId: string): Promise<void> {
  await tx.$queryRaw`SELECT 1 FROM "demo_users" WHERE "id" = ${userId}::uuid FOR NO KEY UPDATE`;
}
