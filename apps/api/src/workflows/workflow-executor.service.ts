import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AgentService } from '../agent/agent.service';
import { ToolExecutor } from '../agent/tool-executor';
import { PermissionKey, ROLE_NAMES } from '../common/permissions';
import { LlmService } from '../llm/llm.service';
import { LlmProviderError } from '../llm/llm-errors';
import { MetricsService } from '../metrics/metrics.service';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import { REALTIME_CHANNELS } from '../realtime/realtime-event.types';
import { RealtimePublisherService } from '../realtime/realtime-publisher.service';
import { ConditionEvaluator } from './condition-evaluator';
import { resolveTemplates } from './template-resolver';
import { WorkflowExecutionJobPayload } from './workflow-queue.constants';
import {
  AiStepDefinition,
  ApprovalStepDefinition,
  StepDefinition,
  ToolStepDefinition,
  WorkflowDefinitionGraph,
  WorkflowExecutionContext,
} from './workflow.types';

class PermanentStepError extends Error {}

/**
 * Worker-side execution engine. Loads an execution + its pinned definition
 * version, walks the (acyclic) step graph, and persists each step's
 * StepRun transactionally. Idempotent per step (an existing COMPLETED
 * StepRun is never re-executed — safe to retry the whole job), bounded by
 * WORKFLOW_MAX_STEPS (already enforced at definition-validation time, since
 * the graph is acyclic and cannot revisit a step) and by
 * WORKFLOW_MAX_EXECUTION_TIME_MS (wall-clock budget for the whole run).
 * Retries per step are bounded by WORKFLOW_MAX_STEP_ATTEMPTS with a
 * retryable/permanent distinction mirroring DocumentProcessorService.
 */
