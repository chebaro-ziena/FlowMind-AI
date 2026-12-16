import { IsObject, IsOptional, IsString, MinLength } from 'class-validator';

export class CreateWorkflowDto {
  @IsString()
  @MinLength(1)
  name!: string;

  @IsOptional()
  @IsString()
  description?: string;

  /** WorkflowDefinitionGraph shape, validated by WorkflowDefinitionValidator (not trusted as-is). */
  @IsObject()
  definition!: Record<string, unknown>;
}
