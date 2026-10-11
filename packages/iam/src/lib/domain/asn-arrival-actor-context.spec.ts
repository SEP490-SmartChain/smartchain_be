import 'reflect-metadata';
import { decideOrcaDatabaseAction } from './orca-database-access';
import type { AuthzPrincipal } from './authz';

const warehouseId = '00000000-0000-4000-8000-000000000002';
const staff: AuthzPrincipal = {
  actorScope: 'PLATFORM',
  userId: '00000000-0000-4000-8000-000000000001',
  tenantId: null,
  roles: ['WAREHOUSE_STAFF'],
  permissions: [],
  warehouseIds: [warehouseId],
};
describe('UC-37 arrival authorization', () => {
  it('allows assigned Staff without granting seller edit or discrepancy approval', () => {
    expect(
      decideOrcaDatabaseAction(staff, 'asn_arrival.create', { warehouseId })
        .allowed,
    ).toBe(true);
    expect(
      decideOrcaDatabaseAction(staff, 'asn.update', { warehouseId }).allowed,
    ).toBe(false);
    expect(
      decideOrcaDatabaseAction(staff, 'execution.update', { warehouseId })
        .allowed,
    ).toBe(false);
  });
  it.each([
    'ORCA_ADMIN',
    'OPS_DISPATCHER',
    'WAREHOUSE_MANAGER',
    'ORCA_ACCOUNTANT',
    'SELLER_OWNER',
    'SELLER_STAFF',
    'TENANT_ADMIN',
  ] as const)('denies %s without the Staff role', (role) => {
    expect(
      decideOrcaDatabaseAction(
        { ...staff, roles: [role] },
        'asn_arrival.create',
        { warehouseId },
      ).allowed,
    ).toBe(false);
  });
  it('denies missing assignment, missing warehouse and mixed scope', () => {
    expect(
      decideOrcaDatabaseAction(
        { ...staff, warehouseIds: [] },
        'asn_arrival.create',
        { warehouseId },
      ).allowed,
    ).toBe(false);
    expect(decideOrcaDatabaseAction(staff, 'asn_arrival.create').allowed).toBe(
      false,
    );
    expect(
      decideOrcaDatabaseAction(
        { ...staff, roles: ['WAREHOUSE_STAFF', 'SELLER_OWNER'] },
        'asn_arrival.create',
        { warehouseId },
      ).allowed,
    ).toBe(false);
  });
});
