import 'reflect-metadata';

import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import type { AuthPrincipal } from '../domain/auth.types';
import { IamService } from '../services/iam.service';
import {
  AuthGuard,
  AuthenticatedOnly,
  PublicRoute,
  RequirePermissions,
  RequireRoles,
  type AuthRequest,
} from './auth.guard';

class TestRoutes {
  @PublicRoute() publicRoute(): void {
    return;
  }
  @AuthenticatedOnly() authenticatedOnly(): void {
    return;
  }
  noMetadata(): void {
    return;
  }
  @RequireRoles('SUPER_ADMIN') platform(): void {
    return;
  }
  @RequireRoles('TENANT_ADMIN', 'DISPATCHER')
  @RequirePermissions('orders.read')
  orders(): void {
    return;
  }
}
function harness(
  method:
    | 'publicRoute'
    | 'authenticatedOnly'
    | 'noMetadata'
    | 'platform'
    | 'orders',
  header?: string,
) {
  const request: AuthRequest = { headers: { authorization: header } };
  const user: AuthPrincipal = {
    userId: 'test-user',
    tenantId: 'test-tenant',
    actorScope: 'TENANT',
    email: 'staff@example.test',
    fullName: 'Staff',
    phone: null,
    avatarUrl: null,
    roles: ['DISPATCHER'],
    permissions: ['orders.read'],
    sessionId: 'session',
  };
  const iam = {
    authenticate: jest.fn().mockResolvedValue(user),
  } as unknown as IamService;
  const context = {
    getHandler: () => TestRoutes.prototype[method],
    getClass: () => TestRoutes,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
  return {
    request,
    user,
    iam,
    guard: new AuthGuard(new Reflector(), iam),
    context,
  };
}
describe('AuthGuard', () => {
  it('allows explicitly public routes without looking up a session', async () => {
    const h = harness('publicRoute');

    await expect(h.guard.canActivate(h.context)).resolves.toBe(true);

    expect(h.iam.authenticate).not.toHaveBeenCalled();
  });
  it('rejects with AUTH.UNAUTHENTICATED when a protected route has no Bearer token', async () => {
    const h = harness('orders');

    await expect(h.guard.canActivate(h.context)).rejects.toMatchObject({
      code: 'AUTH.UNAUTHENTICATED',
    });
  });
  it('rejects with AUTH.FORBIDDEN when a workspace user requests a platform route', async () => {
    const h = harness('platform', 'Bearer test-token');

    await expect(h.guard.canActivate(h.context)).rejects.toMatchObject({
      code: 'AUTH.FORBIDDEN',
    });

    expect(h.request.user).toBeUndefined();
  });
  it('attaches only the server-verified identity when role and all grants match', async () => {
    const h = harness('orders', 'Bearer test-token');

    await expect(h.guard.canActivate(h.context)).resolves.toBe(true);

    expect(h.request.user).toEqual(h.user);
  });
  it('rejects with AUTH.FORBIDDEN when a required permission is missing', async () => {
    const h = harness('orders', 'Bearer test-token');
    jest
      .spyOn(h.iam, 'authenticate')
      .mockResolvedValue({ ...h.user, permissions: [] });

    await expect(h.guard.canActivate(h.context)).rejects.toMatchObject({
      code: 'AUTH.FORBIDDEN',
    });
  });
  it('rejects with AUTH.FORBIDDEN when a route declares no role, permission, or opt-in', async () => {
    const h = harness('noMetadata', 'Bearer test-token');

    await expect(h.guard.canActivate(h.context)).rejects.toMatchObject({
      code: 'AUTH.FORBIDDEN',
    });

    expect(h.request.user).toBeUndefined();
  });
  it('allows an explicitly authenticated-only route for any verified principal', async () => {
    const h = harness('authenticatedOnly', 'Bearer test-token');

    await expect(h.guard.canActivate(h.context)).resolves.toBe(true);

    expect(h.request.user).toEqual(h.user);
  });
  it('still rejects an authenticated-only route without a Bearer token', async () => {
    const h = harness('authenticatedOnly');

    await expect(h.guard.canActivate(h.context)).rejects.toMatchObject({
      code: 'AUTH.UNAUTHENTICATED',
    });

    expect(h.iam.authenticate).not.toHaveBeenCalled();
  });
  it('denies the next request when the freshly-read roles no longer satisfy the route', async () => {
    const h = harness('platform', 'Bearer test-token');
    jest
      .spyOn(h.iam, 'authenticate')
      .mockResolvedValueOnce({ ...h.user, roles: ['SUPER_ADMIN'] })
      .mockResolvedValueOnce({ ...h.user, roles: [] });

    await expect(h.guard.canActivate(h.context)).resolves.toBe(true);
    await expect(h.guard.canActivate(h.context)).rejects.toMatchObject({
      code: 'AUTH.FORBIDDEN',
    });
  });
});
