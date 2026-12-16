import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { MembershipContext } from '../common/membership-context';
import { PermissionKey } from '../common/permissions';
import { MetricsService } from '../metrics/metrics.service';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import { REALTIME_CHANNELS } from '../realtime/realtime-event.types';
import { RealtimePublisherService } from '../realtime/realtime-publisher.service';
import { WorkflowQueueService } from '../workflows/workflow-queue.service';
import { ListApprovalsDto } from './dto/list-approvals.dto';

const APPROVAL_SELECT = {
  id: true,
  organizationId: true,
  workflowExecutionId: true,
  workflowStepRunId: true,
  status: true,
  title: true,
  description: true,
  assignedToUserId: true,
  assignedToRole: true,
  createdAt: true,
  expiresAt: true,
  resolvedAt: true,
  resolvedByUserId: true,
  resolutionComment: true,
} as const;

type Decision = 'APPROVED' | 'REJECTED';

/**
 * Tenant-scoped HITL approval read + resolution. Every query filters by
 * (id + organizationId) together (cross-org lookups 404, mirroring
 * WorkflowsService), and the actual pause/resume of the workflow it gates
 * is driven by WorkflowExecutorService/WorkflowQueueService — this service
 * never runs workflow steps itself.
 */
@Injectable()
export class ApprovalsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly workflowQueue: WorkflowQueueService,
    private readonly notificationsService: NotificationsService,
    private readonly realtimePublisher: RealtimePublisherService,
    private readonly metrics: MetricsService,
  ) {}

  async listApprovals(organizationId: string, filters: ListApprovalsDto) {
    return this.prisma.approvalRequest.findMany({
      where: {
        organizationId,
        status: filters.status,
        assignedToUserId: filters.assignedToUserId,
        workflowExecution: filters.workflowId ? { workflowId: filters.workflowId } : undefined,
      },
      orderBy: { createdAt: 'desc' },
      select: {
        ...APPROVAL_SELECT,
        workflowExecution: { select: { id: true, workflowId: true, status: true } },
      },
    });
  }

  async getApproval(organizationId: string, approvalId: string) {
    const approval = await this.loadOwnedApproval(organizationId, approvalId);
    // Bound "relevant context" to the approval step's own recorded input
    // preview (title/description) rather than the whole execution's step
    // graph/outputs, which may contain other steps' prompts/tool payloads.
    const stepRun = await this.prisma.workflowStepRun.findUnique({
      where: { id: approval.workflowStepRunId },
      select: { input: true, status: true },
    });
    return {
      ...approval,
      context: stepRun?.input ?? null,
    };
  }

  async resolveApproval(
    organizationId: string,
    approvalId: string,
    membership: MembershipContext,
    decision: Decision,
    comment: string | undefined,
  ) {
    if (decision === 'REJECTED' && !comment?.trim()) {
      // Consistent rule applied to every rejection: a reason is required so
      // the audit trail always explains why a workflow branch was rejected.
      // Approval never requires a comment.
      throw new BadRequestException('REJECTION_COMMENT_REQUIRED');
    }

    const approval = await this.loadOwnedApproval(organizationId, approvalId);

    if (approval.status === 'PENDING' && approval.expiresAt && approval.expiresAt.getTime() < Date.now()) {
      const result = await this.prisma.approvalRequest.updateMany({
        where: { id: approval.id, status: 'PENDING' },
        data: { status: 'EXPIRED', resolvedAt: new Date() },
      });
      if (result.count === 1) {
        this.metrics.approvalsExpiredTotal.inc();
        this.recordResolutionDuration(approval.createdAt);
        await this.notifyApprovalResolution(approval.id, approval.workflowExecutionId, 'EXPIRED', 'APPROVAL_EXPIRED');
      }
      throw new ConflictException('APPROVAL_EXPIRED');
    }
    if (approval.status !== 'PENDING') {
      throw new ConflictException('APPROVAL_ALREADY_RESOLVED');
    }

    this.authorize(approval, membership, decision);

    // Atomic conditional update: only the first of two concurrent
    // approve/reject requests can flip PENDING -> a terminal state. A
    // second racing request sees count 0 and gets a 409, never a silent
    // overwrite of the first decision.
    const result = await this.prisma.approvalRequest.updateMany({
      where: { id: approval.id, status: 'PENDING' },
      data: {
        status: decision,
        resolvedAt: new Date(),
        resolvedByUserId: membership.userId,
        resolutionComment: comment?.trim() || null,
      },
    });
    if (result.count !== 1) {
      throw new ConflictException('APPROVAL_ALREADY_RESOLVED');
    }

    await this.prisma.workflowStepRun.update({
      where: { id: approval.workflowStepRunId },
      data: {
        status: 'COMPLETED',
        finishedAt: new Date(),
        output: { decision, comment: comment?.trim() || null, resolvedByUserId: membership.userId },
      },
    });
    await this.prisma.workflowExecution.update({
      where: { id: approval.workflowExecutionId },
      data: { status: 'RUNNING' },
    });
    await this.prisma.auditLog.create({
      data: {
        organizationId,
        userId: membership.userId,
        action: decision === 'APPROVED' ? 'approval.approved' : 'approval.rejected',
        metadata: { approvalId: approval.id, workflowExecutionId: approval.workflowExecutionId },
      },
    });

    // Resume happens asynchronously on the existing Phase 10 queue — never
    // synchronously inside this HTTP request. The worker re-walks the graph
    // from entry; already-COMPLETED steps (including this one, now) are
    // skipped via the executor's existing per-step idempotency check.
    await this.workflowQueue.enqueueExecution({ executionId: approval.workflowExecutionId, organizationId });

    if (decision === 'APPROVED') {
      this.metrics.approvalsApprovedTotal.inc();
    } else {
      this.metrics.approvalsRejectedTotal.inc();
    }
    this.recordResolutionDuration(approval.createdAt);

    await this.notifyApprovalResolution(
      approval.id,
      approval.workflowExecutionId,
      decision,
      decision === 'APPROVED' ? 'APPROVAL_APPROVED' : 'APPROVAL_REJECTED',
    );

    return this.loadOwnedApproval(organizationId, approvalId);
  }

  /** Cancels every PENDING approval tied to an execution (called when the execution itself is cancelled). No-op if none are pending. */
  async cancelPendingForExecution(organizationId: string, workflowExecutionId: string): Promise<void> {
    const pending = await this.prisma.approvalRequest.findMany({
      where: { organizationId, workflowExecutionId, status: 'PENDING' },
      select: { id: true, createdAt: true },
    });
    if (pending.length === 0) return;

    await this.prisma.approvalRequest.updateMany({
      where: { id: { in: pending.map((p) => p.id) }, status: 'PENDING' },
      data: { status: 'CANCELLED', resolvedAt: new Date() },
    });
    for (const p of pending) {
      this.metrics.approvalsCancelledTotal.inc();
      this.recordResolutionDuration(p.createdAt);
    }
    await this.prisma.auditLog.create({
      data: {
        organizationId,
        action: 'approval.cancelled',
        metadata: { workflowExecutionId, approvalIds: pending.map((p) => p.id) },
      },
    });
    await Promise.all(
      pending.map((p) => this.notifyApprovalResolution(p.id, workflowExecutionId, 'CANCELLED', 'APPROVAL_CANCELLED')),
    );
  }

  private recordResolutionDuration(createdAt: Date | undefined): void {
    if (!createdAt) return;
    this.metrics.approvalResolutionDurationSeconds.observe((Date.now() - createdAt.getTime()) / 1000);
  }

  /** Broadcasts the org-wide approval-status change and notifies the approval's own assignee plus the workflow's triggering user (small ids/status payload only). */
  private async notifyApprovalResolution(
    approvalId: string,
    workflowExecutionId: string,
    status: 'APPROVED' | 'REJECTED' | 'EXPIRED' | 'CANCELLED',
    notificationType: 'APPROVAL_APPROVED' | 'APPROVAL_REJECTED' | 'APPROVAL_EXPIRED' | 'APPROVAL_CANCELLED',
  ): Promise<void> {
    const approval = await this.prisma.approvalRequest.findUnique({
      where: { id: approvalId },
      select: {
        organizationId: true,
        assignedToUserId: true,
        workflowExecution: { select: { triggeredById: true } },
      },
    });
    if (!approval) return;

    await this.realtimePublisher.publish(REALTIME_CHANNELS.approvalEvents, {
      type: 'APPROVAL_UPDATED',
      organizationId: approval.organizationId,
      data: { approvalId, workflowExecutionId, status },
      timestamp: new Date().toISOString(),
    });

    const recipients = new Set<string>([approval.workflowExecution.triggeredById]);
    if (approval.assignedToUserId) recipients.add(approval.assignedToUserId);

    await Promise.all(
      Array.from(recipients).map((userId) =>
        this.notificationsService.create({
          organizationId: approval.organizationId,
          userId,
          type: notificationType,
          title: `Approval ${status.toLowerCase()}`,
          message: `An approval request was ${status.toLowerCase()}.`,
          data: { approvalId, workflowExecutionId },
        }),
      ),
    );
  }

  /** Assigned user OR assigned role must match — holding the approvals.approve/reject permission (already gated by the controller) is necessary but not sufficient, so a permission holder cannot resolve an approval assigned to someone else. */
  private authorize(
    approval: { assignedToUserId: string | null; assignedToRole: string | null },
    membership: MembershipContext,
    decision: Decision,
  ): void {
    const requiredPermission = decision === 'APPROVED' ? PermissionKey.ApprovalApprove : PermissionKey.ApprovalReject;
    if (!membership.permissions.includes(requiredPermission)) {
      throw new ForbiddenException('INSUFFICIENT_PERMISSIONS');
    }
    const matchesUser = approval.assignedToUserId !== null && approval.assignedToUserId === membership.userId;
    const matchesRole = approval.assignedToRole !== null && approval.assignedToRole === membership.role.name;
    if (!matchesUser && !matchesRole) {
      throw new ForbiddenException('NOT_THE_ASSIGNED_APPROVER');
    }
  }

  private async loadOwnedApproval(organizationId: string, approvalId: string) {
    const approval = await this.prisma.approvalRequest.findFirst({
      where: { id: approvalId, organizationId },
      select: { ...APPROVAL_SELECT, workflowExecution: { select: { workflowId: true } } },
    });
    if (!approval) {
      throw new NotFoundException('APPROVAL_NOT_FOUND');
    }
    return approval;
  }
}
