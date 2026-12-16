import { IsOptional, IsString, MaxLength } from 'class-validator';

export class ResolveApprovalDto {
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  comment?: string;
}
