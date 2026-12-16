import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CreateWorkflowDto } from './dto/create-workflow.dto';
import { UpdateWorkflowDto } from './dto/update-workflow.dto';
import { WorkflowDefinitionError, WorkflowDefinitionValidator } from './workflow-definition-validator';
import { WorkflowQueueService } from './workflow-queue.service';

const WORKFLOW_SELECT = {
  id: true,
  organizationId: true,
  createdById: true,
  name: true,
  description: true,
  status: true,
  createdAt: true,
  updatedAt: true,
} as const;

const EXECUTION_SELECT = {
  id: true,
  organizationId: true,
  workflowId: true,
  workflowDefinitionId: true,
  status: true,
  triggeredById: true,
  error: true,
  startedAt: true,
  finishedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

/**
 * Tenant-scoped CRUD + activation + manual execution triggering for
 * workflows. Every query filters by (id + organizationId) together;
 * ownership failures are 404s, mirroring ChatService/DocumentsService.
 * Definition validation (shape/reference/cycle) always runs here before a
 * definition is ever persisted — invalid graphs never reach the database.
 */
@Injectable()
export class WorkflowsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly definitionValidator: WorkflowDefinitionValidator,
    private readonly workflowQueue: WorkflowQueueService,
  ) {}

  async createWorkflow(organizationId: string, userId: string, dto: CreateWorkflowDto) {
    const graph = this.validateDefinition(dto.definition);

    return this.prisma.$transaction(async (tx) => {
      const workflow = await tx.workflow.create({
        data: {
          organizationId,
          createdById: userId,
          name: dto.name,
          description: dto.description ?? null,
        },
        select: WORKFLOW_SELECT,
      });
      const definition = await tx.workflowDefinition.create({
        data: { workflowId: workflow.id, version: 1, steps: graph as unknown as object },
      });
      return { ...workflow, currentVersion: definition.version };
    });
  }

  async listWorkflows(organizationId: string) {
    const workflows = await this.prisma.workflow.findMany({
      where: { organizationId },
      orderBy: { createdAt: 'desc' },
      select: WORKFLOW_SELECT,
    });
    return workflows;
  }

  async getWorkflow(organizationId: string, workflowId: string) {
    const workflow = await this.loadOwnedWorkflow(organizationId, workflowId);
    const latestDefinition = await this.latestDefinition(workflowId);
    return { ...workflow, currentVersion: latestDefinition.version, definition: latestDefinition.steps };
  }

  async updateWorkflow(organizationId: string, workflowId: string, dto: UpdateWorkflowDto) {
    const workflow = await this.loadOwnedWorkflow(organizationId, workflowId);

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.workflow.update({
        where: { id: workflow.id },
        data: {
          name: dto.name ?? undefined,
          description: dto.description ?? undefined,
        },
        select: WORKFLOW_SELECT,
      });

      let version = (await this.latestDefinition(workflowId, tx)).version;
      if (dto.definition !== undefined) {
        const graph = this.validateDefinition(dto.definition);
        version += 1;
        await tx.workflowDefinition.create({
          data: { workflowId: workflow.id, version, steps: graph as unknown as object },
        });
      }

      return { ...updated, currentVersion: version };
    });
  }

  async deleteWorkflow(organizationId: string, workflowId: string): Promise<void> {
    const workflow = await this.loadOwnedWorkflow(organizationId, workflowId);
    await this.prisma.workflow.delete({ where: { id: workflow.id } });
  }

  async setActive(organizationId: string, workflowId: string, active: boolean) {
    const workflow = await this.loadOwnedWorkflow(organizationId, workflowId);
    return this.prisma.workflow.update({
      where: { id: workflow.id },
      data: { status: active ? 'ACTIVE' : 'PAUSED' },
      select: WORKFLOW_SELECT,
    });
  }

  async triggerExecution(organizationId: string, workflowId: string, userId: string) {
    const workflow = await this.loadOwnedWorkflow(organizationId, workflowId);
    if (workflow.status !== 'ACTIVE') {
      throw new BadRequestException('WORKFLOW_NOT_ACTIVE');
    }
    const definition = await this.latestDefinition(workflowId);

    const execution = await this.prisma.workflowExecution.create({
      data: {
        organizationId,
        workflowId: workflow.id,
        workflowDefinitionId: definition.id,
        triggeredById: userId,
        status: 'PENDING',
      },
      select: EXECUTION_SELECT,
    });

    await this.workflowQueue.enqueueExecution({ executionId: execution.id, organizationId });
    return execution;
  }

  async listExecutions(organizationId: string, workflowId: string) {
    await this.loadOwnedWorkflow(organizationId, workflowId);
    return this.prisma.workflowExecution.findMany({
      where: { organizationId, workflowId },
      orderBy: { createdAt: 'desc' },
      select: EXECUTION_SELECT,
    });
  }

  async getExecution(organizationId: string, executionId: string) {
    const execution = await this.prisma.workflowExecution.findFirst({
      where: { id: executionId, organizationId },
      select: {
        ...EXECUTION_SELECT,
        stepRuns: {
          orderBy: { createdAt: 'asc' },
          select: {
            id: true,
            stepId: true,
            status: true,
            attempt: true,
            input: true,
            output: true,
            error: true,
            startedAt: true,
            finishedAt: true,
          },
        },
      },
    });
    if (!execution) {
      throw new NotFoundException('WORKFLOW_EXECUTION_NOT_FOUND');
    }
    return execution;
  }

  private validateDefinition(definition: Record<string, unknown>) {
    try {
      return this.definitionValidator.validate(definition);
    } catch (error) {
      if (error instanceof WorkflowDefinitionError) {
        throw new BadRequestException(error.message);
      }
      throw error;
    }
  }

  private async loadOwnedWorkflow(organizationId: string, workflowId: string) {
    const workflow = await this.prisma.workflow.findFirst({
      where: { id: workflowId, organizationId },
      select: WORKFLOW_SELECT,
    });
    if (!workflow) {
      throw new NotFoundException('WORKFLOW_NOT_FOUND');
    }
    return workflow;
  }

  private async latestDefinition(
    workflowId: string,
    tx: Prisma.TransactionClient | PrismaService = this.prisma,
  ) {
    const definition = await tx.workflowDefinition.findFirst({
      where: { workflowId },
      orderBy: { version: 'desc' },
    });
    if (!definition) {
      throw new NotFoundException('WORKFLOW_DEFINITION_NOT_FOUND');
    }
    return definition;
  }
}
