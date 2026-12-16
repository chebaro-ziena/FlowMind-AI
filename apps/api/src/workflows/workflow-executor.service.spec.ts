import { ConfigService } from '@nestjs/config';
import { MetricsService } from '../metrics/metrics.service';
import { ConditionEvaluator } from './condition-evaluator';
import { WorkflowExecutorService } from './workflow-executor.service';

describe('WorkflowExecutorService', () => {
  let prisma: {
    workflowExecution: { findFirst: jest.Mock; update: jest.Mock };
    workflowStepRun: { findUnique: jest.Mock; upsert: jest.Mock; findMany: jest.Mock; create: jest.Mock };
    membership: { findUnique: jest.Mock; findMany: jest.Mock };
    approvalRequest: { create: jest.Mock };
    auditLog: { create: jest.Mock };
    $transaction: jest.Mock;
  };
  let toolExecutor: { execute: jest.Mock };
  let llmService: { generateCompletion: jest.Mock };
  let agentService: { run: jest.Mock };
  let notificationsService: { create: jest.Mock };
  let realtimePublisher: { publish: jest.Mock };
  let service: WorkflowExecutorService;

  const configService = {
    get: (key: string) => {
      if (key === 'WORKFLOW_MAX_STEP_ATTEMPTS') return '2';
      if (key === 'WORKFLOW_STEP_TIMEOUT_MS') return '1000';
      if (key === 'WORKFLOW_MAX_EXECUTION_TIME_MS') return '5000';
      return undefined;
    },
  } as unknown as ConfigService;

  const stepRunStore = new Map<string, { status: string; attempt: number; output?: unknown; startedAt?: Date }>();

  const execution = {
    id: 'exec-1',
    organizationId: 'org-a',
    workflowId: 'wf-1',
    triggeredById: 'user-1',
    status: 'PENDING',
  };

  beforeEach(() => {
    stepRunStore.clear();
    prisma = {
      workflowExecution: {
        findFirst: jest.fn().mockResolvedValue(undefined),
        update: jest.fn().mockResolvedValue(undefined),
      },
      workflowStepRun: {
        findUnique: jest.fn((args: { where: { workflowExecutionId_stepId: { stepId: string } } }) =>
          Promise.resolve(stepRunStore.get(args.where.workflowExecutionId_stepId.stepId)),
        ),
        upsert: jest.fn((args: { where: { workflowExecutionId_stepId: { stepId: string } }; create: unknown }) => {
          const stepId = args.where.workflowExecutionId_stepId.stepId;
          const prev = stepRunStore.get(stepId) ?? { status: 'PENDING', attempt: 0 };
          const next = { ...prev, ...(args.create as object) };
          stepRunStore.set(stepId, next as never);
          return Promise.resolve(next);
        }),
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn((args: { data: { stepId: string } }) => {
          const created = { id: `steprun-${args.data.stepId}`, ...args.data };
          stepRunStore.set(args.data.stepId, created as never);
          return Promise.resolve(created);
        }),
      },
      membership: {
        findUnique: jest.fn().mockResolvedValue({ role: { permissions: [{ key: 'document:read' }] } }),
        findMany: jest.fn().mockResolvedValue([]),
      },
      approvalRequest: { create: jest.fn().mockResolvedValue({ id: 'approval-1' }) },
      auditLog: { create: jest.fn().mockResolvedValue({ id: 'audit-1' }) },
      $transaction: jest.fn((fn: (tx: unknown) => unknown) => fn(prisma)),
    };
    toolExecutor = { execute: jest.fn() };
    llmService = { generateCompletion: jest.fn() };
    agentService = { run: jest.fn() };
    notificationsService = { create: jest.fn().mockResolvedValue(undefined) };
    realtimePublisher = { publish: jest.fn().mockResolvedValue(undefined) };

    service = new WorkflowExecutorService(
      prisma as never,
      toolExecutor as never,
      llmService as never,
      agentService as never,
      new ConditionEvaluator(),
      notificationsService as never,
      realtimePublisher as never,
      new MetricsService(),
      configService,
    );
  });

  const withDefinition = (steps: unknown[], entry: string) => ({
    ...execution,
    definition: { steps: { entry, steps } },
  });

  it('runs a two-step TOOL sequence in order and completes the execution', async () => {
    prisma.workflowExecution.findFirst.mockResolvedValue(
      withDefinition(
        [
          { id: 'a', type: 'TOOL', toolName: 'echo', input: { v: 1 }, next: 'b' },
          { id: 'b', type: 'TOOL', toolName: 'echo', input: { v: '{{steps.a.output.value}}' } },
        ],
        'a',
      ),
    );
    toolExecutor.execute.mockResolvedValue({ success: true, data: { value: 42 } });

    await service.executeWorkflow({ executionId: 'exec-1', organizationId: 'org-a' });

    expect(toolExecutor.execute).toHaveBeenCalledTimes(2);
    expect(toolExecutor.execute.mock.calls[0][0]).toMatchObject({ name: 'echo' });
    expect(prisma.workflowExecution.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'COMPLETED' }) }),
    );
  });

  it('follows the onTrue branch of a CONDITION step', async () => {
    prisma.workflowExecution.findFirst.mockResolvedValue(
      withDefinition(
        [
          { id: 'a', type: 'TOOL', toolName: 'echo', input: {}, next: 'c' },
          {
            id: 'c',
            type: 'CONDITION',
            sourceStepId: 'a',
            condition: { field: 'value', operator: 'gt', value: 10 },
            onTrue: 'yes',
            onFalse: 'no',
          },
          { id: 'yes', type: 'TOOL', toolName: 'echo', input: {} },
          { id: 'no', type: 'TOOL', toolName: 'echo', input: {} },
        ],
        'a',
      ),
    );
    toolExecutor.execute.mockResolvedValue({ success: true, data: { value: 42 } });

    await service.executeWorkflow({ executionId: 'exec-1', organizationId: 'org-a' });

    // steps: a (tool), c (condition, no tool call), yes (tool) = 2 tool calls, never 'no'.
    expect(toolExecutor.execute).toHaveBeenCalledTimes(2);
    expect(stepRunStore.has('no')).toBe(false);
  });

  it('retries a failing TOOL step up to WORKFLOW_MAX_STEP_ATTEMPTS then succeeds', async () => {
    prisma.workflowExecution.findFirst.mockResolvedValue(
      withDefinition([{ id: 'a', type: 'TOOL', toolName: 'echo', input: {} }], 'a'),
    );
    toolExecutor.execute
      .mockResolvedValueOnce({ success: false, error: { code: 'TRANSIENT', message: 'boom' } })
      .mockResolvedValueOnce({ success: true, data: { ok: true } });

    await service.executeWorkflow({ executionId: 'exec-1', organizationId: 'org-a' });

    expect(toolExecutor.execute).toHaveBeenCalledTimes(2);
    expect(stepRunStore.get('a')?.status).toBe('COMPLETED');
  });

  it('marks the execution FAILED after exhausting step retries', async () => {
    prisma.workflowExecution.findFirst.mockResolvedValue(
      withDefinition([{ id: 'a', type: 'TOOL', toolName: 'echo', input: {} }], 'a'),
    );
    toolExecutor.execute.mockResolvedValue({ success: false, error: { code: 'PERM', message: 'nope' } });

    await service.executeWorkflow({ executionId: 'exec-1', organizationId: 'org-a' });

    expect(toolExecutor.execute).toHaveBeenCalledTimes(2); // WORKFLOW_MAX_STEP_ATTEMPTS = 2
    expect(prisma.workflowExecution.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'FAILED' }) }),
    );
  });

  it('does not re-execute a step already COMPLETED (idempotency on retry)', async () => {
    stepRunStore.set('a', { status: 'COMPLETED', attempt: 1, output: { value: 1 } });
    prisma.workflowStepRun.findMany.mockResolvedValue([{ stepId: 'a', output: { value: 1 } }]);
    prisma.workflowExecution.findFirst.mockResolvedValue(
      withDefinition(
        [
          { id: 'a', type: 'TOOL', toolName: 'echo', input: {}, next: 'b' },
          { id: 'b', type: 'TOOL', toolName: 'echo', input: {} },
        ],
        'a',
      ),
    );
    toolExecutor.execute.mockResolvedValue({ success: true, data: { value: 2 } });

    await service.executeWorkflow({ executionId: 'exec-1', organizationId: 'org-a' });

    // Only step 'b' should have actually invoked the tool executor.
    expect(toolExecutor.execute).toHaveBeenCalledTimes(1);
  });

  it('pauses at an APPROVAL step: creates a WAITING step run + PENDING approval and leaves the execution WAITING_APPROVAL', async () => {
    prisma.workflowExecution.findFirst.mockResolvedValue(
      withDefinition(
        [
          { id: 'a', type: 'TOOL', toolName: 'echo', input: {}, next: 'gate' },
          {
            id: 'gate',
            type: 'APPROVAL',
            title: 'Please approve',
            assignedRole: 'MANAGER',
            approvedNextStep: 'yes',
            rejectedNextStep: 'no',
          },
          { id: 'yes', type: 'TOOL', toolName: 'echo', input: {} },
          { id: 'no', type: 'TOOL', toolName: 'echo', input: {} },
        ],
        'a',
      ),
    );
    toolExecutor.execute.mockResolvedValue({ success: true, data: { value: 1 } });

    await service.executeWorkflow({ executionId: 'exec-1', organizationId: 'org-a' });

    // Only step 'a' ran; execution stopped at the approval gate.
    expect(toolExecutor.execute).toHaveBeenCalledTimes(1);
    expect(prisma.approvalRequest.create).toHaveBeenCalledTimes(1);
    expect(prisma.approvalRequest.create.mock.calls[0][0]).toMatchObject({
      data: expect.objectContaining({ assignedToRole: 'MANAGER' }),
    });
    expect(stepRunStore.get('gate')).toMatchObject({ status: 'WAITING' });
    // The execution must never be marked COMPLETED while paused.
    expect(prisma.workflowExecution.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: 'WAITING_APPROVAL' } }),
    );
    expect(prisma.workflowExecution.update).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'COMPLETED' }) }),
    );
  });

  it('is idempotent when the same job is redelivered after the approval is already pending', async () => {
    stepRunStore.set('gate', { status: 'WAITING', attempt: 1 });
    prisma.workflowExecution.findFirst.mockResolvedValue(
      withDefinition(
        [{ id: 'gate', type: 'APPROVAL', title: 'x', assignedRole: 'MANAGER' }],
        'gate',
      ),
    );

    await service.executeWorkflow({ executionId: 'exec-1', organizationId: 'org-a' });

    expect(prisma.approvalRequest.create).not.toHaveBeenCalled();
  });

  it('resumes from a resolved APPROVAL step and follows the approvedNextStep branch', async () => {
    stepRunStore.set('gate', { status: 'COMPLETED', attempt: 1, output: { decision: 'APPROVED' } });
    prisma.workflowStepRun.findMany.mockResolvedValue([{ stepId: 'gate', output: { decision: 'APPROVED' } }]);
    prisma.workflowExecution.findFirst.mockResolvedValue(
      withDefinition(
        [
          {
            id: 'gate',
            type: 'APPROVAL',
            title: 'x',
            assignedRole: 'MANAGER',
            approvedNextStep: 'yes',
            rejectedNextStep: 'no',
          },
          { id: 'yes', type: 'TOOL', toolName: 'echo', input: {} },
          { id: 'no', type: 'TOOL', toolName: 'echo', input: {} },
        ],
        'gate',
      ),
    );
    toolExecutor.execute.mockResolvedValue({ success: true, data: {} });

    await service.executeWorkflow({ executionId: 'exec-1', organizationId: 'org-a' });

    expect(stepRunStore.has('no')).toBe(false);
    expect(stepRunStore.get('yes')).toMatchObject({ status: 'COMPLETED' });
    expect(prisma.workflowExecution.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'COMPLETED' }) }),
    );
  });

  it('is a no-op for an already-completed execution', async () => {
    prisma.workflowExecution.findFirst.mockResolvedValue({ ...execution, status: 'COMPLETED', definition: { steps: { entry: 'a', steps: [] } } });

    await service.executeWorkflow({ executionId: 'exec-1', organizationId: 'org-a' });

    expect(toolExecutor.execute).not.toHaveBeenCalled();
    expect(prisma.workflowExecution.update).not.toHaveBeenCalled();
  });
});
