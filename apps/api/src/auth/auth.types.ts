export interface SafeUser {
  id: string;
  email: string;
  name: string | null;
  createdAt: Date;
}

export interface AccessTokenPayload {
  sub: string;
  type: 'access';
  jti: string;
}

export interface RefreshTokenPayload {
  sub: string;
  type: 'refresh';
  jti: string;
  familyId: string;
}
