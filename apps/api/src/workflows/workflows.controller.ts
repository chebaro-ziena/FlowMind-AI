import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Delete, HttpCode, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { SafeUser } from '../auth/auth.types';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RequirePermissions } from '../common/decorators/require-permissions.decorator';
import { OrganizationMembershipGuard } from '../common/guards/organization-membership.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { PermissionKey } from '../common/permissions';
import { CreateWorkflowDto } from './dto/create-workflow.dto';
import { UpdateWorkflowDto } from './dto/update-workflow.dto';
import { WorkflowsService } from './workflows.service';

@Controller('organizations/:organizationId/workflows')
@UseGuards(JwtAuthGuard, OrganizationMembershipGuard, PermissionsGuard)
export class WorkflowsController {
  constructor(private readonly workflowsService: WorkflowsService) {}

  @Post()
  @RequirePermissions(PermissionKey.WorkflowCreate)
  create(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @CurrentUser() user: SafeUser,
    @Body() dto: CreateWorkflowDto,
  ) {
    return this.workflowsService.createWorkflow(organizationId, user.id, dto);
  }

  @Get()
  @RequirePermissions(PermissionKey.WorkflowRead)
  list(@Param('organizationId', ParseUUIDPipe) organizationId: string) {
    return this.workflowsService.listWorkflows(organizationId);
  }

  @Get(':workflowId')
  @RequirePermissions(PermissionKey.WorkflowRead)
  getOne(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('workflowId', ParseUUIDPipe) workflowId: string,
  ) {
    return this.workflowsService.getWorkflow(organizationId, workflowId);
  }

  @Patch(':workflowId')
  @RequirePermissions(PermissionKey.WorkflowUpdate)
  update(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('workflowId', ParseUUIDPipe) workflowId: string,
    @Body() dto: UpdateWorkflowDto,
  ) {
    return this.workflowsService.updateWorkflow(organizationId, workflowId, dto);
  }

  @Delete(':workflowId')
  @HttpCode(204)
  @RequirePermissions(PermissionKey.WorkflowDelete)
  async remove(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('workflowId', ParseUUIDPipe) workflowId: string,
  ) {
    await this.workflowsService.deleteWorkflow(organizationId, workflowId);
  }

  @Post(':workflowId/activate')
  @RequirePermissions(PermissionKey.WorkflowActivate)
  activate(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('workflowId', ParseUUIDPipe) workflowId: string,
  ) {
    return this.workflowsService.setActive(organizationId, workflowId, true);
  }

  @Post(':workflowId/pause')
  @RequirePermissions(PermissionKey.WorkflowActivate)
  pause(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('workflowId', ParseUUIDPipe) workflowId: string,
  ) {
    return this.workflowsService.setActive(organizationId, workflowId, false);
  }

  @Post(':workflowId/execute')
  @RequirePermissions(PermissionKey.WorkflowExecute)
  execute(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('workflowId', ParseUUIDPipe) workflowId: string,
    @CurrentUser() user: SafeUser,
  ) {
    return this.workflowsService.triggerExecution(organizationId, workflowId, user.id);
  }

  @Get(':workflowId/executions')
  @RequirePermissions(PermissionKey.WorkflowRead)
  listExecutions(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('workflowId', ParseUUIDPipe) workflowId: string,
  ) {
    return this.workflowsService.listExecutions(organizationId, workflowId);
  }

  @Get('executions/:executionId')
  @RequirePermissions(PermissionKey.WorkflowRead)
  getExecution(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('executionId', ParseUUIDPipe) executionId: string,
  ) {
    return this.workflowsService.getExecution(organizationId, executionId);
  }
}
