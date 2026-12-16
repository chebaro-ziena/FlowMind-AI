import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { MembershipContext } from '../common/membership-context';
import { PermissionKey } from '../common/permissions';
import { MetricsService } from '../metrics/metrics.service';
import { ApprovalsService } from './approvals.service';

describe('ApprovalsService', () => {
  let prisma: {
    approvalRequest: { findFirst: jest.Mock; findMany: jest.Mock; updateMany: jest.Mock; findUnique: jest.Mock };
    workflowStepRun: { findUnique: jest.Mock; update: jest.Mock };
    workflowExecution: { update: jest.Mock };
    auditLog: { create: jest.Mock };
  };
  let workflowQueue: { enqueueExecution: jest.Mock };
  let notificationsService: { create: jest.Mock };
  let realtimePublisher: { publish: jest.Mock };
  let service: ApprovalsService;

  const membership: MembershipContext = {
    membershipId: 'm1',
    organizationId: 'org-a',
    userId: 'user-1',
    role: { id: 'r1', name: 'MANAGER' },
    permissions: [PermissionKey.ApprovalApprove, PermissionKey.ApprovalReject, PermissionKey.ApprovalRead],
  };

  const pendingApproval = {
    id: 'approval-1',
    organizationId: 'org-a',
    workflowExecutionId: 'exec-1',
    workflowStepRunId: 'steprun-1',
    status: 'PENDING',
    assignedToUserId: null,
    assignedToRole: 'MANAGER',
    expiresAt: null as Date | null,
    createdAt: new Date(),
  };

  beforeEach(() => {
    prisma = {
      approvalRequest: {
        findFirst: jest.fn().mockResolvedValue(pendingApproval),
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUnique: jest.fn().mockResolvedValue({
          organizationId: 'org-a',
          assignedToUserId: null,
          workflowExecution: { triggeredById: 'user-2' },
        }),
      },
      workflowStepRun: { findUnique: jest.fn(), update: jest.fn() },
      workflowExecution: { update: jest.fn() },
      auditLog: { create: jest.fn() },
    };
    workflowQueue = { enqueueExecution: jest.fn().mockResolvedValue(undefined) };
    notificationsService = { create: jest.fn().mockResolvedValue(undefined) };
    realtimePublisher = { publish: jest.fn().mockResolvedValue(undefined) };
    service = new ApprovalsService(
      prisma as never,
      workflowQueue as never,
      notificationsService as never,
      realtimePublisher as never,
      new MetricsService(),
    );
  });

  it('404s for an approval outside the caller\'s organization (tenant isolation)', async () => {
    prisma.approvalRequest.findFirst.mockResolvedValue(undefined);
    await expect(
      service.resolveApproval('org-b', 'approval-1', membership, 'APPROVED', undefined),
    ).rejects.toThrow(NotFoundException);
  });

  it('requires a comment on rejection', async () => {
    await expect(
      service.resolveApproval('org-a', 'approval-1', membership, 'REJECTED', undefined),
    ).rejects.toThrow('REJECTION_COMMENT_REQUIRED');
  });

  it('rejects a resolver who is neither the assigned user nor holds the assigned role', async () => {
    const otherRole: MembershipContext = { ...membership, role: { id: 'r2', name: 'EMPLOYEE' } };
    await expect(
      service.resolveApproval('org-a', 'approval-1', otherRole, 'APPROVED', undefined),
    ).rejects.toThrow(ForbiddenException);
  });

  it('approves successfully, completes the step run, and enqueues a resume job', async () => {
    const result = await service.resolveApproval('org-a', 'approval-1', membership, 'APPROVED', undefined);

    expect(prisma.approvalRequest.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'approval-1', status: 'PENDING' }, data: expect.objectContaining({ status: 'APPROVED' }) }),
    );
    expect(prisma.workflowStepRun.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'steprun-1' },
        data: expect.objectContaining({ status: 'COMPLETED', output: expect.objectContaining({ decision: 'APPROVED' }) }),
      }),
    );
    expect(prisma.workflowExecution.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'exec-1' }, data: { status: 'RUNNING' } }),
    );
    expect(workflowQueue.enqueueExecution).toHaveBeenCalledWith({ executionId: 'exec-1', organizationId: 'org-a' });
    expect(prisma.auditLog.create).toHaveBeenCalled();
    expect(result).toBeDefined();
  });

  it('race condition: a second concurrent resolution loses with a 409 and never overwrites the first', async () => {
    // Simulate: the atomic updateMany's WHERE (status: PENDING) no longer
    // matches because another request already flipped it — this is exactly
    // what happens when two requests race, whichever loses sees count 0.
    prisma.approvalRequest.updateMany.mockResolvedValue({ count: 0 });

    await expect(
      service.resolveApproval('org-a', 'approval-1', membership, 'APPROVED', undefined),
    ).rejects.toThrow(ConflictException);
    expect(prisma.workflowStepRun.update).not.toHaveBeenCalled();
    expect(workflowQueue.enqueueExecution).not.toHaveBeenCalled();
  });

  it('expires an approval on access instead of granting the decision', async () => {
    prisma.approvalRequest.findFirst.mockResolvedValue({ ...pendingApproval, expiresAt: new Date(Date.now() - 1000) });

    await expect(
      service.resolveApproval('org-a', 'approval-1', membership, 'APPROVED', undefined),
    ).rejects.toThrow('APPROVAL_EXPIRED');

    expect(prisma.approvalRequest.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'EXPIRED' }) }),
    );
    expect(workflowQueue.enqueueExecution).not.toHaveBeenCalled();
  });

  it('rejects resolving an already-resolved approval with 409', async () => {
    prisma.approvalRequest.findFirst.mockResolvedValue({ ...pendingApproval, status: 'APPROVED' });
    await expect(
      service.resolveApproval('org-a', 'approval-1', membership, 'APPROVED', undefined),
    ).rejects.toThrow(ConflictException);
  });

  it('cancels every PENDING approval tied to an execution', async () => {
    prisma.approvalRequest.findMany.mockResolvedValue([{ id: 'approval-1' }, { id: 'approval-2' }]);
    await service.cancelPendingForExecution('org-a', 'exec-1');
    expect(prisma.approvalRequest.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: ['approval-1', 'approval-2'] }, status: 'PENDING' },
        data: expect.objectContaining({ status: 'CANCELLED' }),
      }),
    );
    expect(prisma.auditLog.create).toHaveBeenCalled();
  });
});
