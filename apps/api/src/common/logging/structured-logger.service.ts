/**
 * Minimal structured JSON logger. A hand-rolled logger (rather than
 * pino/nestjs-pino) is enough here: FlowMind only needs a fixed set of
 * fields written as one JSON line per event, and the existing code already
 * relies on Nest's built-in `Logger` — this keeps that surface (log/warn/
 * error/debug) while emitting structured output instead of adding a new
 * logging framework dependency.
 */

export type LogLevel = 'debug' | 'log' | 'warn' | 'error';

export interface LogFields {
  requestId?: string;
  organizationId?: string;
  userId?: string;
  event?: string;
  duration?: number;
  statusCode?: number;
  [key: string]: unknown;
}

import { redactLogFields } from './redact';

const SERVICE_NAME = 'flowmind-api';

function baseRecord(level: LogLevel, message: string, context: string | undefined, fields?: LogFields) {
  const safeFields = fields ? redactLogFields(fields, fields.path as string | undefined) : undefined;
  return {
    timestamp: new Date().toISOString(),
    level,
    service: SERVICE_NAME,
    environment: process.env.NODE_ENV ?? 'development',
    context,
    message,
    ...safeFields,
  };
}

/** Writes one structured JSON line to stdout/stderr. Kept as a plain function (not a class) so it can be called from Nest's Logger, interceptors, and the exception filter alike without instantiating anything. */
export function writeStructuredLog(level: LogLevel, message: string, context?: string, fields?: LogFields): void {
  const record = baseRecord(level, message, context, fields);
  const line = JSON.stringify(record);
  if (level === 'error' || level === 'warn') {
    // eslint-disable-next-line no-console
    console.error(line);
  } else {
    // eslint-disable-next-line no-console
    console.log(line);
  }
}
