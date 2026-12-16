# Human-in-the-Loop (HITL) Approvals (Phase 11)

Adds an `APPROVAL` workflow step type that pauses a `WorkflowExecution` until
a human resolves it. Builds entirely on the Phase 10 workflow engine
(`apps/api/src/workflows/`) and its BullMQ queue — no second workflow
engine, queue, scheduler, or auth mechanism was introduced.

Out of scope (per spec): WebSockets/real-time push, email/Slack
notifications, a visual editor, advanced scheduling, and a general
workflow-cancellation feature (Phase 10 never added a cancel endpoint — see
"Cancellation" below).

## The pre-existing stub `Approval` model

`Approval` (id, organizationId, requestedById, `ApprovalStatus`
PENDING/APPROVED/REJECTED) already existed in the schema but is not
referenced by any application code (grep-verified). It is **left untouched**
rather than repurposed: it has no `EXPIRED`/`CANCELLED` states, no link to a
workflow execution or step, and reusing it would have required either
breaking its shape or bolting workflow-specific columns onto a
generic-sounding model. Instead this phase adds a new `ApprovalRequest`
model and a new `ApprovalRequestStatus` enum
(migration `20260907100000_add_approval_requests`).

## Data model

- **ApprovalRequest** — `organizationId`, `workflowExecutionId`,
  `workflowStepRunId` (unique — one approval per step run), `status`
  (`PENDING`/`APPROVED`/`REJECTED`/`EXPIRED`/`CANCELLED`), `title`,
  `description`, `assignedToUserId` XOR `assignedToRole`, `expiresAt`,
  `resolvedAt`/`resolvedByUserId`/`resolutionComment`.
- `StepRunStatus` gains a `WAITING` value (a step paused on an approval).
- `WorkflowRunStatus.WAITING_APPROVAL` already existed from Phase 10 and is
  reused as-is for the execution-level "paused" state — no duplicate enum
  value was added.

## Step definition

```json
{
  "id": "gate",
  "type": "APPROVAL",
  "title": "Approve before publishing",
  "description": "optional",
  "assignedToUserId": "…",        // exactly one of these two
  "assignedRole": "MANAGER",
  "approvedNextStep": "onApproved",
  "rejectedNextStep": "onRejected",
  "expiresInMs": 86400000
}
```

`WorkflowDefinitionValidator` checks shape or reference existence
(`approvedNextStep`/`rejectedNextStep` must exist, exactly one of
`assignedToUserId`/`assignedRole` set) at **definition** time. The assignee
itself is **not** validated against real org membership until **execution**
time (`WorkflowExecutorService.resolveApprovalAssignee`), since org
membership can change between authoring and running a workflow. An
`assignedToUserId` that is no longer a member, or an `assignedRole` that
isn't a real role name, permanently fails the step (and the execution).

## Pause / resume

1. The executor reaches an `APPROVAL` step (`handleApprovalStep`). If the
   step's `WorkflowStepRun` is already `COMPLETED` (i.e. this is a resumed
   run), it reads the recorded `decision` and continues down
   `approvedNextStep`/`rejectedNextStep`.
2. Otherwise, in one transaction: creates a `WorkflowStepRun` (`WAITING`),
   an `ApprovalRequest` (`PENDING`), sets `WorkflowExecution.status =
   WAITING_APPROVAL`, and writes an `AuditLog` row (`approval.created`).
   The job then returns normally — it is not a failure and is not retried.
3. **Idempotency under BullMQ redelivery**: `WorkflowStepRun` is unique on
   `(workflowExecutionId, stepId)`. If the job is redelivered while the step
   is still `WAITING`, the executor sees the existing row and no-ops instead
   of creating a second `ApprovalRequest`.
