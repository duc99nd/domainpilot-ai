import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Post,
  Req,
  Res,
  UseGuards,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { CallRefusedError } from '@careguide/ai';
import {
  ConnectManualSchema,
  ConnectStartSchema,
  OAuthCallbackSchema,
  ConnectionRefSchema,
  ConsentSchema,
  RedeemInvitationSchema,
} from '@careguide/shared';
import type { Request, Response } from 'express';
import type { z } from 'zod';
import { ACCESS, CONFIG, RATE_LIMITER } from '../common/tokens.js';
import { ZodPipe } from '../common/zod.js';
import type { AppConfig } from '../config.js';
import type { AiAccess } from './access.service.js';
import { clientId, isCsrfToken, type Visitor } from './client.js';
import type { RateLimit, RateLimiter } from './rate-limiter.js';

const MINUTE = 60_000;

/** Writes need a token that only a page of this origin can read, besides the cookie. */
class CsrfGuard implements CanActivate {
  constructor(@Inject(CONFIG) private readonly config: AppConfig) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    if (req.method === 'GET') return true;
    if (!isCsrfToken(req.headers['x-csrf-token'], req.userId!, this.config.SESSION_SECRET))
      throw new CallRefusedError('AI_CSRF');
    return true;
  }
}

/** The AI modes. No reply contains a credential, an invitation code or text of a provider. */
@ApiTags('ai')
@Controller('ai')
@UseGuards(CsrfGuard)
export class AccessController {
  constructor(
    @Inject(ACCESS) private readonly access: AiAccess,
    @Inject(RATE_LIMITER) private readonly limiter: RateLimiter,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  @Get('status')
  @ApiOperation({ summary: 'Available AI modes, limits and the state of this session' })
  status(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.reply(req, res);
  }

  @Post('invitation')
  @HttpCode(200)
  @ApiOperation({ summary: 'Redeem an invitation for turns paid for by the owner' })
  async redeem(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body(new ZodPipe(RedeemInvitationSchema)) body: z.output<typeof RedeemInvitationSchema>,
  ) {
    const visitor = this.visitor(req);
    await this.throttle('redeem', visitor, { session: 5, client: 20, windowMs: 15 * MINUTE });
    await this.access.redeem(visitor, body.code, body.turnstileToken);
    return this.reply(req, res);
  }

  @Post('byok/start')
  @HttpCode(200)
  @ApiOperation({ summary: 'Start a sign-in at the provider of the visitor' })
  async start(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body(new ZodPipe(ConnectStartSchema)) body: z.output<typeof ConnectStartSchema>,
  ) {
    noStore(res);
    const visitor = this.visitor(req);
    await this.throttle('connect', visitor, { session: 6, client: 30, windowMs: 15 * MINUTE });
    return { url: await this.access.connections.connectStart(visitor, body) };
  }

  /** The provider sends the browser here. The code leaves the address bar at once. */
  @Get('byok/callback')
  @ApiOperation({ summary: 'Return address of the sign-in' })
  async callback(@Req() req: Request, @Res() res: Response) {
    noStore(res);
    const visitor = this.visitor(req);
    const result = await this.throttle('callback', visitor, {
      session: 10,
      client: 60,
      windowMs: 15 * MINUTE,
    }).then(
      // Repeated or malformed parameters fail like a wrong code: the browser needs a page.
      () =>
        this.access.connections.connectCallback(
          visitor,
          OAuthCallbackSchema.safeParse(req.query).data,
        ),
      () => ({ returnTo: 'settings' as const, ok: false }),
    );
    res.redirect(
      303,
      `${this.config.WEB_ORIGIN}/${result.returnTo}?ai=${result.ok ? 'connected' : 'failed'}`,
    );
  }

  @Post('byok/key')
  @HttpCode(200)
  @ApiOperation({ summary: 'Connect with a pasted key (self-hosted installations only)' })
  async key(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body(new ZodPipe(ConnectManualSchema)) body: z.output<typeof ConnectManualSchema>,
  ) {
    const visitor = this.visitor(req);
    await this.throttle('connect', visitor, { session: 6, client: 30, windowMs: 15 * MINUTE });
    await this.access.connections.connectManual(visitor, body);
    return this.reply(req, res);
  }

  @Post('byok/test')
  @HttpCode(200)
  @ApiOperation({ summary: 'Check the credential at the provider, free of charge' })
  async test(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body(new ZodPipe(ConnectionRefSchema)) body: z.output<typeof ConnectionRefSchema>,
  ) {
    const visitor = this.visitor(req);
    await this.throttle('test', visitor, { session: 5, client: 30, windowMs: 5 * MINUTE });
    await this.access.connections.test(visitor, body.connectionId);
    return this.reply(req, res);
  }

  @Post('byok/consent')
  @HttpCode(200)
  @ApiOperation({ summary: 'Accept the costs for one model, up to a limit' })
  async consent(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body(new ZodPipe(ConsentSchema)) body: z.output<typeof ConsentSchema>,
  ) {
    const visitor = this.visitor(req);
    await this.throttle('consent', visitor, { session: 10, client: 60, windowMs: 5 * MINUTE });
    await this.access.connections.consent(visitor, body);
    return this.reply(req, res);
  }

  @Post('byok/disconnect')
  @HttpCode(200)
  @ApiOperation({ summary: 'Forget the credential and stop its running requests' })
  async disconnect(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    this.access.connections.disconnect(this.visitor(req));
    return this.reply(req, res);
  }

  private visitor(req: Request): Visitor {
    const { TRUSTED_PROXY_HOPS, SESSION_SECRET } = this.config;
    return { userId: req.userId!, client: clientId(req, TRUSTED_PROXY_HOPS, SESSION_SECRET) };
  }

  private reply(req: Request, res: Response) {
    noStore(res);
    return this.access.status(this.visitor(req));
  }

  private throttle(
    name: string,
    { userId, client }: Visitor,
    { session, client: perClient, windowMs }: { session: number; client: number; windowMs: number },
  ): Promise<void> {
    const limits: RateLimit[] = [
      { bucket: `${name}:s:${userId}`, limit: session, windowMs },
      { bucket: `${name}:c:${client.ipId}`, limit: perClient, windowMs },
    ];
    return this.limiter.hit('AI_RATE_LIMITED', limits);
  }
}

function noStore(res: Response): void {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
}
