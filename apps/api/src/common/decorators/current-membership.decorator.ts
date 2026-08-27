import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import { MembershipContext } from '../membership-context';

export const CurrentMembership = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): MembershipContext => {
    const request = ctx.switchToHttp().getRequest();
    return request.membership;
  },
);
