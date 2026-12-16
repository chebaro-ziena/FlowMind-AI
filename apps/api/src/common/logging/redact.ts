/**
 * Redaction applied to every structured log line before it is written.
 * Defense in depth: callers are not expected to pass Authorization/cookie
 * headers or request bodies into log fields at all, but this strips them
 * regardless so a future call site cannot accidentally leak them.
 */
const SENSITIVE_KEYS = new Set(['authorization', 'cookie', 'set-cookie', 'password', 'refreshtoken', 'accesstoken']);
const SENSITIVE_BODY_ROUTES = new Set(['/auth/login', '/auth/refresh']);

export function isSensitiveBodyRoute(path: string): boolean {
  const clean = path.split('?')[0].replace(/\/+$/, '') || '/';
  return SENSITIVE_BODY_ROUTES.has(clean);
}

/** Recursively strips sensitive keys from a plain object/array; primitives pass through unchanged. Bounded depth avoids pathological input. */
export function redactValue(value: unknown, depth = 0): unknown {
  if (depth > 5 || value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, depth + 1));
  }
  const result: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    result[key] = SENSITIVE_KEYS.has(key.toLowerCase()) ? '[REDACTED]' : redactValue(val, depth + 1);
  }
  return result;
}

/** Redacts an entire log-fields object, and additionally blanks a `body` field outright when the request path is a known credential route (belt-and-braces alongside the interceptor never logging bodies in the first place). */
export function redactLogFields<T extends Record<string, unknown>>(fields: T, path?: string): T {
  const redacted = redactValue(fields) as T;
  if (path && isSensitiveBodyRoute(path) && 'body' in redacted) {
    (redacted as Record<string, unknown>).body = '[REDACTED]';
  }
  return redacted;
}
