import { createHash, randomBytes } from 'node:crypto';

export interface OAuthTransaction {
  state: string;
  verifier: string;
  challenge: string;
  userId: string;
  provider: string;
  returnTo: 'settings' | 'assistant';
  expiresAt: number;
}

/**
 * Sign-ins in progress, in the memory of this process. Each belongs to one session, works
 * once and expires. The verifier stays here: whoever sees the callback address cannot use it.
 */
export class OAuthTransactions {
  private readonly open = new Map<string, OAuthTransaction>();

  constructor(
    private readonly ttlMs = 10 * 60_000,
    private readonly now: () => number = Date.now,
    private readonly max = 200,
  ) {}

  begin(
    input: Pick<OAuthTransaction, 'userId' | 'provider' | 'returnTo'>,
  ): OAuthTransaction | null {
    for (const [state, t] of this.open)
      if (t.expiresAt <= this.now() || t.userId === input.userId) this.open.delete(state);
    if (this.open.size >= this.max) return null;
    const verifier = randomBytes(32).toString('base64url');
    const transaction = {
      ...input,
      state: randomBytes(32).toString('base64url'),
      verifier,
      challenge: createHash('sha256').update(verifier).digest('base64url'),
      expiresAt: this.now() + this.ttlMs,
    };
    this.open.set(transaction.state, transaction);
    return transaction;
  }

  /** The visitor does not want a connection any more. */
  cancel(userId: string): void {
    for (const [state, t] of this.open) if (t.userId === userId) this.open.delete(state);
  }

  /** Removes the transaction before it is checked, so a second callback always fails. */
  consume(state: string, userId: string): OAuthTransaction | null {
    const transaction = this.open.get(state);
    // Somebody else's callback must not end a sign-in that is still going on.
    if (!transaction || transaction.userId !== userId) return null;
    this.open.delete(transaction.state);
    return transaction.expiresAt > this.now() ? transaction : null;
  }
}
