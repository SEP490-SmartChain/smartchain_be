import 'reflect-metadata';
import { decideOrcaDatabaseAction } from './orca-database-access';
import type { AuthzPrincipal } from './authz';
const warehouseId = '00000000-0000-4000-8000-000000000003';
const actor: AuthzPrincipal = {
  userId: '00000000-0000-4000-8000-000000000001',
  tenantId: null,
  actorScope: 'PLATFORM',
  permissions: [],
  roles: ['WAREHOUSE_MANAGER'],
  warehouseIds: [warehouseId],
};
describe('RP3 warehouse actions', () => {
  it('grants Manager metadata, layout and downtime only in assigned warehouses', () => {
    for (const action of [
      'warehouse.update',
      'warehouse_layout.create',
      'warehouse_layout.update',
      'warehouse_downtime.create',
    ] as const) {
      expect(
        decideOrcaDatabaseAction(actor, action, { warehouseId }).allowed,
      ).toBe(true);
      expect(
        decideOrcaDatabaseAction({ ...actor, warehouseIds: [] }, action, {
          warehouseId,
        }).allowed,
      ).toBe(false);
      expect(
        decideOrcaDatabaseAction(actor, action, {
          warehouseId: '00000000-0000-4000-8000-000000000004',
        }).allowed,
      ).toBe(false);
      expect(
        decideOrcaDatabaseAction({ ...actor, roles: ['ORCA_ADMIN'] }, action, {
          warehouseId,
        }).allowed,
      ).toBe(false);
    }
    expect(
      decideOrcaDatabaseAction(actor, 'warehouse_status.update', {
        warehouseId,
      }).allowed,
    ).toBe(false);
  });
  it('grants Admin creation/status and layout read; denies mixed or legacy roles', () => {
    const admin = {
      ...actor,
      roles: ['ORCA_ADMIN'] as const,
      warehouseIds: [],
    };
    expect(decideOrcaDatabaseAction(admin, 'warehouse.create').allowed).toBe(
      true,
    );
    expect(
      decideOrcaDatabaseAction(admin, 'warehouse_status.update', {
        warehouseId,
      }).allowed,
    ).toBe(true);
    expect(
      decideOrcaDatabaseAction(admin, 'warehouse_layout.read', { warehouseId })
        .allowed,
    ).toBe(true);
    for (const roles of [
      ['WAREHOUSE_MANAGER', 'SELLER_OWNER'],
      ['WAREHOUSE_MANAGER', 'TENANT_ADMIN'],
    ] as const)
      expect(
        decideOrcaDatabaseAction(
          { ...actor, roles },
          'warehouse_layout.update',
          { warehouseId },
        ).allowed,
      ).toBe(false);
  });
});
