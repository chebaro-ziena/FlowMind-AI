import { IsObject, IsOptional, IsString, MinLength } from 'class-validator';

export class UpdateWorkflowDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  name?: string;

  @IsOptional()
  @IsString()
  description?: string;

  /** When present, creates a new WorkflowDefinition version pinned to future executions. */
  @IsOptional()
  @IsObject()
  definition?: Record<string, unknown>;
}