@Injectable()
export class WorkflowExecutorService {
  private readonly logger = new Logger(WorkflowExecutorService.name);
  private readonly maxStepAttempts: number;
  private readonly stepTimeoutMs: number;
  private readonly maxExecutionTimeMs: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly toolExecutor: ToolExecutor,
    private readonly llmService: LlmService,
    private readonly agentService: AgentService,
    private readonly conditionEvaluator: ConditionEvaluator,
    private readonly notificationsService: NotificationsService,
    private readonly realtimePublisher: RealtimePublisherService,
    private readonly metrics: MetricsService,
    configService: ConfigService,
  ) {
    this.maxStepAttempts = Number(configService.get('WORKFLOW_MAX_STEP_ATTEMPTS') ?? 3);
    this.stepTimeoutMs = Number(configService.get('WORKFLOW_STEP_TIMEOUT_MS') ?? 20000);
    this.maxExecutionTimeMs = Number(configService.get('WORKFLOW_MAX_EXECUTION_TIME_MS') ?? 120000);
  }

  async executeWorkflow(payload: WorkflowExecutionJobPayload): Promise<void> {
    const execution = await this.prisma.workflowExecution.findFirst({
      where: { id: payload.executionId, organizationId: payload.organizationId },
      include: { definition: true },
    });
    if (!execution) {
      this.logger.warn(`Skipping job for unknown execution ${payload.executionId}`);
      return;
    }
    if (execution.status === 'COMPLETED' || execution.status === 'FAILED' || execution.status === 'CANCELLED') {
      return; // idempotency: a duplicate/retried job for a finished execution is a no-op
    }

    const graph = execution.definition.steps as unknown as WorkflowDefinitionGraph;
    const stepsById = new Map(graph.steps.map((step) => [step.id, step]));
    const context = await this.buildExecutionContext(execution.organizationId, execution.triggeredById);

    let startedAt = execution.startedAt;
    if (execution.status === 'PENDING') {
      startedAt = new Date();
      await this.prisma.workflowExecution.update({
        where: { id: execution.id },
        data: { status: 'RUNNING', startedAt },
      });
      this.metrics.workflowsStartedTotal.inc();
      await this.emitWorkflowLifecycleEvent(execution.organizationId, execution.id, execution.workflowId, execution.triggeredById, 'RUNNING', 'WORKFLOW_STARTED', 'Workflow started', 'Your workflow execution has started.');
    }

    const deadline = Date.now() + this.maxExecutionTimeMs;
    const outputs: Record<string, unknown> = await this.loadCompletedOutputs(execution.id);

    let currentId: string | undefined = graph.entry;
    let visitedCount = 0;
    let paused = false;

    try {
      while (currentId) {
        if (Date.now() > deadline) {
          throw new PermanentStepError('WORKFLOW_EXECUTION_TIME_LIMIT_EXCEEDED');
        }
        // Bounded by construction: the definition graph is acyclic and has
        // at most WORKFLOW_MAX_STEPS nodes, so this can never spin forever;
        // the check is a defensive backstop against a future graph-shape bug.
        visitedCount += 1;
        if (visitedCount > graph.steps.length) {
          throw new PermanentStepError('WORKFLOW_STEP_VISIT_LIMIT_EXCEEDED');
        }

        const step = stepsById.get(currentId);
        if (!step) {
          throw new PermanentStepError(`UNKNOWN_STEP: ${currentId}`);
        }

        if (step.type === 'APPROVAL') {
          const outcome = await this.handleApprovalStep(
            execution.id,
            execution.organizationId,
            execution.workflowId,
            execution.triggeredById,
            step,
            outputs,
          );
          if (outcome.paused) {
            paused = true;
            break;
          }
          currentId = outcome.nextStepId;
          continue;
        }

        currentId = await this.runStep(execution.id, step, outputs, context);
      }

      if (!paused) {
        const finishedAt = new Date();
        await this.prisma.workflowExecution.update({
          where: { id: execution.id },
          data: { status: 'COMPLETED', finishedAt },
        });
        this.metrics.workflowsCompletedTotal.inc();
        this.recordExecutionDuration('completed', startedAt, finishedAt);
        await this.emitWorkflowLifecycleEvent(execution.organizationId, execution.id, execution.workflowId, execution.triggeredById, 'COMPLETED', 'WORKFLOW_COMPLETED', 'Workflow completed', 'Your workflow execution completed successfully.');
      }
    } catch (error) {
      const isPermanent = error instanceof PermanentStepError;
      const message = (error as Error).message ?? 'WORKFLOW_EXECUTION_FAILED';
      this.logger.error(`Workflow execution ${execution.id} failed: ${message}`);
      const finishedAt = new Date();
      await this.prisma.workflowExecution.update({
        where: { id: execution.id },
        data: { status: 'FAILED', finishedAt, error: message },
      });
      this.metrics.workflowsFailedTotal.inc();
      this.recordExecutionDuration('failed', startedAt, finishedAt);
      await this.emitWorkflowLifecycleEvent(execution.organizationId, execution.id, execution.workflowId, execution.triggeredById, 'FAILED', 'WORKFLOW_FAILED', 'Workflow failed', 'Your workflow execution failed.');
      if (!isPermanent) {
        throw error; // transient — let the queue retry the whole job
      }
    }
  }

  /** No-op if startedAt is unavailable (defensive only — startedAt is always set once RUNNING). */
  private recordExecutionDuration(status: 'completed' | 'failed', startedAt: Date | null, finishedAt: Date): void {
    if (!startedAt) return;
    this.metrics.workflowExecutionDurationSeconds.observe(
      { status },
      (finishedAt.getTime() - startedAt.getTime()) / 1000,
    );
  }

  /** Publishes an org-wide execution-status event (for live execution-page updates) and creates a per-user notification for the triggering user. Payload is deliberately small — ids/status/timestamp only. */
  private async emitWorkflowLifecycleEvent(
    organizationId: string,
    executionId: string,
    workflowId: string,
    triggeredById: string,
    status: string,
    notificationType: 'WORKFLOW_STARTED' | 'WORKFLOW_WAITING' | 'WORKFLOW_COMPLETED' | 'WORKFLOW_FAILED' | 'WORKFLOW_CANCELLED',
    title: string,
    message: string,
  ): Promise<void> {
    await this.realtimePublisher.publish(REALTIME_CHANNELS.workflowEvents, {
      type: 'WORKFLOW_EXECUTION_UPDATED',
      organizationId,
      data: { executionId, workflowId, status },
      timestamp: new Date().toISOString(),
    });
    await this.notificationsService.create({
      organizationId,
      userId: triggeredById,
      type: notificationType,
      title,
      message,
      data: { executionId, workflowId, status },
    });
  }

  /** Runs one step (with its own idempotency + retry loop) and returns the next step id to run, or undefined to end. */
  private async runStep(
    executionId: string,
    step: StepDefinition,
    outputs: Record<string, unknown>,
    context: WorkflowExecutionContext,
  ): Promise<string | undefined> {
    const existing = await this.prisma.workflowStepRun.findUnique({
      where: { workflowExecutionId_stepId: { workflowExecutionId: executionId, stepId: step.id } },
    });
    if (existing?.status === 'COMPLETED' || existing?.status === 'SKIPPED') {
      outputs[step.id] = existing.output;
      return this.nextStepId(step, existing.output);
    }

    let attempt = existing?.attempt ?? 0;
    let lastError: string | undefined;

    while (attempt < this.maxStepAttempts) {
      attempt += 1;
      if (attempt > 1) {
        this.metrics.workflowRetriesTotal.inc();
      }
      await this.upsertStepRun(executionId, step.id, {
        status: 'RUNNING',
        attempt,
        startedAt: existing?.startedAt ?? new Date(),
        input: this.stepInputPreview(step, outputs),
      });

      try {
        const output = await this.withTimeout(this.executeStep(step, outputs, context), this.stepTimeoutMs);
        await this.upsertStepRun(executionId, step.id, {
          status: 'COMPLETED',
          finishedAt: new Date(),
          output: output as object,
          error: null,
        });
        outputs[step.id] = output;
        return this.nextStepId(step, output);
      } catch (error) {
        if (error instanceof PermanentStepError) {
          await this.upsertStepRun(executionId, step.id, {
            status: 'FAILED',
            finishedAt: new Date(),
            error: error.message,
          });
          throw error;
        }
        lastError = (error as Error).message ?? 'STEP_FAILED';
        this.logger.warn(`Step ${step.id} attempt ${attempt} failed: ${lastError}`);
      }
    }

    await this.upsertStepRun(executionId, step.id, {
      status: 'FAILED',
      finishedAt: new Date(),
      error: lastError ?? 'STEP_RETRIES_EXHAUSTED',
    });
    throw new PermanentStepError(lastError ?? 'STEP_RETRIES_EXHAUSTED');
  }

  /**
   * Reaches an APPROVAL step. If it was already resolved (StepRun
   * COMPLETED — set by WorkflowApprovalService.resolveApproval on the HTTP
   * side), picks the branch and continues. Otherwise ensures exactly one
   * PENDING ApprovalRequest exists for this step (idempotent under BullMQ
   * job redelivery via the WorkflowStepRun unique constraint) and pauses:
   * the DB (WAITING/WAITING_APPROVAL) is the sole source of truth, nothing
   * about the pause is held in the queue/job itself.
   */
  private async handleApprovalStep(
    executionId: string,
    organizationId: string,
    workflowId: string,
    triggeredById: string,
    step: ApprovalStepDefinition,
    outputs: Record<string, unknown>,
  ): Promise<{ paused: true } | { paused: false; nextStepId?: string }> {
    const existing = await this.prisma.workflowStepRun.findUnique({
      where: { workflowExecutionId_stepId: { workflowExecutionId: executionId, stepId: step.id } },
    });

    if (existing?.status === 'COMPLETED') {
      outputs[step.id] = existing.output;
      const decision = (existing.output as { decision?: string } | null)?.decision;
      const nextStepId = decision === 'APPROVED' ? step.approvedNextStep : step.rejectedNextStep;
      return { paused: false, nextStepId };
    }

    if (existing?.status === 'WAITING') {
      // Already created on a prior (possibly redelivered) attempt at this job — no-op.
      return { paused: true };
    }

    if (existing) {
      // A stale PENDING/RUNNING/FAILED row from before this step became an
      // APPROVAL step is not expected in practice; treat conservatively as
      // a permanent misconfiguration rather than silently overwriting it.
      throw new PermanentStepError(`APPROVAL_STEP_IN_UNEXPECTED_STATE: ${step.id}`);
    }

    const assignee = await this.resolveApprovalAssignee(organizationId, step);

    const { approvalRequest } = await this.prisma.$transaction(async (tx) => {
      const stepRun = await tx.workflowStepRun.create({
        data: {
          workflowExecutionId: executionId,
          stepId: step.id,
          status: 'WAITING',
          attempt: 1,
          input: { title: step.title, description: step.description ?? null },
          startedAt: new Date(),
        },
      });
      const createdApprovalRequest = await tx.approvalRequest.create({
        data: {
          organizationId,
          workflowExecutionId: executionId,
          workflowStepRunId: stepRun.id,
          title: step.title,
          description: step.description ?? null,
          assignedToUserId: assignee.userId,
          assignedToRole: assignee.role,
          expiresAt: step.expiresInMs ? new Date(Date.now() + step.expiresInMs) : null,
        },
      });
      await tx.workflowExecution.update({
        where: { id: executionId },
        data: { status: 'WAITING_APPROVAL' },
      });
      await tx.auditLog.create({
        data: {
          organizationId,
          action: 'approval.created',
          metadata: { workflowExecutionId: executionId, stepId: step.id },
        },
      });
      return { approvalRequest: createdApprovalRequest };
    });

    this.metrics.approvalsCreatedTotal.inc();
    this.metrics.workflowsWaitingTotal.inc();
    await this.notifyApprovalRequired(organizationId, approvalRequest.id, executionId, assignee);
    await this.emitWorkflowLifecycleEvent(
      organizationId,
      executionId,
      workflowId,
      triggeredById,
      'WAITING_APPROVAL',
      'WORKFLOW_WAITING',
      'Workflow waiting for approval',
      'Your workflow execution is paused, waiting on an approval decision.',
    );

    return { paused: true };
  }

  /** Notifies the assigned user, or every org member holding the assigned role, that an approval is required. Also broadcasts an org-wide approval event for live approvals-list updates. */
  private async notifyApprovalRequired(
    organizationId: string,
    approvalId: string,
    workflowExecutionId: string,
    assignee: { userId?: string; role?: string },
  ): Promise<void> {
    await this.realtimePublisher.publish(REALTIME_CHANNELS.approvalEvents, {
      type: 'APPROVAL_UPDATED',
      organizationId,
      data: { approvalId, workflowExecutionId, status: 'PENDING' },
      timestamp: new Date().toISOString(),
    });

    const recipientUserIds = assignee.userId
      ? [assignee.userId]
      : (
          await this.prisma.membership.findMany({
            where: { organizationId, role: { name: assignee.role } },
            select: { userId: true },
          })
        ).map((m) => m.userId);

    await Promise.all(
      recipientUserIds.map((userId) =>
        this.notificationsService.create({
          organizationId,
          userId,
          type: 'APPROVAL_REQUIRED',
          title: 'Approval required',
          message: 'A workflow step is waiting on your approval decision.',
          data: { approvalId, workflowExecutionId },
        }),
      ),
    );
  }

  /** Validated against real org membership/roles at execution time, never trusting the definition alone (membership can change since the workflow was authored). */
  private async resolveApprovalAssignee(
    organizationId: string,
    step: ApprovalStepDefinition,
  ): Promise<{ userId?: string; role?: string }> {
    if (step.assignedToUserId) {
      const membership = await this.prisma.membership.findUnique({
        where: { userId_organizationId: { userId: step.assignedToUserId, organizationId } },
      });
      if (!membership) {
        throw new PermanentStepError(`APPROVAL_ASSIGNEE_NOT_A_MEMBER: ${step.id}`);
      }
      return { userId: step.assignedToUserId };
    }
    if (step.assignedRole && (ROLE_NAMES as readonly string[]).includes(step.assignedRole)) {
      return { role: step.assignedRole };
    }
    throw new PermanentStepError(`APPROVAL_ASSIGNEE_INVALID: ${step.id}`);
  }

  private async executeStep(
    step: StepDefinition,
    outputs: Record<string, unknown>,
    context: WorkflowExecutionContext,
  ): Promise<unknown> {
    if (step.type === 'TOOL') {
      return this.executeToolStep(step, outputs, context);
    }
    if (step.type === 'AI') {
      return this.executeAiStep(step, outputs, context);
    }
    if (step.type === 'APPROVAL') {
      // Defensive only: the executor loop always routes APPROVAL steps to
      // handleApprovalStep() and never reaches runStep()/executeStep() for them.
      throw new PermanentStepError(`APPROVAL_STEP_MUST_BE_HANDLED_SEPARATELY: ${step.id}`);
    }
    // CONDITION
    const sourceOutput = outputs[step.sourceStepId];
    const result = this.conditionEvaluator.evaluate(step.condition, sourceOutput);
    return { result };
  }

  private async executeToolStep(
    step: ToolStepDefinition,
    outputs: Record<string, unknown>,
    context: WorkflowExecutionContext,
  ): Promise<unknown> {
    const resolvedInput = resolveTemplates(step.input, outputs) as Record<string, unknown>;
    const result = await this.toolExecutor.execute(
      { id: step.id, name: step.toolName, arguments: JSON.stringify(resolvedInput) },
      context,
    );
    if (!result.success) {
      // ToolExecutor already bounds tool execution to a timeout and never
      // throws; treat a failed tool call as retryable (transient by
      // default — e.g. a momentary downstream failure) up to the step's
      // attempt budget, then it becomes a permanent workflow failure.
      throw new Error(`TOOL_STEP_FAILED: ${result.error.code}`);
    }
    return result.data;
  }

  private async executeAiStep(
    step: AiStepDefinition,
    outputs: Record<string, unknown>,
    context: WorkflowExecutionContext,
  ): Promise<unknown> {
    const prompt = resolveTemplates(step.prompt, outputs) as string;
    try {
      if (step.useKnowledgeBase) {
        const result = await this.agentService.run({
          system: 'You are a workflow step. Answer the prompt concisely using available tools if helpful.',
          messages: [{ role: 'user', content: prompt }],
          context,
        });
        return { answer: result.answer, sources: result.sources };
      }
      const result = await this.llmService.generateCompletion({
        system: 'You are a workflow step. Answer the prompt concisely.',
        messages: [{ role: 'user', content: prompt }],
      });
      return { answer: result.content };
    } catch (error) {
      if (error instanceof LlmProviderError && !error.retryable) {
        throw new PermanentStepError(error.message);
      }
      throw error; // transient — retried within the step's attempt budget
    }
  }

  /** Re-derives the triggering user's current permissions server-side (mirrors OrganizationMembershipGuard) — never trusts stale/cached permissions. */
  private async buildExecutionContext(
    organizationId: string,
    userId: string,
  ): Promise<WorkflowExecutionContext> {
    const membership = await this.prisma.membership.findUnique({
      where: { userId_organizationId: { userId, organizationId } },
      include: { role: { include: { permissions: true } } },
    });
    const permissions = (membership?.role.permissions.map((p) => p.key) ?? []) as PermissionKey[];
    return { organizationId, userId, permissions };
  }

  private nextStepId(step: StepDefinition, output: unknown): string | undefined {
    if (step.type === 'CONDITION') {
      const passed = (output as { result?: boolean })?.result === true;
      return passed ? step.onTrue : step.onFalse;
    }
    if (step.type === 'APPROVAL') {
      // Never reached via runStep() (see handleApprovalStep), kept only for exhaustiveness.
      const decision = (output as { decision?: string } | null)?.decision;
      return decision === 'APPROVED' ? step.approvedNextStep : step.rejectedNextStep;
    }
    return step.next;
  }

  private stepInputPreview(step: StepDefinition, outputs: Record<string, unknown>): object {
    if (step.type === 'TOOL') return resolveTemplates(step.input, outputs) as object;
    if (step.type === 'AI') return { prompt: resolveTemplates(step.prompt, outputs) };
    if (step.type === 'APPROVAL') return { title: step.title };
    return { sourceStepId: step.sourceStepId, condition: step.condition };
  }

  private async loadCompletedOutputs(executionId: string): Promise<Record<string, unknown>> {
    const rows = await this.prisma.workflowStepRun.findMany({
      where: { workflowExecutionId: executionId, status: { in: ['COMPLETED', 'SKIPPED'] } },
    });
    return Object.fromEntries(rows.map((row) => [row.stepId, row.output]));
  }

  private async upsertStepRun(
    executionId: string,
    stepId: string,
    data: {
      status: 'RUNNING' | 'COMPLETED' | 'FAILED';
      attempt?: number;
      startedAt?: Date;
      finishedAt?: Date;
      input?: object;
      output?: object;
      error?: string | null;
    },
  ): Promise<void> {
    await this.prisma.workflowStepRun.upsert({
      where: { workflowExecutionId_stepId: { workflowExecutionId: executionId, stepId } },
      create: {
        workflowExecutionId: executionId,
        stepId,
        status: data.status,
        attempt: data.attempt ?? 1,
        input: data.input,
        output: data.output,
        error: data.error ?? undefined,
        startedAt: data.startedAt,
        finishedAt: data.finishedAt,
      },
      update: {
        status: data.status,
        attempt: data.attempt,
        input: data.input,
        output: data.output,
        error: data.error,
        startedAt: data.startedAt,
        finishedAt: data.finishedAt,
      },
    });
  }

  private withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('STEP_TIMEOUT')), ms);
      promise.then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (error) => {
          clearTimeout(timer);
          reject(error);
        },
      );
    });
  }
}
