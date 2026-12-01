import 'reflect-metadata';
import {
  SHIPMENT_AMOUNT_ROLES,
  canReadShipmentAmounts,
  decideOrcaDatabaseAction,
} from './orca-database-access';
import type { AuthzPrincipal } from './authz';

const warehouseId = '00000000-0000-4000-8000-000000000003';
const platform = (
  role: AuthzPrincipal['roles'][number],
  warehouseIds: string[] = [],
): AuthzPrincipal => ({
  userId: '00000000-0000-4000-8000-000000000001',
  tenantId: null,
  actorScope: 'PLATFORM',
  permissions: [],
  roles: [role],
  warehouseIds,
});
const seller = (role: 'SELLER_OWNER' | 'SELLER_STAFF'): AuthzPrincipal => ({
  userId: '00000000-0000-4000-8000-000000000002',
  tenantId: '00000000-0000-4000-8000-000000000010',
  actorScope: 'TENANT',
  permissions: [],
  roles: [role],
});

describe('Sprint 5 shipment and integration-health grants', () => {
  it('lets sellers and ORCA shipment roles read shipments', () => {
    for (const actor of [
      seller('SELLER_OWNER'),
      seller('SELLER_STAFF'),
      platform('ORCA_ADMIN'),
      platform('OPS_DISPATCHER', [warehouseId]),
      platform('WAREHOUSE_MANAGER', [warehouseId]),
    ])
      expect(decideOrcaDatabaseAction(actor, 'shipment.read').allowed).toBe(
        true,
      );
  });
  it('denies shipment reads to unassigned managers and other roles', () => {
    expect(
      decideOrcaDatabaseAction(platform('OPS_DISPATCHER'), 'shipment.read')
        .allowed,
    ).toBe(false);
    expect(
      decideOrcaDatabaseAction(platform('WAREHOUSE_MANAGER'), 'shipment.read')
        .allowed,
    ).toBe(false);
    for (const role of ['WAREHOUSE_STAFF', 'ORCA_ACCOUNTANT'] as const)
      expect(
        decideOrcaDatabaseAction(platform(role, [warehouseId]), 'shipment.read')
          .allowed,
      ).toBe(false);
  });
  it('projects shipment COD and freight only to Admin, Ops Dispatcher and Seller Owner', () => {
    expect([...SHIPMENT_AMOUNT_ROLES].sort()).toEqual(
      ['OPS_DISPATCHER', 'ORCA_ADMIN', 'SELLER_OWNER'].sort(),
    );
    for (const actor of [
      seller('SELLER_OWNER'),
      platform('ORCA_ADMIN'),
      platform('OPS_DISPATCHER', [warehouseId]),
    ]) {
      expect(canReadShipmentAmounts(actor)).toBe(true);
      // Every amount role must already be able to read shipments at all.
      expect(decideOrcaDatabaseAction(actor, 'shipment.read').allowed).toBe(
        true,
      );
    }
    for (const actor of [
      seller('SELLER_STAFF'),
      platform('WAREHOUSE_MANAGER', [warehouseId]),
      platform('WAREHOUSE_STAFF', [warehouseId]),
      platform('ORCA_ACCOUNTANT'),
    ])
      expect(canReadShipmentAmounts(actor)).toBe(false);
  });
  it('keeps carrier breaker health to platform operators', () => {
    expect(
      decideOrcaDatabaseAction(
        platform('ORCA_ADMIN'),
        'integration_health.read',
      ).allowed,
    ).toBe(true);
    expect(
      decideOrcaDatabaseAction(
        platform('OPS_DISPATCHER', [warehouseId]),
        'integration_health.read',
      ).allowed,
    ).toBe(true);
    expect(
      decideOrcaDatabaseAction(
        seller('SELLER_OWNER'),
        'integration_health.read',
      ).allowed,
    ).toBe(false);
  });
  it('grants no shipment creation to HTTP callers', () => {
    expect(
      decideOrcaDatabaseAction(platform('ORCA_ADMIN'), 'shipment.create')
        .allowed,
    ).toBe(false);
  });
  it('lets only Ops Dispatcher and Admin request waybill cancellation (shipment.update)', () => {
    for (const actor of [
      platform('ORCA_ADMIN'),
      platform('OPS_DISPATCHER', [warehouseId]),
    ])
      expect(decideOrcaDatabaseAction(actor, 'shipment.update').allowed).toBe(
        true,
      );
    for (const actor of [
      platform('WAREHOUSE_MANAGER', [warehouseId]),
      platform('WAREHOUSE_STAFF', [warehouseId]),
      platform('ORCA_ACCOUNTANT'),
      seller('SELLER_OWNER'),
      seller('SELLER_STAFF'),
    ])
      expect(decideOrcaDatabaseAction(actor, 'shipment.update').allowed).toBe(
        false,
      );
  });
});
