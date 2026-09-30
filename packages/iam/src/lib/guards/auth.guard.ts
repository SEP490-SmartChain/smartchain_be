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

const PUBLIC_ROUTE = 'iam.public';
const AUTHENTICATED_ONLY = 'iam.authenticatedOnly';
const REQUIRED_ROLES = 'iam.roles';
const REQUIRED_PERMISSIONS = 'iam.permissions';
export const PublicRoute = () => SetMetadata(PUBLIC_ROUTE, true);
/**
 * Explicit opt-out for routes that only require a valid session (for example
 * `/auth/me`). Without it, a route that declares no role/permission is denied.
 */
export const AuthenticatedOnly = () => SetMetadata(AUTHENTICATED_ONLY, true);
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
    const authenticatedOnly =
      this.reflector.getAllAndOverride<boolean>(AUTHENTICATED_ONLY, targets) ??
      false;
    // Deny-by-default (gap F2): an authenticated principal is not enough unless
    // the route declares a role/permission requirement or opts in explicitly.
    if (roles.length === 0 && permissions.length === 0 && !authenticatedOnly)
      throw forbidden();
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
