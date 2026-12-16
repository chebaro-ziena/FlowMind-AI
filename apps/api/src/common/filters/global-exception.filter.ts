import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus } from '@nestjs/common';
import { Request, Response } from 'express';
import { AppLogger } from '../logging/app-logger.service';

/**
 * Catches every unhandled exception. Logs full detail server-side (type,
 * message, stack, requestId, route) but only ever returns a safe,
 * generic-ish message to the client — HttpException messages (already
 * intentionally client-safe, e.g. 'APPROVAL_NOT_FOUND') pass through, but a
 * raw unexpected error's message/stack never reaches the response body.
 */
@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  private readonly logger = new AppLogger();

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request>();

    const isHttpException = exception instanceof HttpException;
    const status = isHttpException ? exception.getStatus() : HttpStatus.INTERNAL_SERVER_ERROR;
    const errorResponse = isHttpException ? exception.getResponse() : undefined;
    const err = exception as Error;

    this.logger.event(status >= 500 ? 'error' : 'warn', err?.message ?? 'Unhandled exception', 'ExceptionFilter', {
      requestId: req.requestId,
      organizationId: (req as { membership?: { organizationId?: string } }).membership?.organizationId,
      userId: (req as { user?: { id?: string } }).user?.id,
      event: 'unhandled_exception',
      method: req.method,
      path: req.path,
      statusCode: status,
      errorType: err?.constructor?.name,
      stack: err?.stack,
    });

    const safeBody = isHttpException
      ? errorResponse
      : { statusCode: status, message: 'Internal server error' };

    res.status(status).json(
      typeof safeBody === 'object' && safeBody !== null
        ? { ...safeBody, requestId: req.requestId }
        : { statusCode: status, message: safeBody, requestId: req.requestId },
    );
  }
}
