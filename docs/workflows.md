# Workflow Automation Engine (Phase 10)

Lets an organization define a small step graph (tool calls, LLM calls,
structured conditionals), trigger it manually, and inspect its run history.
Reuses the existing tool (`ToolRegistry`/`ToolExecutor`), LLM (`LlmService`),
and BullMQ queue/worker infrastructure from Phases 6–9 rather than
introducing parallel abstractions.

Out of scope for this phase (deferred, not started): a visual builder, a
human-approval UI, a full cron scheduler, WebSockets, and any tool that
executes arbitrary code/shell/SQL/URLs. A webhook trigger was also skipped —
see "Deferred" below.

## Data model

- **Workflow** — tenant-scoped (`organizationId`), `name`, `description`,
  `status` (`DRAFT` / `ACTIVE` / `PAUSED`). Only an `ACTIVE` workflow can be
  triggered.
- **WorkflowDefinition** — an immutable, versioned step graph
  (`workflowId`, `version`, `steps` JSON). Editing a workflow's definition
  creates a new version; it never mutates a prior one.
- **WorkflowExecution** — one manual run, pinned to the specific
  `WorkflowDefinition` version it started with (so editing a workflow never
  changes the meaning of a run already in flight or completed). Tracks
  `status` (`PENDING` / `RUNNING` / `COMPLETED` / `FAILED` / `CANCELLED`),
  `triggeredById`, `startedAt`/`finishedAt`, `error`.
- **WorkflowStepRun** — per-step history for an execution: `stepId`,
  `status` (`PENDING` / `RUNNING` / `COMPLETED` / `FAILED` / `SKIPPED`),
  `attempt`, `input`/`output` snapshots, `error`. Unique on
  `(workflowExecutionId, stepId)` — this is what makes step execution
  idempotent (see "Idempotency and retries" below).

`Workflow`/`WorkflowDefinition`/`WorkflowExecution`/`WorkflowStepRun` replace
the `Workflow`/`WorkflowNode`/`WorkflowRun`/`WorkflowExecution` models from
the initial schema, which were created early on but never used by any
application code — migration
`20260907090000_workflow_execution_engine` drops and recreates them rather
than layering on deprecated columns.

## Step types

A definition is `{ entry: string, steps: StepDefinition[] }` — `entry` is
the id of the first step to run. Every step optionally declares where
execution goes next; a step with no outgoing edge ends that branch.

- **TOOL** — `{ id, type: 'TOOL', toolName, input, next? }`. `toolName` must
  be a name registered in `ToolRegistry` (the same tools available to chat).
  `input` is executed through the existing `ToolExecutor` trust boundary
  (schema validation, permission check, bounded timeout) with a
  server-derived `ToolExecutionContext` — the workflow's triggering user's
  *current* permissions, re-read from the database at run time, never
  cached from trigger time.
- **AI** — `{ id, type: 'AI', prompt, useKnowledgeBase?, next? }`. Calls
  `LlmService.generateCompletion` directly; with `useKnowledgeBase: true` it
  instead goes through `AgentService` (the same bounded tool-calling loop
  chat uses, so it can retrieve from the knowledge base mid-step).
- **CONDITION** — `{ id, type: 'CONDITION', sourceStepId, condition: { field, operator, value }, onTrue?, onFalse? }`.
  Picks a branch based on a prior step's output. No expression language: see
  "Safe condition evaluation" below.

A `TOOL`/`AI` step's `input`/`prompt` may reference an earlier step's output
via a `"{{steps.<stepId>.output...path}}"` placeholder (e.g.
`"{{steps.lookup.output.filename}}"`), resolved from a safe property-path
lookup (`template-resolver.ts`) — never interpolated as code.

## Definition validation

`WorkflowDefinitionValidator` runs on every create/update, before anything
is persisted, and rejects with a 400 on:

- malformed shape (missing `entry`, empty/duplicate step ids, unknown step
  `type`, missing required fields per type, invalid `CONDITION` operator);
- an unknown `toolName` (checked against the live `ToolRegistry`);
- more steps than `WORKFLOW_MAX_STEPS`;
- a **cycle** in the step graph — DFS with visited + in-progress sets over
  `next`/`onTrue`/`onFalse` edges;
