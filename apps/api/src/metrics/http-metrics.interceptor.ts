import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Request, Response } from 'express';
import { Observable } from 'rxjs';
import { tap } from 'rxjs/operators';
import { MetricsService } from './metrics.service';

/**
 * Records flowmind_http_requests_total / _duration_seconds / _errors_total
 * for every HTTP request. Route label uses Express's matched route pattern
 * (e.g. /organizations/:organizationId/documents) rather than the raw URL,
 * so a label never carries a real id — keeps cardinality bounded regardless
 * of how many distinct orgs/documents/etc exist.
 */
@Injectable()
export class HttpMetricsInterceptor implements NestInterceptor {
  constructor(private readonly metrics: MetricsService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = context.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();
    const start = process.hrtime.bigint();

    return next.handle().pipe(
      tap({
        next: () => this.record(req, res, start),
        error: () => this.record(req, res, start),
      }),
    );
  }

  private record(req: Request, res: Response, start: bigint): void {
    const durationSeconds = Number(process.hrtime.bigint() - start) / 1e9;
    const method = req.method;
    const route = this.routeLabel(req);
    const status = String(res.statusCode);

    this.metrics.httpRequestsTotal.inc({ method, route, status });
    this.metrics.httpRequestDurationSeconds.observe({ method, route, status }, durationSeconds);
    if (res.statusCode >= 400) {
      this.metrics.httpErrorsTotal.inc({ method, route, status });
    }
  }

  private routeLabel(req: Request): string {
    const routePath = (req.route as { path?: string } | undefined)?.path;
    if (routePath) {
      // req.baseUrl + route.path reconstructs the full mounted pattern (Nest controllers are mounted sub-routers).
      return `${req.baseUrl}${routePath}` || req.path;
    }
    return 'unmatched';
  }
}
