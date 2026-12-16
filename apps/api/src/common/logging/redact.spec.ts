import { isSensitiveBodyRoute, redactLogFields, redactValue } from './redact';

describe('redact', () => {
  describe('redactValue', () => {
    it('redacts sensitive keys (case-insensitive) at any depth', () => {
      const input = {
        Authorization: 'Bearer secret-token',
        cookie: 'session=abc',
        nested: { password: 'hunter2', ok: 'fine' },
      };
      const result = redactValue(input) as Record<string, unknown>;
      expect(result.Authorization).toBe('[REDACTED]');
      expect(result.cookie).toBe('[REDACTED]');
      expect((result.nested as Record<string, unknown>).password).toBe('[REDACTED]');
      expect((result.nested as Record<string, unknown>).ok).toBe('fine');
    });

    it('leaves non-sensitive primitives and arrays untouched', () => {
      expect(redactValue('hello')).toBe('hello');
      expect(redactValue(42)).toBe(42);
      expect(redactValue([{ userId: 'u1' }])).toEqual([{ userId: 'u1' }]);
    });
  });

  describe('isSensitiveBodyRoute', () => {
    it('matches /auth/login and /auth/refresh regardless of trailing slash or query string', () => {
      expect(isSensitiveBodyRoute('/auth/login')).toBe(true);
      expect(isSensitiveBodyRoute('/auth/login/')).toBe(true);
      expect(isSensitiveBodyRoute('/auth/refresh?x=1')).toBe(true);
    });

    it('does not match other routes', () => {
      expect(isSensitiveBodyRoute('/auth/register')).toBe(false);
      expect(isSensitiveBodyRoute('/organizations')).toBe(false);
    });
  });

  describe('redactLogFields', () => {
    it('blanks a body field outright on a sensitive-body route', () => {
      const result = redactLogFields({ body: { email: 'a@b.com', password: 'hunter2' } }, '/auth/login');
      expect(result.body).toBe('[REDACTED]');
    });

    it('leaves body alone on a non-sensitive route but still redacts known-sensitive keys', () => {
      const result = redactLogFields({ authorization: 'Bearer x', route: '/organizations' }, '/organizations');
      expect(result.authorization).toBe('[REDACTED]');
      expect(result.route).toBe('/organizations');
    });
  });
});
