import {
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService, JwtSignOptions } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { createHash, randomUUID } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import {
  AccessTokenPayload,
  RefreshTokenPayload,
  SafeUser,
} from './auth.types';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';

const PASSWORD_SALT_ROUNDS = 12;

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  refreshTokenExpiresAt: Date;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
  ) {}

  private toSafeUser(user: {
    id: string;
    email: string;
    name: string | null;
    createdAt: Date;
  }): SafeUser {
    return {
      id: user.id,
      email: user.email,
      name: user.name,
      createdAt: user.createdAt,
    };
  }

  private normalizeEmail(email: string): string {
    return email.trim().toLowerCase();
  }

  private hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  /** Parses a duration like "15m", "7d", "30s", "1h", or a plain seconds count. */
  private parseExpiry(expiresIn: string): Date {
    const match = /^(\d+)(s|m|h|d)?$/.exec(expiresIn.trim());
    if (!match) {
      throw new Error(`Invalid duration: ${expiresIn}`);
    }
    const value = Number(match[1]);
    const unitSeconds: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400 };
    return new Date(Date.now() + value * unitSeconds[match[2] ?? 's'] * 1000);
  }

  async register(dto: RegisterDto): Promise<SafeUser> {
    const email = this.normalizeEmail(dto.email);

    const existing = await this.prisma.user.findUnique({ where: { email } });
    if (existing) {
      throw new ConflictException('EMAIL_ALREADY_REGISTERED');
    }

    const passwordHash = await bcrypt.hash(dto.password, PASSWORD_SALT_ROUNDS);

    const user = await this.prisma.user.create({
      data: {
        email,
        passwordHash,
        name: dto.name ?? null,
      },
    });

    return this.toSafeUser(user);
  }

  async validateCredentials(dto: LoginDto): Promise<SafeUser> {
    const email = this.normalizeEmail(dto.email);
    const user = await this.prisma.user.findUnique({ where: { email } });
    if (!user) {
      throw new UnauthorizedException('INVALID_CREDENTIALS');
    }

    const passwordValid = await bcrypt.compare(dto.password, user.passwordHash);
    if (!passwordValid) {
      throw new UnauthorizedException('INVALID_CREDENTIALS');
    }

    return this.toSafeUser(user);
  }

  private signAccessToken(userId: string): string {
    const payload: AccessTokenPayload = {
      sub: userId,
      type: 'access',
      jti: randomUUID(),
    };
    return this.jwtService.sign(payload, {
      secret: this.configService.getOrThrow<string>('JWT_SECRET'),
      expiresIn: this.configService.get<string>(
        'JWT_ACCESS_EXPIRES_IN',
        '15m',
      ) as JwtSignOptions['expiresIn'],
    });
  }

  private signRefreshToken(
    userId: string,
    familyId: string,
  ): { token: string; expiresIn: string } {
    const expiresIn = this.configService.get<string>(
      'JWT_REFRESH_EXPIRES_IN',
      '7d',
    );
    const payload: RefreshTokenPayload = {
      sub: userId,
      type: 'refresh',
      jti: randomUUID(),
      familyId,
    };
    const token = this.jwtService.sign(payload, {
      secret: this.configService.getOrThrow<string>('JWT_REFRESH_SECRET'),
      expiresIn: expiresIn as JwtSignOptions['expiresIn'],
    });
    return { token, expiresIn };
  }

  /** Issues a brand new access/refresh pair, starting a new refresh-token family. */
  async issueTokens(userId: string): Promise<TokenPair> {
    const familyId = randomUUID();
    return this.createAndStoreRefreshToken(userId, familyId);
  }

  private async createAndStoreRefreshToken(
    userId: string,
    familyId: string,
  ): Promise<TokenPair> {
    const { token: refreshToken, expiresIn } = this.signRefreshToken(
      userId,
      familyId,
    );
    const refreshTokenExpiresAt = this.parseExpiry(expiresIn);

    await this.prisma.refreshToken.create({
      data: {
        userId,
        tokenHash: this.hashToken(refreshToken),
        familyId,
        expiresAt: refreshTokenExpiresAt,
      },
    });

    return {
      accessToken: this.signAccessToken(userId),
      refreshToken,
      refreshTokenExpiresAt,
    };
  }

  /**
   * Verifies, rotates, and reissues a refresh token. Reuse of an already-rotated
   * (or revoked) token revokes its entire family, forcing re-authentication.
   */
  async rotateRefreshToken(rawToken: string): Promise<TokenPair> {
    try {
      this.jwtService.verify<RefreshTokenPayload>(rawToken, {
        secret: this.configService.getOrThrow<string>('JWT_REFRESH_SECRET'),
      });
    } catch {
      throw new UnauthorizedException('INVALID_REFRESH_TOKEN');
    }

    const tokenHash = this.hashToken(rawToken);
    const stored = await this.prisma.refreshToken.findUnique({
      where: { tokenHash },
    });

    if (!stored) {
      throw new UnauthorizedException('INVALID_REFRESH_TOKEN');
    }

    if (stored.revokedAt) {
      // Reused/revoked token: treat as compromised and kill the whole family.
      await this.prisma.refreshToken.updateMany({
        where: { familyId: stored.familyId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      throw new UnauthorizedException('SESSION_REVOKED');
    }

    if (stored.expiresAt.getTime() < Date.now()) {
      throw new UnauthorizedException('REFRESH_TOKEN_EXPIRED');
    }

    const rotated = await this.createAndStoreRefreshToken(
      stored.userId,
      stored.familyId,
    );

    await this.prisma.refreshToken.update({
      where: { id: stored.id },
      data: {
        revokedAt: new Date(),
        replacedByTokenHash: this.hashToken(rotated.refreshToken),
      },
    });

    return rotated;
  }

  /** Idempotent: revokes the token if it exists and is still valid; never throws. */
  async revokeRefreshToken(rawToken: string | undefined): Promise<void> {
    if (!rawToken) {
      return;
    }

    const tokenHash = this.hashToken(rawToken);
    const stored = await this.prisma.refreshToken.findUnique({
      where: { tokenHash },
    });

    if (stored && !stored.revokedAt) {
      await this.prisma.refreshToken.update({
        where: { id: stored.id },
        data: { revokedAt: new Date() },
      });
    }
  }

  async getSafeUserById(userId: string): Promise<SafeUser | null> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    return user ? this.toSafeUser(user) : null;
  }
}
