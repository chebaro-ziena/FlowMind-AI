# Notifications (Phase 12)

## Model

`Notification` (`apps/api/prisma/schema.prisma`): one row per (organization, user, event).

| field            | notes                                                              |
|------------------|---------------------------------------------------------------------|
| organizationId   | tenant scope                                                       |
| userId           | owning user — every read/write is scoped to (organizationId, userId) together |
| type             | `NotificationType` enum (see below)                                |
| title / message  | short human-readable strings                                       |
| data             | small JSON payload — ids/status/timestamp only, never definitions/prompts/secrets |
| readAt           | null while unread                                                   |
| createdAt        |                                                                       |

Indexes: `(organizationId, userId)`, `(organizationId, userId, readAt)`, `(organizationId, userId, createdAt)` — matching the actual list/unread-count/mark-read queries.

Migration: `apps/api/prisma/migrations/20260908080000_add_notifications/migration.sql` (hand-written, applied via `prisma migrate deploy`).

## Types (only ones actually emitted)

`APPROVAL_REQUIRED`, `APPROVAL_APPROVED`, `APPROVAL_REJECTED`, `APPROVAL_EXPIRED`, `APPROVAL_CANCELLED`,
`WORKFLOW_STARTED`, `WORKFLOW_WAITING`, `WORKFLOW_COMPLETED`, `WORKFLOW_FAILED`, `WORKFLOW_CANCELLED`.

`WORKFLOW_CANCELLED` has no trigger site in the codebase today — there is no workflow-execution-cancel endpoint (Phase 10/11 never added one; approval cancellation only cancels the pending `ApprovalRequest`s, not the execution itself). The type exists for forward compatibility but is never emitted.

## Creation

All writes go through `NotificationsService.create()` (`apps/api/src/notifications/notifications.service.ts`) — never from a controller. It is called from the exact points where approval/workflow state actually transitions:

- `apps/api/src/workflows/workflow-executor.service.ts` (worker process): execution PENDING→RUNNING (`WORKFLOW_STARTED`), pausing on an APPROVAL step (`WORKFLOW_WAITING` + `APPROVAL_REQUIRED` to the assignee(s)), COMPLETED, FAILED.
- `apps/api/src/approvals/approvals.service.ts` (API process): `resolveApproval` (`APPROVAL_APPROVED`/`APPROVAL_REJECTED`, and lazy-expiry `APPROVAL_EXPIRED`), `cancelPendingForExecution` (`APPROVAL_CANCELLED`).

`create()` both persists the row and publishes a small event on the `flowmind:notifications` Redis channel (see `docs/realtime.md`) so the bell updates live.

## APIs

All under `/organizations/:organizationId/notifications`, guarded by `JwtAuthGuard` + `OrganizationMembershipGuard` (membership required; no extra permission — a notification is always the caller's own).

- `GET /` — paginated list (`limit`, `offset`, `unreadOnly`), scoped to `(organizationId, callerUserId)`.
- `GET /unread-count` — `{ count }`.
- `POST /:notificationId/read` — marks one notification read; 404 if it doesn't exist or belongs to another user (never distinguished, to avoid leaking existence).
- `POST /read-all` — marks all of the caller's own unread notifications read; never touches another user's rows.

## Tenant + user isolation

Every query filters by `organizationId` **and** `userId` together (`NotificationsService`), mirroring `ApprovalsService`'s ownership-scoped lookups. `userId` always comes from `@CurrentMembership()` (JWT-derived, guard-verified), never from the request body or query string.
