import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { AuthService } from '../auth.service';
import { AccessTokenPayload, SafeUser } from '../auth.types';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    configService: ConfigService,
    private readonly authService: AuthService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: configService.getOrThrow<string>('JWT_SECRET'),
    });
  }

  async validate(payload: AccessTokenPayload): Promise<SafeUser> {
    if (payload.type !== 'access') {
      throw new UnauthorizedException('UNAUTHORIZED');
    }

    const user = await this.authService.getSafeUserById(payload.sub);
    if (!user) {
      throw new UnauthorizedException('UNAUTHORIZED');
    }

    return user;
  }
}
