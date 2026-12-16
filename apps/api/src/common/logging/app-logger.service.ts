import { Injectable, LoggerService } from '@nestjs/common';
import { LogFields, writeStructuredLog } from './structured-logger.service';

/**
 * Drop-in replacement for Nest's default ConsoleLogger, wired in
 * NestFactory.create({ logger: new AppLogger() }) in main.ts. Preserves the
 * same call shape framework code already uses (log/warn/error/debug/verbose
 * with an optional string context) but emits one structured JSON line per
 * call instead of Nest's default colorized text output.
 */
@Injectable()
export class AppLogger implements LoggerService {
  log(message: unknown, context?: string): void {
    writeStructuredLog('log', String(message), context);
  }

  warn(message: unknown, context?: string): void {
    writeStructuredLog('warn', String(message), context);
  }

  error(message: unknown, trace?: string, context?: string): void {
    writeStructuredLog('error', String(message), context, trace ? { stack: trace } : undefined);
  }

  debug(message: unknown, context?: string): void {
    writeStructuredLog('debug', String(message), context);
  }

  verbose(message: unknown, context?: string): void {
    writeStructuredLog('debug', String(message), context);
  }

  /** Structured event log with typed fields — used by interceptors/services that need requestId/duration/etc alongside the message, rather than Nest's plain-string logger methods. */
  event(level: 'log' | 'warn' | 'error' | 'debug', message: string, context: string, fields: LogFields): void {
    writeStructuredLog(level, message, context, fields);
  }
}
