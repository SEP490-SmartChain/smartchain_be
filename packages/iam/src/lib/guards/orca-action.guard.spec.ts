import 'reflect-metadata';
import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { AuthPrincipal } from '../domain/auth.types';
import {
  OrcaActionGuard,
  RequireOrcaAction,
  WarehouseQueryScope,
} from './orca-action.guard';

const warehouseId = '00000000-0000-4000-8000-000000000001';
class ScopedRoutes {
  @WarehouseQueryScope() @RequireOrcaAction('execution.create') create(): void {
    return;
  }
  @WarehouseQueryScope()
  @RequireOrcaAction('inventory.update')
  confirm(): void {
    return;
  }
  @RequireOrcaAction('inventory.update') pathOnly(): void {
    return;
  }
}
describe('OrcaActionGuard explicit warehouse query scope', () => {
  function check(
    method: 'create' | 'confirm' | 'pathOnly',
    role: AuthPrincipal['roles'][number],
    query: unknown = warehouseId,
    assigned = true,
  ): boolean {
    const user: AuthPrincipal = {
      userId: '00000000-0000-4000-8000-000000000002',
      tenantId: role.startsWith('SELLER')
        ? '00000000-0000-4000-8000-000000000003'
        : null,
      actorScope: role.startsWith('SELLER') ? 'TENANT' : 'PLATFORM',
      roles: [role],
      permissions: [],
      warehouseIds: assigned ? [warehouseId] : [],
      email: 'synthetic@example.test',
      fullName: 'Synthetic actor',
      phone: null,
      avatarUrl: null,
      sessionId: 'synthetic',
    };
    const context = {
      getHandler: () => ScopedRoutes.prototype[method],
      getClass: () => ScopedRoutes,
      switchToHttp: () => ({
        getRequest: () => ({ user, params: {}, query: { warehouseId: query } }),
      }),
    } as unknown as ExecutionContext;
    return new OrcaActionGuard(new Reflector()).canActivate(context);
  }
  it.each([
    'ORCA_ADMIN',
    'OPS_DISPATCHER',
    'WAREHOUSE_MANAGER',
    'WAREHOUSE_STAFF',
    'ORCA_ACCOUNTANT',
    'SELLER_OWNER',
    'SELLER_STAFF',
  ] as const)('separates create and confirm for %s', (role) => {
    if (role === 'WAREHOUSE_MANAGER') expect(check('create', role)).toBe(true);
    else expect(() => check('create', role)).toThrow();
    if (role === 'WAREHOUSE_STAFF') expect(check('confirm', role)).toBe(true);
    else expect(() => check('confirm', role)).toThrow();
  });
  it('does not infer query scope for existing path-only endpoints', () =>
    expect(() => check('pathOnly', 'WAREHOUSE_STAFF')).toThrow());
  it('rejects foreign, revoked and repeated query filters', () => {
    expect(() =>
      check(
        'confirm',
        'WAREHOUSE_STAFF',
        '00000000-0000-4000-8000-000000000004',
      ),
    ).toThrow();
    expect(() =>
      check('confirm', 'WAREHOUSE_STAFF', warehouseId, false),
    ).toThrow();
    expect(() =>
      check('confirm', 'WAREHOUSE_STAFF', [warehouseId, warehouseId]),
    ).toThrow();
  });
});
