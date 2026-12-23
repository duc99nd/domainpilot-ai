import type { ArgumentsHost } from '@nestjs/common';
import { Catch, HttpException, Logger, type ExceptionFilter } from '@nestjs/common';
import type { Response } from 'express';
import { CallRefusedError } from '@careguide/ai';
import { isDomainError } from '@careguide/domain';
import type { AiErrorCode } from '@careguide/shared';
import { describeError } from './describe-error.js';

/** HTTP status of the refusals of the AI modes. */
const REFUSAL_STATUS: Partial<Record<AiErrorCode | 'RATE_LIMITED', number>> = {
  RATE_LIMITED: 429,
  AI_MODE_DISABLED: 403,
  AI_CSRF: 403,
  AI_VERIFICATION_FAILED: 403,
  GRANT_REQUIRED: 403,
  GRANT_EXPIRED: 403,
  GRANT_EXHAUSTED: 403,
  INVITATION_INVALID: 404,
  INVITATION_UNAVAILABLE: 503,
  AI_PAUSED: 503,
  AI_STORE_UNAVAILABLE: 503,
  PROVIDER_UNREACHABLE: 502,
  AI_BUSY: 429,
  AI_RATE_LIMITED: 429,
  SPONSOR_LIMIT: 429,
  BYOK_LIMIT: 429,
  BYOK_SPENDING_LIMIT: 429,
};

/** Maps domain errors to stable JSON errors and hides internals. */
@Catch()
export class ErrorsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Errors');

  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    if (response.headersSent) return;
    if (isDomainError(exception)) {
      response.status(exception.status).json({ code: exception.code, message: exception.message });
      return;
    }
    if (exception instanceof CallRefusedError) {
      if (exception.retryAfterMs !== null)
        response.setHeader('Retry-After', Math.max(1, Math.ceil(exception.retryAfterMs / 1000)));
      response
        .status(REFUSAL_STATUS[exception.code as AiErrorCode] ?? 409)
        .json({ code: exception.code, message: 'The request was refused' });
      return;
    }
    if (exception instanceof HttpException) {
      // The parser quotes the text around the mistake, which may be part of a key.
      const body =
        exception.cause instanceof SyntaxError
          ? { code: 'VALIDATION_FAILED', message: 'The body is not valid JSON' }
          : exception.getResponse();
      response
        .status(exception.getStatus())
        .json(typeof body === 'string' ? { code: 'HTTP_ERROR', message: body } : body);
      return;
    }
    this.logger.error(describeError(exception));
    response.status(500).json({ code: 'INTERNAL_ERROR', message: 'Something went wrong' });
  }
}
