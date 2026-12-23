/**
 * Command line of the owner: invitations and emergency stops. It talks to the database only,
 * so it works from the owner's own machine and there is no administration page to protect.
 *
 *   pnpm ai:access issue [--label text] [--days 7]
 *   pnpm ai:access revoke <id>
 *   pnpm ai:access list
 *   pnpm ai:access stop [all|owner|visitor]
 *   pnpm ai:access resume [all|owner|visitor]
 *   pnpm ai:access report
 *   pnpm ai:access unresolved
 *   pnpm ai:access reconcile <id|all> [--usd 0.0004]
 */
import { parseArgs } from 'node:util';
import { nanoFromUsd, usdFromNano } from '@careguide/ai';
import { createPrismaClient, loadRootEnv } from '@careguide/database';
import { accessLimits } from '../access/access.service.js';
import { AiLedger } from '../access/ledger.js';
import { loadConfig } from '../config.js';

const USAGE = `Usage: ai:access issue [--label text] [--days 7]
       ai:access revoke <id> | list | report
       ai:access stop|resume [all|owner|visitor]
       ai:access unresolved | reconcile <id|all> [--usd 0.0004]`;

export async function run(argv: string[], print: (line: string) => void): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      label: { type: 'string' },
      days: { type: 'string', default: '7' },
      usd: { type: 'string' },
    },
  });
  const [command, argument] = positionals;
  const scope = argument ?? 'all';
  const days = Number(values.days);
  // Only these matter here. Anything else that is wrong must not keep the owner from a stop.
  const config = loadConfig({
    DATABASE_URL: process.env['DATABASE_URL'],
    AI_SPONSORED_TURNS: process.env['AI_SPONSORED_TURNS'] || undefined,
    AI_SPONSORED_MINUTES: process.env['AI_SPONSORED_MINUTES'] || undefined,
    SPONSORED_MONTHLY_BUDGET_USD: process.env['SPONSORED_MONTHLY_BUDGET_USD'] || undefined,
    SESSION_SECRET: 'not-used-by-this-command',
  });
  const db = createPrismaClient(config.DATABASE_URL);
  const ledger = new AiLedger(db, accessLimits(config));
  // The settings of a checkout may name another database than the one of the site.
  const { hostname, pathname } = new URL(config.DATABASE_URL);
  print(`Database: ${pathname.slice(1)} on ${hostname}`);
  try {
    switch (command) {
      case 'issue': {
        if (!(days > 0 && days <= 90)) break;
        const { id, code, expiresAt } = await ledger.issue({
          ...(values.label ? { label: values.label.slice(0, 80) } : {}),
          validForMs: days * 86_400_000,
        });
        print(`Invitation ${id}, to be used before ${expiresAt.toISOString()}`);
        print('The code is shown only now. Send it privately:');
        print(`  ${code}`);
        return 0;
      }
      case 'revoke': {
        if (!argument || !/^[0-9a-f-]{36}$/.test(argument)) break;
        const done = await ledger.revoke(argument);
        print(done ? 'Revoked. Its next request is refused.' : 'No such open invitation.');
        return done ? 0 : 1;
      }
      case 'list': {
        const invitations = await db.aiInvitation.findMany({
          orderBy: { createdAt: 'desc' },
          take: 50,
        });
        for (const i of invitations) {
          const used = await db.aiTurn.count({
            where: { invitationId: i.id, countedAt: { not: null } },
          });
          const state = i.revokedAt
            ? 'revoked'
            : i.redeemedAt
              ? `redeemed ${i.redeemedAt.toISOString()}`
              : i.expiresAt < new Date()
                ? 'expired'
                : `open until ${i.expiresAt.toISOString()}`;
          print(`${i.id}  ${used}/${i.turnLimit} turns  ${state}  ${i.label ?? ''}`.trimEnd());
        }
        return 0;
      }
      case 'stop':
      case 'resume':
        if (scope !== 'all' && scope !== 'owner' && scope !== 'visitor') break;
        if (command === 'stop') {
          await ledger.pause(scope, 'stopped by the owner');
          print(`Stopped: ${scope}`);
        } else {
          const remaining = await ledger.resume(scope);
          print(`Resumed: ${scope}`);
          if (remaining.length > 0) print(`Still stopped: ${remaining.join(', ')}`);
        }
        return 0;
      case 'unresolved': {
        for (const c of await ledger.unresolved())
          print(
            `${c.id}  ${c.createdAt.toISOString()}  ${c.payer}  ${c.provider} ${c.model}  ` +
              `${c.reason}  at most $${usdFromNano(c.reservedNano).toFixed(6)}`,
          );
        print('Compare them with the account of the provider, then run reconcile.');
        return 0;
      }
      case 'reconcile': {
        // An unset shell variable gives an empty text, which must not count as "free of charge".
        if (values.usd?.trim() === '') break;
        const usd = values.usd === undefined ? null : Number(values.usd);
        if (!argument || !/^(all|[0-9a-f-]{36})$/.test(argument)) break;
        if (usd !== null && !(usd >= 0 && usd <= 100 && argument !== 'all')) break;
        const closed = await ledger.reconcile(argument, usd === null ? null : nanoFromUsd(usd));
        print(
          `${closed} request${closed === 1 ? '' : 's'} closed with ` +
            (usd === null ? 'the highest possible cost' : `a cost of $${usd}`),
        );
        return closed > 0 ? 0 : 1;
      }
      case 'report': {
        const { ownerBudgetUsd, ...report } = await ledger.report();
        const budget = ownerBudgetUsd || 'not known here; see the settings of the site';
        print(JSON.stringify({ ...report, ownerBudgetUsd: budget }, null, 2));
        return 0;
      }
    }
    print(USAGE);
    return 2;
  } finally {
    await db.$disconnect();
  }
}

if (process.argv[1]?.endsWith('ai-access.js')) {
  loadRootEnv();
  process.exitCode = await run(process.argv.slice(2), console.info);
}
