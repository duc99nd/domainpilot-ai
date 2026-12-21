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
import { CONFIG, USERS } from './tokens.js';

export const SESSION_COOKIE = 'cg_session';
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
  constructor(
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(USERS) private readonly users: DemoUserService,
  ) {}

  async use(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const cookies = (req as Request & { cookies?: Record<string, string> }).cookies ?? {};
      let userId = verifySession(cookies[SESSION_COOKIE], this.config.SESSION_SECRET);
      if (!userId) {
        userId = randomUUID();
        res.cookie(SESSION_COOKIE, signSession(userId, this.config.SESSION_SECRET), {
          httpOnly: true,
          sameSite: 'lax',
          secure: this.config.NODE_ENV === 'production',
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
