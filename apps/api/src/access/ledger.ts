import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { CallRefusedError, type CallResult, type UnknownReason } from '@careguide/ai';
import type { Database, Prisma } from '@careguide/database';
import { describeError } from '../common/describe-error.js';

/**
 * Who may send a request that costs money, and what was spent.
 *
 * Every limit is counted from the rows themselves, never from a separate counter, so nothing
 * can drift and nothing has to be reset at midnight or when a grant expires. All decisions run
 * one after the other under one database lock, in short transactions without network calls.
 */

export type Payer = 'owner' | 'visitor';

export interface AccessLimits {
  turnsPerInvitation: number;
  grantMs: number;
  callsPerTurn: number;
  /** Counted turns in the sponsored mode, per client address and UTC day. */
  ownerTurnsPerIpDay: number;
  ownerCallsPerDay: number;
  ownerCallsPerMonth: number;
  ownerBudgetNano: number;
  /** The most one request can cost with the sponsored model. */
  ownerMaxCallNano: number;
  visitorCallsPerConnection: number;
  visitorCallsPerSessionDay: number;
  visitorCallsPerIpDay: number;
  activeTurnsPerSession: number;
  activeTurns: number;
  leaseMs: number;
}

export interface TurnRequest {
  userId: string;
  clientTurnId: string;
  inputDigest: string;
  ipId: string;
  payer: Payer;
  /** Only for the visitor. */
  connection?: { id: string; maxCostNano: number; nextCallNano: number };
}

export interface AdmittedTurn {
  id: string;
  payer: Payer;
  userId: string;
  ipId: string;
  invitationId: string | null;
  connection: { id: string; maxCostNano: number } | null;
}

export interface GrantStatus {
  id: string;
  state: 'active' | 'expired' | 'exhausted' | 'revoked';
  turnsLeft: number;
  turnLimit: number;
  expiresAt: Date;
}

export interface ConnectionUsage {
  calls: number;
  spentNano: number;
  inputTokens: number | null;
  outputTokens: number | null;
  unknownCalls: number;
}

/** A request whose real cost nobody has confirmed. Its full reservation counts as spent. */
export interface UnresolvedCall {
  id: string;
  payer: Payer;
  provider: string;
  model: string;
  reason: string;
  createdAt: Date;
  reservedNano: number;
}

type Tx = Prisma.TransactionClient;

/** Any number; it only has to be the same in every process. */
const LOCK_KEY = 7_120_427;
const MINUTE = 60_000;
/**
 * The owner's payments stop when this many requests of a month wait for `reconcile`. One Stop
 * or one timeout must not switch the mode off for everybody, but many of them need a look.
 */
export const MAX_UNRESOLVED_OWNER_CALLS = 10;
/** Failures after which the provider may or may not have charged. */
const AMBIGUOUS: UnknownReason[] = [
  'cancelled',
  'timeout',
  'network',
  'server',
  'missing_usage',
  'model_mismatch',
];

const deny = (code: string, retryAfterMs: number | null = null) =>
  new CallRefusedError(code, retryAfterMs);

const startOfDay = (now: Date) =>
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
const startOfMonth = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
const untilTomorrow = (now: Date) => startOfDay(now).getTime() + 86_400_000 - now.getTime();

// Letters and digits that are not mistaken for each other.
const CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** 125 random bits as five groups of five characters. */
export function newInvitationCode(): string {
  const chars = [...randomBytes(25)].map((byte) => CODE_ALPHABET[byte & 31]);
  return (chars.join('').match(/.{5}/g) ?? []).join('-');
}

/** Accepts lower case, missing dashes and the usual confusions. */
export function invitationDigest(code: string): string {
  const canonical = code
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
  return createHash('sha256').update(`invitation:${canonical}`).digest('hex');
}

