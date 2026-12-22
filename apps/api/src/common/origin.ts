import { Inject, Injectable, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import type { AppConfig } from '../config.js';
import { CONFIG } from './tokens.js';

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

function hostOf(origin: string): string | null {
  return URL.canParse(origin) ? new URL(origin).host : null;
}

/**
 * Refuses writes that another website makes with a visitor's cookie and, in public mode,
 * every request that did not come through the one public address. The web app sets
 * X-Forwarded-Host to the host that the browser asked for and drops a value sent with it.
 */
@Injectable()
export class OriginMiddleware implements NestMiddleware {
  private readonly publicHost: string | null;

  constructor(@Inject(CONFIG) private readonly config: AppConfig) {
    this.publicHost = hostOf(config.WEB_ORIGIN);
  }

  use(req: Request, res: Response, next: NextFunction): void {
    const forwarded = req.headers['x-forwarded-host'];
    const host = (Array.isArray(forwarded) ? forwarded[0] : forwarded) ?? req.headers.host;
    if (this.config.PUBLIC_MODE && host !== this.publicHost) {
      res.status(421).json({ code: 'WRONG_HOST', message: 'Unknown address' });
      return;
    }
    if (!SAFE.has(req.method) && !this.isOwnPage(req, host)) {
      res.status(403).json({ code: 'WRONG_ORIGIN', message: 'Request refused' });
      return;
    }
    next();
  }

  private isOwnPage(req: Request, host: string | undefined): boolean {
    const { origin } = req.headers;
    const site = req.headers['sec-fetch-site'];
    if (site === 'cross-site') return false;
    if (origin !== undefined) return hostOf(origin) === host || origin === this.config.WEB_ORIGIN;
    // Browsers send Origin with every write. Scripts on a developer's machine do not.
    return site === 'same-origin' || !this.config.PUBLIC_MODE;
  }
}
