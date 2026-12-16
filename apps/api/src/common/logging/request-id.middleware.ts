import { Injectable, NestMiddleware } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { NextFunction, Request, Response } from 'express';

export const REQUEST_ID_HEADER = 'x-request-id';

declare module 'express' {
  interface Request {
    requestId?: string;
  }
}

/** Reuses an inbound X-Request-ID if present (so a caller/gateway-assigned id survives), otherwise generates one. Always echoes it back on the response so clients can correlate. Runs before route handlers so every downstream logger/interceptor can read req.requestId. */
@Injectable()
export class RequestIdMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction): void {
    const inbound = req.header(REQUEST_ID_HEADER);
    const requestId = inbound && inbound.trim().length > 0 ? inbound.trim() : randomUUID();
    req.requestId = requestId;
    res.setHeader('X-Request-ID', requestId);
    next();
  }
}
