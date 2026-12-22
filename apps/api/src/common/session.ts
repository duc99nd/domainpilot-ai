import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  createParamDecorator,
  Inject,
  Injectable,
  type ExecutionContext,
  type NestMiddleware,
} from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import type { DemoUserService } from '@careguide/domain';
import type { AppConfig } from '../config.js';
import { clientId } from '../access/client.js';
import type { RateLimiter } from '../access/rate-limiter.js';
import { CallRefusedError } from '@careguide/ai';
import { CONFIG, RATE_LIMITER, USERS } from './tokens.js';

/** The prefix makes browsers insist on HTTPS, this exact host and the root path. */
export const sessionCookieName = (config: Pick<AppConfig, 'PUBLIC_MODE'>) =>
  config.PUBLIC_MODE ? '__Host-cg_session' : 'cg_session';

const MINUTE = 60_000;
/** New sessions per minute that this process accepts before it asks the database. */
const MAX_NEW_SESSIONS = 600;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function signSession(userId: string, secret: string): string {
  const mac = createHmac('sha256', secret).update(userId).digest('base64url');
  return `${userId}.${mac}`;
}

export function verifySession(value: string | undefined, secret: string): string | null {
  if (!value) return null;
  const [userId, mac] = value.split('.');
  if (!userId || !mac || !UUID.test(userId)) return null;
  const expected = createHmac('sha256', secret).update(userId).digest();
  const given = Buffer.from(mac, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  return userId;
}

/** Reads of public data, the same for everyone. They neither need nor create a session. */
const PUBLIC_READ =
  /^\/(providers|clinics|meta|store\/products|knowledge|evaluations|assistant\/info|docs)(\/|-|$)/;

/** Path below /api, without the query. */
export const routePath = (req: Request) =>
  req.originalUrl.replace(/\?.*$/, '').replace(/^\/api/, '');

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      userId?: string;
    }
  }
}

/**
 * Anonymous demo identity. Each browser gets a random user id in an HMAC-signed,
 * httpOnly, SameSite=Lax cookie. Every ownership check keys off this id, which
 * the client cannot forge or choose.
 */
@Injectable()
export class SessionMiddleware implements NestMiddleware {
  private window = { start: 0, count: 0 };

  constructor(
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(USERS) private readonly users: DemoUserService,
    @Inject(RATE_LIMITER) private readonly limiter: RateLimiter,
  ) {}

  /** A new session writes to the database, so it is limited before that. */
  private async admitNewSession(req: Request): Promise<void> {
    const now = Date.now();
    if (now - this.window.start >= MINUTE) this.window = { start: now, count: 0 };
    if ((this.window.count += 1) > MAX_NEW_SESSIONS)
      throw new CallRefusedError('RATE_LIMITED', MINUTE);
    const client = clientId(req, this.config.TRUSTED_PROXY_HOPS, this.config.SESSION_SECRET);
    await this.limiter.hit('RATE_LIMITED', [
      { bucket: `session:c:${client.ipId}`, limit: client.verified ? 30 : 300, windowMs: MINUTE },
    ]);
  }

  async use(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const cookies = (req as Request & { cookies?: Record<string, string> }).cookies ?? {};
      const cookie = sessionCookieName(this.config);
      let userId = verifySession(cookies[cookie], this.config.SESSION_SECRET);
      if (!userId && req.method === 'GET' && PUBLIC_READ.test(routePath(req))) return next();
      if (!userId) {
        await this.admitNewSession(req);
        userId = randomUUID();
        res.cookie(cookie, signSession(userId, this.config.SESSION_SECRET), {
          httpOnly: true,
          sameSite: 'lax',
          secure: this.config.PUBLIC_MODE || this.config.NODE_ENV === 'production',
          maxAge: 30 * 86_400_000,
          path: '/',
        });
      }
      await this.users.ensure(userId);
      req.userId = userId;
      next();
    } catch (error) {
      next(error);
    }
  }
}

export const UserId = createParamDecorator((_data: unknown, ctx: ExecutionContext): string => {
  const req = ctx.switchToHttp().getRequest<Request>();
  if (!req.userId) throw new Error('Session middleware did not run');
  return req.userId;
});
