import { Inject, Injectable, type NestMiddleware } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { NextFunction, Request, Response } from 'express';
import { clientId } from '../access/client.js';
import type { RateLimit, RateLimiter } from '../access/rate-limiter.js';
import type { AppConfig } from '../config.js';
import { routePath } from './session.js';
import { CONFIG, RATE_LIMITER } from './tokens.js';

const MINUTE = 60_000;
/** Room for several visitors when their addresses cannot be told apart. */
const SHARED_FACTOR = 6;

/**
 * Coarse limit in memory. Behind the web app every request has the same peer address, so it
 * counts per verified client or, without one, per session.
 */
@Injectable()
export class ClientThrottlerGuard extends ThrottlerGuard {
  @Inject(CONFIG) private readonly config!: AppConfig;

  protected override async getTracker(req: Request): Promise<string> {
    const client = clientId(req, this.config.TRUSTED_PROXY_HOPS, this.config.SESSION_SECRET);
    return client.verified ? client.ipId : (req.userId ?? client.ipId);
  }
}

/** What a request costs the server, by method and path. Null: the coarse limit is enough. */
export function routeLimit(
  method: string,
  path: string,
  chatPerMinute: number,
): { name: string; perSession: number; perClient: number } | null {
  if (method === 'POST' && path === '/chat')
    return { name: 'chat', perSession: chatPerMinute, perClient: chatPerMinute * 2 };
  if (method === 'GET' && /^\/knowledge\/(search$|documents\/)/.test(path))
    return { name: 'knowledge', perSession: 60, perClient: 180 };
  // Bookings, returns and their confirmations. The AI modes have limits of their own.
  if (method === 'POST' && !path.startsWith('/ai/'))
    return { name: 'write', perSession: 30, perClient: 90 };
  return null;
}

/** Limits that survive a restart, for requests that write or search. Runs after the session. */
@Injectable()
export class RouteLimitMiddleware implements NestMiddleware {
  constructor(
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(RATE_LIMITER) private readonly limiter: RateLimiter,
  ) {}

  async use(req: Request, _res: Response, next: NextFunction): Promise<void> {
    const { CHAT_RATE_LIMIT_PER_MINUTE, TRUSTED_PROXY_HOPS, SESSION_SECRET } = this.config;
    const limit = routeLimit(req.method, routePath(req), CHAT_RATE_LIMIT_PER_MINUTE);
    if (!limit) return next();
    const { name, perSession, perClient } = limit;
    const client = clientId(req, TRUSTED_PROXY_HOPS, SESSION_SECRET);
    const limits: RateLimit[] = [];
    if (req.userId)
      limits.push({ bucket: `${name}:s:${req.userId}`, limit: perSession, windowMs: MINUTE });
    // Without a verified address all visitors share this one, with more room. It comes second,
    // so a session that has reached its own limit does not use it up for the others.
    limits.push({
      bucket: `${name}:c:${client.ipId}`,
      limit: client.verified ? perClient : perClient * SHARED_FACTOR,
      windowMs: MINUTE,
    });
    try {
      await this.limiter.hit('RATE_LIMITED', limits);
      next();
    } catch (error) {
      next(error);
    }
  }
}