4. **Resolution** (`ApprovalsService.resolveApproval`, via the HTTP API):
   atomically flips the `ApprovalRequest` PENDING → APPROVED/REJECTED,
   marks the `WorkflowStepRun` COMPLETED with `{ decision, comment,
   resolvedByUserId }`, sets the execution back to `RUNNING`, writes an
   `AuditLog` row, then enqueues a normal `execute` job on the **existing**
   `WorkflowQueueService`/`WORKFLOW_EXECUTION_QUEUE` — never runs the rest
   of the workflow synchronously inside the HTTP request.
5. **Resume mechanism — a deliberate simplification vs. a separate "resume"
   job shape**: the re-enqueued job is the same `execute` job payload
   (`{executionId, organizationId}`). `WorkflowExecutorService` always
   re-walks the graph from `entry`, and every already-`COMPLETED` step
   (including the just-resolved approval step) is skipped via the engine's
   existing per-step idempotency check — so it reaches the resolved branch
   and continues without any new "resume from step" code path. This reuses
   the already-tested idempotency/retry/step-count/wall-clock-cap logic
   verbatim rather than adding a second, parallel execution path, at the
   cost of one extra DB read per already-completed step on resume (bounded
   by `WORKFLOW_MAX_STEPS`).

## Assignment & authorization

- Assignment is exactly one of a specific user (`assignedToUserId`) or a
  role name (`assignedToRole`), resolved from the workflow definition at
  execution time.
- To resolve (`approve`/`reject`), the caller must **both**:
  1. hold the `approval:approve` / `approval:reject` permission for the org
     (enforced by `PermissionsGuard`, same pattern as every other
     controller), **and**
  2. be the assigned user, or hold the assigned role — a permission holder
     who is neither is rejected with 403 (`NOT_THE_ASSIGNED_APPROVER`).
     Permission alone ("any org member with the approve permission") is
     deliberately not sufficient, so an approval always goes to its
     designated approver(s).
- `approval:read`/`approval:approve`/`approval:reject` were added to
  `PermissionKey`/`ROLE_PERMISSIONS` (`apps/api/src/common/permissions.ts`):
  ADMIN and MANAGER get all three; EMPLOYEE gets read + approve/reject
  (subject to assignment, as above); VIEWER gets read only. Re-seeded via
  the existing generic `prisma/seed.ts` (which derives Permission/Role rows
  from `ROLE_PERMISSIONS` automatically — no seed-script changes needed).

## Tenant isolation

Every `ApprovalRequest` lookup filters by `(id, organizationId)` together
(`ApprovalsService.loadOwnedApproval`), mirroring `WorkflowsService`. A
cross-org id 404s, never 403s. `organizationId` on the request is only ever
used as a lookup key; the resolving user's org membership is independently
re-verified by `OrganizationMembershipGuard` from the DB on every request.

## Race conditions

Two concurrent `approve`/`reject` (or `approve`+`reject`) calls both read
`PENDING`, but only one can win the atomic conditional update:

```ts
prisma.approvalRequest.updateMany({ where: { id, status: 'PENDING' }, data: { status: decision, ... } })
```

The loser sees `count === 0` and gets `409 APPROVAL_ALREADY_RESOLVED` — the
first decision is never silently overwritten. Covered by
`approvals.service.spec.ts` (unit, mocked `updateMany` count) and
`approvals.e2e-spec.ts` (real concurrent HTTP requests against Postgres).

## Expiration

`expiresInMs` on the step definition sets `ApprovalRequest.expiresAt` at
creation. **Check-on-access only** (no proactive sweeper): whenever
`resolveApproval` is called on a `PENDING` approval whose `expiresAt` has
passed, it atomically transitions PENDING → EXPIRED and returns `409
APPROVAL_EXPIRED` instead of granting the decision — the decision is never
applied.

