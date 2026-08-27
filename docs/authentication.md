# Authentication

Phase 3 implements standalone user authentication in `apps/api` (NestJS). It
does not implement authorization, organization membership enforcement, or
RBAC guards — those belong to Phase 4, which builds on the `Role` /
`Permission` / `Membership` tables already present in the schema.

## Architecture

- `apps/api/src/auth/auth.module.ts` — wires Passport + JWT.
- `auth.service.ts` — password hashing/verification, token issuance,
  refresh-token rotation and revocation. All business logic lives here.
- `auth.controller.ts` — thin HTTP layer for the five endpoints below.
- `strategies/jwt.strategy.ts` + `guards/jwt-auth.guard.ts` — validates the
  access token on protected routes and attaches the user to the request.
- `dto/` — `class-validator` DTOs for register/login payloads.

## User model

`User.passwordHash` (bcrypt, 12 salt rounds) was added to the existing
`User` model from Phase 2. A new `RefreshToken` model stores refresh-token
state server-side (see [database.md](./database.md) for the full schema).

## Endpoints

| Method | Path            | Auth              | Notes |
|--------|-----------------|-------------------|-------|
| POST   | `/auth/register`| none              | Creates a `User`. Returns the safe user, never the password/hash. |
| POST   | `/auth/login`   | none              | Verifies credentials, issues an access token + sets the refresh cookie. |
| POST   | `/auth/refresh` | refresh cookie    | Rotates the refresh token, issues a new access token. |
| POST   | `/auth/logout`  | refresh cookie    | Revokes the refresh token, clears the cookie. Safe to call repeatedly. |
| GET    | `/auth/me`      | `Authorization: Bearer <accessToken>` | Returns the authenticated user. |

## Registration flow

1. `RegisterDto` validates email format, password (min 8 chars, at least one
   letter and one digit), and optional name.
2. Email is normalized (trimmed, lower-cased) before lookup/storage.
3. Duplicate emails are rejected with `409 EMAIL_ALREADY_REGISTERED`.
4. Password is hashed with bcrypt before the `User` row is created.

## Login flow

1. `LoginDto` validates shape only; credential checking happens in the
   service.
2. On any failure (unknown email or wrong password) the API returns a
   generic `401 INVALID_CREDENTIALS` — it never reveals which field was
   wrong.
3. On success, a new refresh-token *family* is started (`familyId`), an
   access token is signed, and the refresh token is set as an `HttpOnly`
   cookie.

## Access tokens

- Signed with `JWT_SECRET`, default lifetime `JWT_ACCESS_EXPIRES_IN` (15m).
- Payload: `{ sub: userId, type: 'access', jti }`. No sensitive data.
- Sent to the client in the JSON response body; the frontend is expected to
  hold it in memory only (never `localStorage`).

## Refresh tokens & rotation

- Signed with `JWT_REFRESH_SECRET`, default lifetime
  `JWT_REFRESH_EXPIRES_IN` (7d).
- Only a SHA-256 hash of each refresh token is stored in `RefreshToken`,
  never the raw token.
- Every successful `/auth/refresh` call rotates the token: the old row is
  marked `revokedAt` + `replacedByTokenHash`, and a new row is created in
  the same `familyId`.
- **Reuse detection**: if a request presents a refresh token whose stored
  row is already `revokedAt` (i.e. it was already rotated or logged out),
  the entire token family is revoked and `401 SESSION_REVOKED` is returned
  — this treats reuse as a signal of token theft.
- An expired-but-unused token returns `401 REFRESH_TOKEN_EXPIRED`; an
  unrecognized/invalid token returns `401 INVALID_REFRESH_TOKEN`.

## Cookie behavior

The refresh token is set as a cookie named `refresh_token`:

- `HttpOnly` — never exposed to frontend JavaScript.
- `Secure` when `NODE_ENV=production`.
- `SameSite=Lax`.
- `Path=/auth` — sent only to `/auth/*` endpoints.
- `expires` matches the refresh token's expiry.

## Logout

Reads the refresh cookie (if present), revokes the corresponding
`RefreshToken` row if it exists and isn't already revoked, and clears the
cookie. Always returns `200`, even with no/invalid session, so it's safe to
call unconditionally on the client.

## Error codes

Authentication failures use consistent string codes as the exception
message: `INVALID_CREDENTIALS`, `UNAUTHORIZED`, `INVALID_REFRESH_TOKEN`,
`REFRESH_TOKEN_EXPIRED`, `SESSION_REVOKED`, `EMAIL_ALREADY_REGISTERED`. No
password hashes, JWT secrets, refresh-token values, or stack traces are
ever returned.

## Environment variables

See `apps/api/.env.example`:

```
JWT_SECRET=...
JWT_ACCESS_EXPIRES_IN=15m
JWT_REFRESH_SECRET=...
JWT_REFRESH_EXPIRES_IN=7d
WEB_APP_URL=http://localhost:3000   # CORS origin allowed to send credentials
```

## Local testing

```bash
# start postgres/redis
docker compose up -d postgres redis

cd apps/api
cp .env.example .env        # fill in real secrets for anything beyond local dev
pnpm prisma:migrate
pnpm dev                    # http://localhost:4000

# unit tests
pnpm test

# e2e tests (register -> login -> me -> refresh -> me -> logout -> refresh-fails,
# plus invalid/expired/reused-token cases)
pnpm test:e2e
```

Frontend verification: `apps/web/src/app/auth-test/page.tsx` is a minimal
client page (not part of the eventual dashboard) that exercises
register/login/me/refresh/logout against the API using
`apps/web/src/lib/api.ts`. Run `pnpm dev` in `apps/web` and visit
`/auth-test`.
