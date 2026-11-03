import 'reflect-metadata';

import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import type { AuthPrincipal, AuthRole } from '../domain/auth.types';
import { IamService } from '../services/iam.service';
import { ApiKeyRoute } from './api-key.guard';
import {
  AuthGuard,
  AuthenticatedOnly,
  PublicRoute,
  RequireAction,
  RequirePermissions,
  RequireRoles,
  type AuthRequest,
} from './auth.guard';

const tenantUser: AuthPrincipal = {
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
const platformUser: AuthPrincipal = {
  userId: 'test-platform-user',
  tenantId: null,
  actorScope: 'PLATFORM',
  email: 'orca@example.test',
  fullName: 'ORCA Admin',
  phone: null,
  avatarUrl: null,
  roles: ['ORCA_ADMIN'],
  permissions: [],
  sessionId: 'platform-session',
};

class TestRoutes {
  @RequireAction('staff.read') warehouseStaff(): void {
    return;
  }
  @PublicRoute() publicRoute(): void {
    return;
  }
  @AuthenticatedOnly() authenticatedOnly(): void {
    return;
  }
  noMetadata(): void {
    return;
  }
  @ApiKeyRoute('catalog:write') apiKeyRoute(): void {
    return;
  }
  @RequireRoles('ORCA_ADMIN') platform(): void {
    return;
  }
  @RequireRoles('TENANT_ADMIN', 'DISPATCHER')
  @RequirePermissions('orders.read')
  orders(): void {
    return;
  }
  @RequireAction('seller.suspend', 'seller.reactivate')
  sellerStatus(): void {
    return;
  }
  @RequireRoles('TENANT_ADMIN', 'ORCA_ADMIN') mixedScope(): void {
    return;
  }
}
function harness(
  method:
    | 'warehouseStaff'
    | 'publicRoute'
    | 'apiKeyRoute'
    | 'authenticatedOnly'
    | 'noMetadata'
    | 'platform'
    | 'orders'
    | 'sellerStatus'
    | 'mixedScope',
  header?: string,
  user: AuthPrincipal = tenantUser,
) {
  const request: AuthRequest = { headers: { authorization: header } };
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
  it('rejects an unassigned warehouse and applies revocation on the next request', async () => {
    const h = harness('warehouseStaff', 'Bearer access-token', {
      ...platformUser,
      roles: ['WAREHOUSE_MANAGER'],
      warehouseIds: ['warehouse-1'],
    });
    h.request.params = { warehouseId: 'warehouse-1' };
    await expect(h.guard.canActivate(h.context)).resolves.toBe(true);
    h.iam.authenticate = jest
      .fn()
      .mockResolvedValue({ ...h.user, warehouseIds: [] });
    await expect(h.guard.canActivate(h.context)).rejects.toMatchObject({
      code: 'AUTH.FORBIDDEN',
    });
    h.request.params = { warehouseId: 'warehouse-2' };
    await expect(h.guard.canActivate(h.context)).rejects.toMatchObject({
      code: 'AUTH.FORBIDDEN',
    });
  });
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
  it('allows the platform role on the platform route', async () => {
    const h = harness('platform', 'Bearer test-token', platformUser);

    await expect(h.guard.canActivate(h.context)).resolves.toBe(true);

    expect(h.request.user).toEqual(platformUser);
  });
  it('rejects with AUTH.FORBIDDEN when a platform user requests a tenant role route', async () => {
    const h = harness('orders', 'Bearer test-token', platformUser);

    await expect(h.guard.canActivate(h.context)).rejects.toMatchObject({
      code: 'AUTH.FORBIDDEN',
    });
  });
  it('rejects with AUTH.FORBIDDEN when the required roles span both actor scopes', async () => {
    const h = harness('mixedScope', 'Bearer test-token', platformUser);

    await expect(h.guard.canActivate(h.context)).rejects.toMatchObject({
      code: 'AUTH.FORBIDDEN',
    });
  });
  it('rejects with AUTH.FORBIDDEN when the freshly-read role code is unknown', async () => {
    const h = harness('orders', 'Bearer test-token', {
      ...tenantUser,
      roles: ['TENANT_ROOT' as AuthRole],
    });

    await expect(h.guard.canActivate(h.context)).rejects.toMatchObject({
      code: 'AUTH.FORBIDDEN',
    });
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
  it('allows an action route only for a role the catalog grants that action', async () => {
    const allowed = harness('sellerStatus', 'Bearer test-token', platformUser);
    const deniedByRole = harness('sellerStatus', 'Bearer test-token', {
      ...platformUser,
      roles: ['ORCA_ACCOUNTANT'],
    });
    const deniedByScope = harness('sellerStatus', 'Bearer test-token', {
      ...tenantUser,
      roles: ['SELLER_OWNER'],
    });

    await expect(allowed.guard.canActivate(allowed.context)).resolves.toBe(
      true,
    );
    await expect(
      deniedByRole.guard.canActivate(deniedByRole.context),
    ).rejects.toMatchObject({ code: 'AUTH.FORBIDDEN' });
    await expect(
      deniedByScope.guard.canActivate(deniedByScope.context),
    ).rejects.toMatchObject({ code: 'AUTH.FORBIDDEN' });
  });
  it('denies the next request when the freshly-read roles no longer satisfy the route', async () => {
    const h = harness('platform', 'Bearer test-token', platformUser);
    jest
      .spyOn(h.iam, 'authenticate')
      .mockResolvedValueOnce(platformUser)
      .mockResolvedValueOnce({ ...platformUser, roles: [] });

    await expect(h.guard.canActivate(h.context)).resolves.toBe(true);
    await expect(h.guard.canActivate(h.context)).rejects.toMatchObject({
      code: 'AUTH.FORBIDDEN',
    });
  });
});
