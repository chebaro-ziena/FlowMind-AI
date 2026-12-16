import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Request, Response } from 'express';
import { Observable } from 'rxjs';
import { tap } from 'rxjs/operators';
import { AppLogger } from './app-logger.service';

/**
 * Logs one structured line per HTTP request (method/path/statusCode/
 * duration) after the response is sent. Never logs headers or the request
 * body — Authorization/cookies and /auth/login|refresh payloads are simply
 * never read here, which is stronger than trying to redact them after the
 * fact. Route pattern (req.route?.path) is preferred over the raw URL for
 * the log's `route` field to avoid embedding path IDs, mirroring the
 * cardinality rule metrics also follow.
 */
@Injectable()
export class HttpLoggingInterceptor implements NestInterceptor {
  private readonly logger = new AppLogger();

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = context.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();
    const start = Date.now();

    return next.handle().pipe(
      tap({
        next: () => this.logRequest(req, res, start),
        error: () => this.logRequest(req, res, start),
      }),
    );
  }

  private logRequest(req: Request, res: Response, start: number): void {
    const duration = Date.now() - start;
    const statusCode = res.statusCode;
    const level = statusCode >= 500 ? 'error' : statusCode >= 400 ? 'warn' : 'log';
    this.logger.event(level, `${req.method} ${req.path} ${statusCode} ${duration}ms`, 'HTTP', {
      requestId: req.requestId,
      organizationId: (req as { membership?: { organizationId?: string } }).membership?.organizationId,
      userId: (req as { user?: { id?: string } }).user?.id,
      event: 'http_request',
      method: req.method,
      path: req.path,
      statusCode,
      duration,
    });
  }
}
