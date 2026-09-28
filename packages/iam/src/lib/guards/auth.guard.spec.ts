import 'reflect-metadata';

import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import type { AuthPrincipal } from '../domain/auth.types';
import { IamService } from '../services/iam.service';
import { ApiKeyRoute } from './api-key.guard';
import {
  AuthGuard,
  PublicRoute,
  RequirePermissions,
  RequireRoles,
  type AuthRequest,
} from './auth.guard';

class TestRoutes {
  @PublicRoute() publicRoute(): void {
    return;
  }
  @ApiKeyRoute('catalog:write') apiKeyRoute(): void {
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
  method: 'publicRoute' | 'apiKeyRoute' | 'platform' | 'orders',
  header?: string,
) {
  const request: AuthRequest = { headers: { authorization: header } };
  const user: AuthPrincipal = {
    userId: 'test-user',
    tenantId: 'test-tenant',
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
  it('leaves API-key routes to ApiKeyGuard instead of demanding a Bearer token', async () => {
    const h = harness('apiKeyRoute');

    await expect(h.guard.canActivate(h.context)).resolves.toBe(true);

    expect(h.iam.authenticate).not.toHaveBeenCalled();
    expect(h.request.user).toBeUndefined();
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
});