**Documented limitation**: an expired approval that nobody ever tries to
resolve stays `PENDING` in the database and its workflow stays
`WAITING_APPROVAL` indefinitely, since there is no cron/scheduler sweeping
expired rows proactively. Building one was out of scope ("no new
scheduler/cron system"). If this becomes a problem, the natural extension
is a periodic job in the existing BullMQ worker process (mirroring
`DocumentProcessingWorkerService`'s pattern) that finds
`status: PENDING, expiresAt: { lt: now }` and applies the same transition —
deferred, not started.

## Cancellation

`ApprovalsService.cancelPendingForExecution(organizationId,
workflowExecutionId)` atomically cancels every `PENDING` `ApprovalRequest`
tied to an execution and writes an `approval.cancelled` audit row. **Phase
10 has no execution-cancel endpoint** (verified — `WorkflowsController` has
no `cancel` route), so this phase does not add one either (adding general
workflow cancellation is outside "only implement Phase 11"). The method is
implemented and unit/e2e-tested directly so that wiring it to a future
cancel endpoint is a one-line call, with no orphaned-approval risk deferred
to that future work.

## Audit

No existing `AuditLog` writer pattern existed in the codebase prior to this
phase (grep-verified). Rows are written directly via
`prisma.auditLog.create({ organizationId, userId?, action, metadata })`
for: `approval.created`, `approval.approved`, `approval.rejected`,
`approval.cancelled`. (`approval.created`/`approval.cancelled` have no
`userId` — they originate from the executor/service, not a specific HTTP
actor other than the original workflow trigger.) Expiration does not get
its own audit row in this phase (it is a side effect surfaced back to the
caller as a 409, not a first-class user action) — noted as a possible
future addition.

## API

All routes tenant-scoped under `/organizations/:organizationId/approvals`,
guarded by `JwtAuthGuard`, `OrganizationMembershipGuard`, `PermissionsGuard`:

- `GET /approvals?status=&assignedToUserId=&workflowId=` — list (`approval:read`).
- `GET /approvals/:approvalId` — detail (`approval:read`). Returns only the
  approval's own fields plus `context` = the approval step's own recorded
  input preview (`{title, description}`) — never the full execution's step
  graph, other steps' prompts/tool payloads, or stack traces.
- `POST /approvals/:approvalId/approve` `{comment?}` (`approval:approve`).
- `POST /approvals/:approvalId/reject` `{comment?}` (`approval:reject`) —
  **comment is required on reject** (`400 REJECTION_COMMENT_REQUIRED` if
  blank/missing); approval never requires one. This is the one consistent
  rule applied everywhere, so every rejection's audit trail explains why.

Error codes: `404` not found / cross-org (never `403` for existence),
`403` insufficient permission or not the assigned approver, `409` already
resolved / expired / race lost, `400` invalid input (including a missing
rejection comment).

## Frontend

`apps/web/src/app/approvals-test/page.tsx` — status-tab list + inline
detail (context, approve/reject with optional/required comment); backend
independently re-enforces authorization regardless of what the UI shows.
`apps/web/src/lib/api.ts` gained `listApprovals`/`getApproval`/
`approveApproval`/`rejectApproval` client functions.
`apps/web/src/app/workflows-test/page.tsx` gained a button to load a sample
definition containing an `APPROVAL` step, and already displays
`WAITING_APPROVAL` (and every other execution status) verbatim in its
execution-history list via polling the existing execution-status endpoint —
no WebSocket was added.

## Tests

- `workflow-definition-validator.spec.ts` — APPROVAL step shape/reference/
  cycle validation.
- `workflow-executor.service.spec.ts` — pause creates exactly one
  WAITING step run + PENDING approval and leaves the execution
  `WAITING_APPROVAL`; redelivered job is a no-op; resume picks the
  approved/rejected branch.
- `approvals.service.spec.ts` — tenant isolation, comment-on-reject rule,
  assignment authorization, the atomic race (concurrent resolution),
  expiration-on-access, cancellation.
- `apps/api/test/approvals.e2e-spec.ts` — full HTTP + real Postgres
  coverage: duplicate-delivery idempotency, role-based approve + resume to
  completion, unauthorized 403, rejection branch + required-comment 400,
  concurrent approve/reject race, expiration, tenant isolation (404),
  cancellation, and a Phase 10 regression (approval-free workflow still
  runs to completion/failure exactly as before).
