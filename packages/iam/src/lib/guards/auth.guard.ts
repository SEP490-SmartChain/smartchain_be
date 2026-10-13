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
import {
  decideAnyAction,
  decidePermissions,
  decideRoles,
  type AuthzAction,
  type AuthzPrincipal,
  type AuthzResource,
} from '../domain/authz';
import { IamService } from '../services/iam.service';
import { API_KEY_ROUTE } from './api-key.guard';

const PUBLIC_ROUTE = 'iam.public';
const AUTHENTICATED_ONLY = 'iam.authenticatedOnly';
const REQUIRED_ROLES = 'iam.roles';
const REQUIRED_PERMISSIONS = 'iam.permissions';
const REQUIRED_ACTIONS = 'iam.actions';
export const PublicRoute = () => SetMetadata(PUBLIC_ROUTE, true);
/**
 * Explicit opt-out for routes that only require a valid session (for example
 * `/auth/me`). Without it, a route that declares no role/permission is denied.
 */
export const AuthenticatedOnly = () => SetMetadata(AUTHENTICATED_ONLY, true);
export const RequireRoles = (...roles: AuthRole[]) =>
  SetMetadata(REQUIRED_ROLES, roles);
/**
 * Action gate backed by the central policy catalog (approved §2 matrix). The
 * listed actions are OR-ed: satisfying any one of them grants the route.
 */
export const RequireAction = (...actions: AuthzAction[]) =>
  SetMetadata(REQUIRED_ACTIONS, actions);
export const RequirePermissions = (...permissions: string[]) =>
  SetMetadata(REQUIRED_PERMISSIONS, permissions);
export interface AuthRequest {
  headers: { authorization?: string };
  params?: Record<string, string | undefined>;
  user?: AuthPrincipal;
}
export const CurrentUser = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AuthPrincipal => {
    const user = context.switchToHttp().getRequest<AuthRequest>().user;
    if (!user) throw unauthenticated();
    return user;
  },
);

function toAuthzPrincipal(principal: AuthPrincipal): AuthzPrincipal {
  return {
    userId: principal.userId,
    tenantId: principal.tenantId,
    actorScope: principal.actorScope,
    roles: principal.roles,
    permissions: principal.permissions,
    warehouseIds: principal.warehouseIds,
  };
}
function authzResourceOf(request: AuthRequest): AuthzResource {
  const tenantId = request.params?.['tenantId'];
  const warehouseId = request.params?.['warehouseId'];
  return {
    ...(tenantId === undefined ? {} : { tenantId }),
    ...(warehouseId === undefined ? {} : { warehouseId }),
  };
}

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
    const actions =
      this.reflector.getAllAndOverride<readonly AuthzAction[]>(
        REQUIRED_ACTIONS,
        targets,
      ) ?? [];
    const authenticatedOnly =
      this.reflector.getAllAndOverride<boolean>(AUTHENTICATED_ONLY, targets) ??
      false;
    // Deny-by-default (gap F2): an authenticated principal is not enough unless
    // the route declares a role/permission/action requirement or opts in.
    if (
      roles.length === 0 &&
      permissions.length === 0 &&
      actions.length === 0 &&
      !authenticatedOnly
    )
      throw forbidden();
    // The authority for every gate below is the central policy module; the
    // guard only maps transport metadata onto it.
    const principal = toAuthzPrincipal(user);
    if (roles.length > 0 && !decideRoles(principal, roles).allowed)
      throw forbidden();
    if (
      permissions.length > 0 &&
      !decidePermissions(principal, permissions).allowed
    )
      throw forbidden();
    if (
      actions.length > 0 &&
      !decideAnyAction(principal, actions, authzResourceOf(request)).allowed
    )
      throw forbidden();
    request.user = user;
    return true;
  }
}
