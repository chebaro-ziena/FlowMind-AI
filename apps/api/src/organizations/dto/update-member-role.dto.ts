import { IsIn } from 'class-validator';
import { ROLE_NAMES, RoleName } from '../../common/permissions';

export class UpdateMemberRoleDto {
  @IsIn(ROLE_NAMES)
  role!: RoleName;
}
