import { ConflictException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { AuthService } from './auth.service';

describe('AuthService', () => {
  let service: AuthService;
  let prisma: {
    user: { findUnique: jest.Mock; create: jest.Mock };
    refreshToken: {
      create: jest.Mock;
      findUnique: jest.Mock;
      update: jest.Mock;
      updateMany: jest.Mock;
    };
  };

  const env: Record<string, string> = {
    JWT_SECRET: 'test-access-secret',
    JWT_REFRESH_SECRET: 'test-refresh-secret',
    JWT_ACCESS_EXPIRES_IN: '15m',
    JWT_REFRESH_EXPIRES_IN: '7d',
  };
  const configService = {
    get: (key: string, fallback?: string) => env[key] ?? fallback,
    getOrThrow: (key: string) => env[key],
  } as unknown as ConfigService;

  beforeEach(() => {
    prisma = {
      user: { findUnique: jest.fn(), create: jest.fn() },
      refreshToken: {
        create: jest.fn(),
        findUnique: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn(),
      },
    };

    service = new AuthService(
      prisma as never,
      new JwtService(),
      configService,
    );
  });

  describe('register', () => {
    it('hashes the password and normalizes the email', async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      prisma.user.create.mockImplementation(({ data }) =>
        Promise.resolve({
          id: 'user-1',
          email: data.email,
          name: data.name,
          passwordHash: data.passwordHash,
          createdAt: new Date(),
        }),
      );

      const result = await service.register({
        email: '  User@Example.com ',
        password: 'password123',
      });

      expect(result.email).toBe('user@example.com');
      expect(result).not.toHaveProperty('passwordHash');
      const createdHash = prisma.user.create.mock.calls[0][0].data.passwordHash;
      expect(createdHash).not.toBe('password123');
      expect(await bcrypt.compare('password123', createdHash)).toBe(true);
    });

    it('rejects duplicate emails', async () => {
      prisma.user.findUnique.mockResolvedValue({ id: 'existing' });

      await expect(
        service.register({ email: 'user@example.com', password: 'password123' }),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe('validateCredentials', () => {
    it('returns a safe user on success', async () => {
      const passwordHash = await bcrypt.hash('password123', 4);
      prisma.user.findUnique.mockResolvedValue({
        id: 'user-1',
        email: 'user@example.com',
        name: null,
        passwordHash,
        createdAt: new Date(),
      });

      const result = await service.validateCredentials({
        email: 'user@example.com',
        password: 'password123',
      });

      expect(result.id).toBe('user-1');
    });

    it('rejects an unknown email with a generic error', async () => {
      prisma.user.findUnique.mockResolvedValue(null);

      await expect(
        service.validateCredentials({ email: 'nobody@example.com', password: 'x' }),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('rejects a wrong password with the same generic error', async () => {
      const passwordHash = await bcrypt.hash('password123', 4);
      prisma.user.findUnique.mockResolvedValue({
        id: 'user-1',
        email: 'user@example.com',
        name: null,
        passwordHash,
        createdAt: new Date(),
      });

      await expect(
        service.validateCredentials({ email: 'user@example.com', password: 'wrong' }),
      ).rejects.toThrow(UnauthorizedException);
    });
  });

  describe('token issuance and rotation', () => {
    it('issues an access/refresh pair and persists the refresh token hash', async () => {
      prisma.refreshToken.create.mockResolvedValue({});

      const tokens = await service.issueTokens('user-1');

      expect(tokens.accessToken).toEqual(expect.any(String));
      expect(tokens.refreshToken).toEqual(expect.any(String));
      expect(prisma.refreshToken.create).toHaveBeenCalledTimes(1);
      const stored = prisma.refreshToken.create.mock.calls[0][0].data;
      expect(stored.tokenHash).not.toBe(tokens.refreshToken);
      expect(stored.userId).toBe('user-1');
    });

    it('rotates a valid refresh token and revokes the old one', async () => {
      prisma.refreshToken.create.mockResolvedValue({});
      const tokens = await service.issueTokens('user-1');

      prisma.refreshToken.findUnique.mockResolvedValue({
        id: 'rt-1',
        userId: 'user-1',
        familyId: expect.any(String),
        revokedAt: null,
        expiresAt: new Date(Date.now() + 1000 * 60),
      });
      prisma.refreshToken.update.mockResolvedValue({});

      const rotated = await service.rotateRefreshToken(tokens.refreshToken);

      expect(rotated.refreshToken).not.toBe(tokens.refreshToken);
      expect(prisma.refreshToken.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'rt-1' },
          data: expect.objectContaining({ revokedAt: expect.any(Date) }),
        }),
      );
    });

    it('revokes the whole token family on reuse of a rotated token', async () => {
      prisma.refreshToken.findUnique.mockResolvedValue({
        id: 'rt-1',
        userId: 'user-1',
        familyId: 'family-1',
        revokedAt: new Date(),
        expiresAt: new Date(Date.now() + 1000 * 60),
      });
      prisma.refreshToken.updateMany.mockResolvedValue({});

      const { token } = (
        service as unknown as {
          signRefreshToken: (userId: string, familyId: string) => { token: string };
        }
      ).signRefreshToken('user-1', 'family-1');

      await expect(service.rotateRefreshToken(token)).rejects.toThrow(
        UnauthorizedException,
      );
      expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
        where: { familyId: 'family-1', revokedAt: null },
        data: { revokedAt: expect.any(Date) },
      });
    });

    it('rejects a malformed/invalid refresh token', async () => {
      await expect(service.rotateRefreshToken('not-a-jwt')).rejects.toThrow(
        UnauthorizedException,
      );
    });
  });

  describe('revokeRefreshToken (logout)', () => {
    it('is a no-op when no token is provided', async () => {
      await expect(service.revokeRefreshToken(undefined)).resolves.toBeUndefined();
      expect(prisma.refreshToken.findUnique).not.toHaveBeenCalled();
    });

    it('marks an existing, unrevoked token as revoked', async () => {
      prisma.refreshToken.create.mockResolvedValue({});
      const tokens = await service.issueTokens('user-1');

      prisma.refreshToken.findUnique.mockResolvedValue({
        id: 'rt-1',
        revokedAt: null,
      });
      prisma.refreshToken.update.mockResolvedValue({});

      await service.revokeRefreshToken(tokens.refreshToken);

      expect(prisma.refreshToken.update).toHaveBeenCalledWith({
        where: { id: 'rt-1' },
        data: { revokedAt: expect.any(Date) },
      });
    });

    it('does nothing if the token is unknown', async () => {
      prisma.refreshToken.findUnique.mockResolvedValue(null);

      await service.revokeRefreshToken('some-token');

      expect(prisma.refreshToken.update).not.toHaveBeenCalled();
    });
  });
});