- a step referencing another step's output that does not run strictly
  before it — checked via a topological order computed only after the graph
  is confirmed acyclic.

## Safe condition evaluation

`ConditionEvaluator` evaluates `{ field, operator, value }` against a prior
step's output via the same safe property-path lookup used for template
resolution — `getByPath` splits on `.` and indexes plain objects, no
`eval`, no `Function`, no dynamic code execution of any kind. Supported
operators: `eq`, `neq`, `gt`, `lt`, `gte`, `lte`, `contains` (string
substring or array membership). Numeric operators return `false` (not a
type-coerced comparison) when either side isn't a `number`.

## Execution model

Triggering a workflow (`POST .../workflows/:id/execute`) never runs
anything synchronously: it creates a `WorkflowExecution` row
(`PENDING`), enqueues a `workflow-execution` BullMQ job
(`WorkflowQueueService`, mirroring `ProcessingQueueService`), and returns
immediately. The standalone worker process (`pnpm worker:dev` / the
`worker` Docker service) consumes the queue via
`WorkflowExecutionWorkerService` and runs `WorkflowExecutorService`, which:

1. Loads the execution and its pinned `WorkflowDefinition` version.
2. Walks the graph from `entry`, following `next`/`onTrue`/`onFalse`.
   Because the graph is validated acyclic and bounded by
   `WORKFLOW_MAX_STEPS`, a run can visit at most that many steps — the
   engine also tracks a wall-clock deadline
   (`WORKFLOW_MAX_EXECUTION_TIME_MS`) as a second, independent termination
   guarantee.
3. For each step, persists a `WorkflowStepRun` transition
   (`RUNNING` → `COMPLETED`/`FAILED`) before moving on.
4. Marks the `WorkflowExecution` `COMPLETED` when the graph ends, or
   `FAILED` (with `error`) on a permanent step failure.

## Idempotency and retries

Each step is retried up to `WORKFLOW_MAX_STEP_ATTEMPTS` times, bounded by
`WORKFLOW_STEP_TIMEOUT_MS` per attempt — mirroring
`DocumentProcessorService`'s retryable-vs-permanent distinction:

- A `TOOL` step failure (`ToolExecutor` returning `{ success: false }`) is
  treated as retryable until attempts are exhausted, then the workflow
  fails permanently.
- An `AI` step failure is retryable when it's an `LlmProviderError` with
  `retryable: true` (rate limit, timeout, provider outage) and permanent
  otherwise (bad request, invalid config).

If the whole BullMQ job is retried (e.g. after a worker crash), the engine
re-loads the execution and, per step, checks for an existing `WorkflowStepRun`
row first: a step already `COMPLETED`/`SKIPPED` is never re-executed — its
stored `output` is reused to resume the graph walk from where it left off.

## API endpoints

All under `/organizations/:organizationId/workflows`, gated by
`JwtAuthGuard` + `OrganizationMembershipGuard` + `PermissionsGuard`, tenant-
scoped like every other module (`(id + organizationId)` together; ownership
failures are 404s, not 403s).

| Method | Path | Permission |
| --- | --- | --- |
| POST | `/` | `workflow:create` |
| GET | `/` | `workflow:read` |
| GET | `/:workflowId` | `workflow:read` |
| PATCH | `/:workflowId` | `workflow:update` |
| DELETE | `/:workflowId` | `workflow:delete` |
| POST | `/:workflowId/activate` | `workflow:activate` |
| POST | `/:workflowId/pause` | `workflow:activate` |
| POST | `/:workflowId/execute` | `workflow:execute` |
| GET | `/:workflowId/executions` | `workflow:read` |
| GET | `/executions/:executionId` | `workflow:read` |

## Deferred

A webhook trigger was skipped for this phase — it would need a per-workflow
secret/signature scheme to avoid unauthenticated arbitrary triggering, which
is more surface area than "manual execute + status polling" needs to prove
out the execution engine. The engine itself doesn't care how a
`WorkflowExecution` gets created, so adding a webhook trigger later is an
additive change (a new controller route that creates the row + enqueues),
not a rework.