/** How long a failure pauses the owner's payments; null means until the owner resumes them. */
function ownerPause(reason: UnknownReason, retryAfterMs: number | null): number | null | undefined {
  switch (reason) {
    // Every visitor can press Stop, so that must not switch the mode off for the others.
    // The reservation of the call stays, which keeps the budget safe.
    // One stopped or flagged message says nothing about the messages of the others.
    case 'cancelled':
    case 'forbidden':
      return undefined;
    case 'rate_limit':
      return retryAfterMs ?? MINUTE;
    // A rejected request may be the fault of one message or of a setting, so try again later.
    case 'rejected':
    case 'timeout':
    case 'network':
    case 'server':
      return 10 * MINUTE;
    default:
      return null;
  }
}

export class AiLedger {
  private readonly logger = new Logger('AiLedger');

  constructor(
    private readonly db: Database,
    private readonly limits: AccessLimits,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Create an invitation. The code is returned once and only its digest is stored. */
  async issue(input: { label?: string; validForMs: number }) {
    const code = newInvitationCode();
    const invitation = await this.db.aiInvitation.create({
      data: {
        id: randomUUID(),
        codeDigest: invitationDigest(code),
        label: input.label ?? null,
        turnLimit: this.limits.turnsPerInvitation,
        createdAt: this.now(),
        expiresAt: new Date(this.now().getTime() + input.validForMs),
      },
    });
    return { id: invitation.id, code, expiresAt: invitation.expiresAt };
  }

  /** Also ends a grant that is already in use: its next request is refused. */
  async revoke(id: string): Promise<boolean> {
    const { count } = await this.db.aiInvitation.updateMany({
      where: { id, revokedAt: null },
      data: { revokedAt: this.now() },
    });
    return count > 0;
  }

  /**
   * Turn an invitation into a grant of this session. Nothing is used up when the owner cannot
   * pay for all of its turns at the moment, or when the code was typed twice.
   */
  async redeem(input: { code: string; userId: string; ipId: string }): Promise<GrantStatus> {
    return this.locked(async (tx) => {
      const now = this.now();
      await this.assertRunning(tx, 'owner');
      const invitation = await tx.aiInvitation.findUnique({
        where: { codeDigest: invitationDigest(input.code) },
      });
      if (!invitation || invitation.revokedAt) throw deny('INVITATION_INVALID');
      if (invitation.redeemedAt) {
        // The same browser sent it again: show the grant as it is, without a new start.
        if (invitation.redeemedBy === input.userId) return this.statusOf(tx, invitation);
        throw deny('INVITATION_INVALID');
      }
      if (invitation.expiresAt <= now) throw deny('INVITATION_INVALID');
      const current = await this.latestGrant(tx, input.userId);
      if (current?.state === 'active') throw deny('INVITATION_UNAVAILABLE');
      await this.assertCapacity(tx, invitation.turnLimit, input.ipId);
      const redeemed = await tx.aiInvitation.update({
        where: { id: invitation.id },
        data: {
          redeemedAt: now,
          redeemedBy: input.userId,
          redeemedIpId: input.ipId,
          grantExpiresAt: new Date(now.getTime() + this.limits.grantMs),
        },
      });
      return this.statusOf(tx, redeemed);
    });
  }

  /** The grant of a session, and why the owner could not fund a new one. */
  async ownerStatus(input: { userId: string; ipId: string }) {
    return this.locked(async (tx) => {
      const grant = await this.latestGrant(tx, input.userId);
      let reason: string | null = null;
      try {
        await this.assertRunning(tx, 'owner');
        if (grant?.state === 'active') await this.assertOwnerCall(tx);
        else await this.assertCapacity(tx, this.limits.turnsPerInvitation, input.ipId);
      } catch (error) {
        if (!(error instanceof CallRefusedError)) throw error;
        reason = error.code;
      }
      return { grant, reason };
    });
  }

  async visitorStatus(input: { userId: string; ipId: string }): Promise<string | null> {
    return this.locked(async (tx) => {
      try {
        await this.assertRunning(tx, 'visitor');
        await this.assertVisitorDay(tx, input.userId, input.ipId);
        return null;
      } catch (error) {
        if (error instanceof CallRefusedError) return error.code;
        throw error;
      }
    });
  }

  async connectionUsage(connectionId: string): Promise<ConnectionUsage> {
    const rows = await this.db.aiDispatch.findMany({
      where: { connectionId, status: { not: 'RELEASED' } },
    });
    const sum = (field: 'inputTokens' | 'outputTokens') =>
      rows.some((r) => r[field] !== null) ? rows.reduce((n, r) => n + (r[field] ?? 0), 0) : null;
    return {
      calls: rows.length,
      spentNano: rows.reduce((n, r) => n + Number(r.costNano ?? r.reservedNano), 0),
      inputTokens: sum('inputTokens'),
      outputTokens: sum('outputTokens'),
      unknownCalls: rows.filter((r) => r.status !== 'SETTLED').length,
    };
  }

  /**
   * Accept a submission before anything is stored or streamed. Checks what its first request
   * would need, and claims the id of the submission and one of the slots for running turns.
   */
  async admit(request: TurnRequest): Promise<AdmittedTurn> {
    return this.locked(async (tx) => {
      const now = this.now();
      const { userId, clientTurnId, payer } = request;
      const known = await tx.aiTurn.findUnique({
        where: { userId_clientTurnId: { userId, clientTurnId } },
      });
      if (known) {
        if (known.inputDigest !== request.inputDigest) throw deny('AI_TURN_KEY_REUSED');
        const running = !known.endedAt && known.leaseExpiresAt > now;
        throw deny(running ? 'AI_TURN_IN_PROGRESS' : 'AI_TURN_DUPLICATE');
      }
      await this.assertRunning(tx, payer);

      const running = { endedAt: null, leaseExpiresAt: { gt: now } };
      if (
        (await tx.aiTurn.count({ where: { ...running, userId } })) >=
          this.limits.activeTurnsPerSession ||
        (await tx.aiTurn.count({ where: running })) >= this.limits.activeTurns
      )
        throw deny('AI_BUSY', 5000);

      let invitationId: string | null = null;
      if (payer === 'owner') {
        const grant = await this.activeGrant(tx, userId);
        await this.assertNewOwnerTurn(tx, grant, request.ipId);
        await this.assertOwnerCall(tx);
        invitationId = grant.id;
      } else {
        const { connection } = request;
        if (!connection) throw deny('BYOK_NOT_CONNECTED');
        await this.assertVisitorDay(tx, userId, request.ipId);
        await this.assertConnection(tx, connection, connection.nextCallNano);
      }
      const turn = await tx.aiTurn.create({
        data: {
          id: randomUUID(),
          payer,
          userId,
          clientTurnId,
          inputDigest: request.inputDigest,
          invitationId,
          connectionId: request.connection?.id ?? null,
          ipId: request.ipId,
          startedAt: now,
          leaseExpiresAt: new Date(now.getTime() + this.limits.leaseMs),
        },
      });
      return {
        id: turn.id,
        payer,
        userId,
        ipId: request.ipId,
        invitationId,
        connection: request.connection ?? null,
      };
    });
  }

  /**
   * Permission for one request, asked right before it leaves. Repeats every check, because the
   * grant, the budget or an emergency stop may have changed since the turn started.
   */
  async reserve(
    turn: AdmittedTurn,
    call: { reserveNano: number; provider: string; model: string },
  ): Promise<string> {
    return this.locked(async (tx) => {
      const now = this.now();
      await this.assertRunning(tx, turn.payer);
      const row = await tx.aiTurn.findUnique({ where: { id: turn.id } });
      if (!row || row.endedAt || row.leaseExpiresAt <= now) throw deny('AI_BUSY');
      // Its address has another pseudonym today, so the limits of the day would not see it.
      if (row.startedAt < startOfDay(now)) throw deny('AI_BUSY');
      const calls = await tx.aiDispatch.count({
        where: { turnId: turn.id, status: { not: 'RELEASED' } },
      });
      if (calls >= this.limits.callsPerTurn) throw deny('AI_BUSY');

      if (turn.payer === 'owner') {
        // A turn that already counts may finish its requests, even if it is the last one.
        const grant = await this.activeGrant(tx, turn.userId, row.countedAt !== null);
        if (grant.id !== turn.invitationId) throw deny('GRANT_REQUIRED');
        if (!row.countedAt) await this.assertNewOwnerTurn(tx, grant, turn.ipId);
        await this.assertOwnerCall(tx, call.reserveNano);
      } else {
        await this.assertVisitorDay(tx, turn.userId, turn.ipId);
        await this.assertConnection(tx, turn.connection!, call.reserveNano);
      }
      if (!row.countedAt)
        await tx.aiTurn.update({ where: { id: turn.id }, data: { countedAt: now } });
      const dispatch = await tx.aiDispatch.create({
        data: {
          id: randomUUID(),
          turnId: turn.id,
          payer: turn.payer,
          userId: turn.userId,
          ipId: turn.ipId,
          connectionId: turn.connection?.id ?? null,
          provider: call.provider,
          model: call.model,
          status: 'RESERVED',
          reservedNano: BigInt(call.reserveNano),
          createdAt: now,
        },
      });
      return dispatch.id;
    });
  }

  /** The request never left the server: give back the reservation, and the turn if it was the first. */
  async release(dispatchId: string): Promise<void> {
    await this.locked(async (tx) => {
      const { count } = await tx.aiDispatch.updateMany({
        where: { id: dispatchId, status: 'RESERVED' },
        data: { status: 'RELEASED', settledAt: this.now() },
      });
      if (count === 0) return;
      const { turnId } = await tx.aiDispatch.findUniqueOrThrow({ where: { id: dispatchId } });
      const sent = await tx.aiDispatch.count({ where: { turnId, status: { not: 'RELEASED' } } });
      if (sent === 0) await tx.aiTurn.update({ where: { id: turnId }, data: { countedAt: null } });
    });
  }

  async settle(dispatchId: string, result: CallResult): Promise<void> {
    await this.locked(async (tx) => {
      const now = this.now();
      const known = result.kind === 'metered';
      const { count } = await tx.aiDispatch.updateMany({
        where: { id: dispatchId, status: 'RESERVED' },
        data: {
          status: known ? 'SETTLED' : 'UNKNOWN',
          reason: known ? (result.breach ?? null) : result.reason,
          costNano: known ? BigInt(result.costNano) : null,
          inputTokens: known ? result.inputTokens : null,
          outputTokens: known ? result.outputTokens : null,
          settledAt: now,
        },
      });
      const dispatch = await tx.aiDispatch.findUniqueOrThrow({ where: { id: dispatchId } });
      // The owner may have closed it by hand before a late result came in. The amount stays,
      // but what the result says about the key or the price still counts.
      if (count === 0 && !dispatch.reason?.startsWith('reconciled:')) return;
      // The connection of a visitor is paused where it lives, in the memory of the process.
      if (dispatch.payer !== 'owner') return;
      // More than the upper bound means that the price or the counting is wrong.
      const pause = known
        ? result.breach
          ? null
          : undefined
        : ownerPause(result.reason, result.retryAfterMs);
      if (pause === undefined) return;
      const until = pause === null ? null : new Date(now.getTime() + pause);
      const reason = known ? result.breach! : result.reason;
      const current = await tx.aiSwitch.findUnique({ where: { scope: 'owner:auto' } });
      // A pause never replaces a longer one, or one that waits for the owner.
      if (current && (!current.until || (until && until <= current.until))) return;
      await tx.aiSwitch.upsert({
        where: { scope: 'owner:auto' },
        create: { scope: 'owner:auto', reason, until, updatedAt: now },
        update: { reason, until, updatedAt: now },
      });
    });
  }

  /** Requests without a confirmed cost, oldest first: failed ones, and those lost in a crash. */
  async unresolved(): Promise<UnresolvedCall[]> {
    const rows = await this.db.aiDispatch.findMany({
      where: this.unresolvedWhere(),
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((r) => ({
      id: r.id,
      payer: r.payer as Payer,
      provider: r.provider,
      model: r.model,
      reason: r.reason ?? 'no_result',
      createdAt: r.createdAt,
      reservedNano: Number(r.reservedNano),
    }));
  }

  /**
   * Record what the owner found in the account of the provider. Without an amount the full
   * reservation is accepted as the cost. By its id, a request that the provider refused can be
   * closed too. Returns how many requests were closed.
   */
  async reconcile(id: string, costNano: number | null): Promise<number> {
    return this.locked(async (tx) => {
      const rows = await tx.aiDispatch.findMany({
        where:
          id === 'all'
            ? this.unresolvedWhere()
            : { id, OR: [{ status: 'UNKNOWN' }, this.unresolvedWhere()] },
      });
      for (const row of rows)
        await tx.aiDispatch.update({
          where: { id: row.id },
          data: {
            status: 'SETTLED',
            reason: `reconciled:${row.reason ?? 'no_result'}`,
            costNano: costNano === null ? row.reservedNano : BigInt(costNano),
            settledAt: this.now(),
          },
        });
      return rows.length;
    });
  }

  async endTurn(turnId: string): Promise<void> {
    await this.db.aiTurn.updateMany({
      where: { id: turnId, endedAt: null },
      data: { endedAt: this.now() },
    });
  }

  async pause(scope: 'all' | Payer, reason: string): Promise<void> {
    await this.locked(async (tx) => {
      const data = { reason, until: null, updatedAt: this.now() };
      await tx.aiSwitch.upsert({ where: { scope }, create: { scope, ...data }, update: data });
    });
  }

  /** End a stop. For `all`, those that the server set by itself end too. Returns what remains. */
  async resume(scope: 'all' | Payer): Promise<string[]> {
    return this.locked(async (tx) => {
      const automatic = scope === 'all' ? { endsWith: ':auto' } : `${scope}:auto`;
      await tx.aiSwitch.deleteMany({ where: { OR: [{ scope }, { scope: automatic }] } });
      return (await tx.aiSwitch.findMany({ orderBy: { scope: 'asc' } })).map((s) => s.scope);
    });
  }

  /** Totals for the owner's command line. Never sent to a browser. */
  async report() {
    const now = this.now();
    const [switches, day, month, spent, open] = await Promise.all([
      this.db.aiSwitch.findMany(),
      this.db.aiDispatch.groupBy({
        by: ['payer'],
        where: { createdAt: { gte: startOfDay(now) }, status: { not: 'RELEASED' } },
        _count: { _all: true },
      }),
      this.db.aiDispatch.groupBy({
        by: ['payer'],
        where: { createdAt: { gte: startOfMonth(now) }, status: { not: 'RELEASED' } },
        _count: { _all: true },
      }),
      this.ownerSpent(this.db, now),
      this.db.aiDispatch.groupBy({
        by: ['status', 'reason'],
        where: { payer: 'owner', createdAt: { gte: startOfMonth(now) } },
        _count: { _all: true },
      }),
    ]);
    const counts = (rows: Array<{ payer: string; _count: { _all: number } }>) =>
      Object.fromEntries(rows.map((r) => [r.payer, r._count._all]));
    return {
      switches: switches.map(({ scope, reason, until }) => ({ scope, reason, until })),
      callsToday: counts(day),
      callsThisMonth: counts(month),
      ownerSpentUsd: spent / 1e9,
      ownerBudgetUsd: this.limits.ownerBudgetNano / 1e9,
      ownerCalls: open.map((r) => ({ status: r.status, reason: r.reason, calls: r._count._all })),
    };
  }

  private async locked<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
    try {
      return await this.db.$transaction(
        async (tx) => {
          // A statement of its own: later statements then see what the previous holder wrote.
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(${LOCK_KEY}::bigint)`;
          return work(tx);
        },
        { isolationLevel: 'ReadCommitted', maxWait: 5000, timeout: 5000 },
      );
    } catch (error) {
      if (error instanceof CallRefusedError) throw error;
      // Visitors see one reason. A missing migration must not look like a short outage here.
      this.logger.error(`The ledger failed: ${describeError(error)}`);
      throw new CallRefusedError('AI_STORE_UNAVAILABLE');
    }
  }

  private async assertRunning(tx: Tx, payer: Payer): Promise<void> {
    const now = this.now();
    const [stop] = await tx.aiSwitch.findMany({
      where: {
        scope: { in: ['all', payer, `${payer}:auto`] },
        OR: [{ until: null }, { until: { gt: now } }],
      },
      orderBy: { until: { sort: 'desc', nulls: 'first' } },
      take: 1,
    });
    if (stop) throw deny('AI_PAUSED', stop.until ? stop.until.getTime() - now.getTime() : null);
  }

  private async statusOf(
    tx: Tx,
    invitation: {
      id: string;
      turnLimit: number;
      revokedAt: Date | null;
      grantExpiresAt: Date | null;
    },
  ): Promise<GrantStatus> {
    const used = await tx.aiTurn.count({
      where: { invitationId: invitation.id, countedAt: { not: null } },
    });
    const turnsLeft = Math.max(0, invitation.turnLimit - used);
    const expiresAt = invitation.grantExpiresAt!;
    const state = invitation.revokedAt
      ? 'revoked'
      : turnsLeft === 0
        ? 'exhausted'
        : expiresAt <= this.now()
          ? 'expired'
          : 'active';
    return { id: invitation.id, state, turnsLeft, turnLimit: invitation.turnLimit, expiresAt };
  }

  private async latestGrant(tx: Tx, userId: string): Promise<GrantStatus | null> {
    const invitation = await tx.aiInvitation.findFirst({
      where: { redeemedBy: userId },
      orderBy: { redeemedAt: 'desc' },
    });
    return invitation && this.statusOf(tx, invitation);
  }

  private async activeGrant(tx: Tx, userId: string, turnCounted = false): Promise<GrantStatus> {
    const grant = await this.latestGrant(tx, userId);
    if (!grant) throw deny('GRANT_REQUIRED');
    if (grant.state === 'revoked' || grant.expiresAt <= this.now()) throw deny('GRANT_EXPIRED');
    if (grant.state === 'exhausted' && !turnCounted) throw deny('GRANT_EXHAUSTED');
    return grant;
  }

  private async assertNewOwnerTurn(tx: Tx, grant: GrantStatus, ipId: string): Promise<void> {
    if (grant.turnsLeft < 1) throw deny('GRANT_EXHAUSTED');
    if ((await this.ownerTurnsToday(tx, ipId)) >= this.limits.ownerTurnsPerIpDay)
      throw deny('SPONSOR_LIMIT', untilTomorrow(this.now()));
  }

  private ownerTurnsToday(tx: Tx, ipId: string): Promise<number> {
    return tx.aiTurn.count({
      where: { payer: 'owner', ipId, countedAt: { gte: startOfDay(this.now()) } },
    });
  }

  private unresolvedWhere(): Prisma.AiDispatchWhereInput {
    return {
      OR: [
        { status: 'UNKNOWN', reason: { in: AMBIGUOUS } },
        // Its turn is over for certain. A result can only be waiting for the database.
        {
          status: 'RESERVED',
          createdAt: { lt: new Date(this.now().getTime() - this.limits.leaseMs) },
        },
      ],
    };
  }

  private ownerCalls(tx: Tx, since: Date): Promise<number> {
    return tx.aiDispatch.count({
      where: { payer: 'owner', createdAt: { gte: since }, status: { not: 'RELEASED' } },
    });
  }

  /** Known costs plus the full reservation of every call whose cost is not known. */
  private async ownerSpent(tx: Tx, now: Date): Promise<number> {
    const where = { payer: 'owner', createdAt: { gte: startOfMonth(now) } };
    const [known, open] = await Promise.all([
      tx.aiDispatch.aggregate({ where: { ...where, status: 'SETTLED' }, _sum: { costNano: true } }),
      tx.aiDispatch.aggregate({
        where: { ...where, status: { in: ['RESERVED', 'UNKNOWN'] } },
        _sum: { reservedNano: true },
      }),
    ]);
    return Number(known._sum.costNano ?? 0n) + Number(open._sum.reservedNano ?? 0n);
  }

  private async assertReconciled(tx: Tx): Promise<void> {
    const since = startOfMonth(this.now());
    const open = await tx.aiDispatch.count({
      where: { AND: [{ payer: 'owner', createdAt: { gte: since } }, this.unresolvedWhere()] },
    });
    if (open >= MAX_UNRESOLVED_OWNER_CALLS) throw deny('AI_PAUSED');
  }

  /** Room for one more request within the hard limits. */
  private async assertOwnerCall(tx: Tx, nano = this.limits.ownerMaxCallNano): Promise<void> {
    const now = this.now();
    await this.assertReconciled(tx);
    if (
      (await this.ownerCalls(tx, startOfDay(now))) >= this.limits.ownerCallsPerDay ||
      (await this.ownerCalls(tx, startOfMonth(now))) >= this.limits.ownerCallsPerMonth ||
      (await this.ownerSpent(tx, now)) + nano > this.limits.ownerBudgetNano
    )
      throw deny('SPONSOR_LIMIT', untilTomorrow(now));
  }

  /**
   * Room for a whole invitation next to those that are in use. What they may still need is
   * worked out from their turns, so it is free again as soon as they end or expire.
   */
  private async assertCapacity(tx: Tx, turns: number, ipId: string): Promise<void> {
    const now = this.now();
    const { callsPerTurn } = this.limits;
    await this.assertReconciled(tx);
    const grants = await tx.aiInvitation.findMany({
      where: { grantExpiresAt: { gt: now }, revokedAt: null },
    });
    let heldCalls = 0;
    let heldTurnsOfIp = 0;
    for (const grant of grants) {
      const { turnsLeft } = await this.statusOf(tx, grant);
      heldCalls += turnsLeft * callsPerTurn;
      if (grant.redeemedIpId === ipId) heldTurnsOfIp += turnsLeft;
    }
    // A turn that already counts is no longer "left", but may still send its other requests.
    const running = await tx.aiTurn.findMany({
      where: {
        payer: 'owner',
        endedAt: null,
        leaseExpiresAt: { gt: now },
        countedAt: { not: null },
      },
      select: { id: true },
    });
    for (const { id } of running) {
      const sent = await tx.aiDispatch.count({
        where: { turnId: id, status: { not: 'RELEASED' } },
      });
      heldCalls += Math.max(0, callsPerTurn - sent);
    }
    const calls = heldCalls + turns * callsPerTurn;
    if (
      (await this.ownerCalls(tx, startOfDay(now))) + calls > this.limits.ownerCallsPerDay ||
      (await this.ownerCalls(tx, startOfMonth(now))) + calls > this.limits.ownerCallsPerMonth ||
      (await this.ownerSpent(tx, now)) + calls * this.limits.ownerMaxCallNano >
        this.limits.ownerBudgetNano ||
      (await this.ownerTurnsToday(tx, ipId)) + heldTurnsOfIp + turns >
        this.limits.ownerTurnsPerIpDay
    )
      throw deny('INVITATION_UNAVAILABLE');
  }

  private async assertVisitorDay(tx: Tx, userId: string, ipId: string): Promise<void> {
    const now = this.now();
    const where = {
      payer: 'visitor',
      createdAt: { gte: startOfDay(now) },
      status: { not: 'RELEASED' },
    };
    if (
      (await tx.aiDispatch.count({ where: { ...where, userId } })) >=
        this.limits.visitorCallsPerSessionDay ||
      (await tx.aiDispatch.count({ where: { ...where, ipId } })) >= this.limits.visitorCallsPerIpDay
    )
      throw deny('BYOK_LIMIT', untilTomorrow(now));
  }

  private async assertConnection(
    tx: Tx,
    connection: { id: string; maxCostNano: number },
    nextNano: number,
  ): Promise<void> {
    const where = { connectionId: connection.id, status: { not: 'RELEASED' } };
    const rows = await tx.aiDispatch.findMany({
      where,
      select: { costNano: true, reservedNano: true },
    });
    if (rows.length >= this.limits.visitorCallsPerConnection) throw deny('BYOK_LIMIT');
    const spent = rows.reduce((n, r) => n + Number(r.costNano ?? r.reservedNano), 0);
    if (spent + nextNano > connection.maxCostNano) throw deny('BYOK_SPENDING_LIMIT');
  }
}
