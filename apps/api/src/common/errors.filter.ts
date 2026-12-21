import type { ArgumentsHost } from '@nestjs/common';
import { Catch, HttpException, Logger, type ExceptionFilter } from '@nestjs/common';
import type { Response } from 'express';
import { isDomainError } from '@careguide/domain';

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
    if (exception instanceof HttpException) {
      const body = exception.getResponse();
      response
        .status(exception.getStatus())
        .json(typeof body === 'string' ? { code: 'HTTP_ERROR', message: body } : body);
      return;
    }
    // Log the error type and message only; request bodies are never logged.
    const message =
      exception instanceof Error ? `${exception.name}: ${exception.message}` : 'Unknown error';
    this.logger.error(message.slice(0, 500));
    response.status(500).json({ code: 'INTERNAL_ERROR', message: 'Something went wrong' });
  }
}
