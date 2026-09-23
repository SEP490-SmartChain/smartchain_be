import {
  createParamDecorator,
  Injectable,
  SetMetadata,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { forbidden, unauthenticated } from '../domain/auth.errors';
import type { AuthPrincipal, AuthRole } from '../domain/auth.types';
import { IamService } from '../services/iam.service';
import { API_KEY_ROUTE } from './api-key.guard';

const PUBLIC_ROUTE = 'iam.public';
const REQUIRED_ROLES = 'iam.roles';
const REQUIRED_PERMISSIONS = 'iam.permissions';
export const PublicRoute = () => SetMetadata(PUBLIC_ROUTE, true);
export const RequireRoles = (...roles: AuthRole[]) =>
  SetMetadata(REQUIRED_ROLES, roles);
export const RequirePermissions = (...permissions: string[]) =>
  SetMetadata(REQUIRED_PERMISSIONS, permissions);
export interface AuthRequest {
  headers: { authorization?: string };
  user?: AuthPrincipal;
}
export const CurrentUser = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AuthPrincipal => {
    const user = context.switchToHttp().getRequest<AuthRequest>().user;
    if (!user) throw unauthenticated();
    return user;
  },
);

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly iam: IamService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_ROUTE, targets))
      return true;
    // `ApiKeyRoute` luôn gắn kèm `ApiKeyGuard`, guard đó xác thực thay cho JWT.
    if (this.reflector.getAllAndOverride<unknown>(API_KEY_ROUTE, targets))
      return true;
    const request = context.switchToHttp().getRequest<AuthRequest>();
    const header = request.headers.authorization;
    const match =
      typeof header === 'string' ? /^Bearer ([^\s]+)$/i.exec(header) : null;
    const token = match?.[1];
    if (!token) throw unauthenticated();
    const user = await this.iam.authenticate(token);
    const roles =
      this.reflector.getAllAndOverride<readonly AuthRole[]>(
        REQUIRED_ROLES,
        targets,
      ) ?? [];
    const permissions =
      this.reflector.getAllAndOverride<readonly string[]>(
        REQUIRED_PERMISSIONS,
        targets,
      ) ?? [];
    if (roles.length > 0 && !roles.some((role) => user.roles.includes(role)))
      throw forbidden();
    if (
      !permissions.every((permission) => user.permissions.includes(permission))
    )
      throw forbidden();
    request.user = user;
    return true;
  }
}
