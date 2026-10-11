import 'reflect-metadata';
import type { PrismaService } from '@smartchain/db';
import { CatalogRoutingTargetDirectory } from './routing-target-directory';

describe('CatalogRoutingTargetDirectory', () => {
  const userId = '00000000-0000-4000-8000-000000000001';
  const warehouseId = '00000000-0000-4000-8000-000000000010';
  const serviceId = '00000000-0000-4000-8000-000000000020';
  const tx = {
    warehouse: { findMany: jest.fn() },
    carrierService: { findMany: jest.fn() },
  };
  const db = {
    withOrcaActor: jest.fn(
      (_ctx: unknown, operation: (client: typeof tx) => Promise<boolean>) =>
        operation(tx),
    ),
  };
  let directory: CatalogRoutingTargetDirectory;
  beforeEach(() => {
    jest.clearAllMocks();
    directory = new CatalogRoutingTargetDirectory(
      db as unknown as PrismaService,
    );
    tx.warehouse.findMany.mockResolvedValue([{ id: warehouseId }]);
    tx.carrierService.findMany.mockResolvedValue([{ id: serviceId }]);
  });
  it('lists scoped active warehouse names without credentials or unrelated fields', async () => {
    tx.warehouse.findMany.mockResolvedValue([
      { id: warehouseId, name: 'Test warehouse' },
      { id: serviceId, name: 'Next warehouse' },
    ]);
    expect(
      await directory.list({
        platformUserId: userId,
        kind: 'WAREHOUSE',
        limit: 1,
      }),
    ).toEqual({
      items: [{ id: warehouseId, name: 'Test warehouse' }],
      pagination: { limit: 1, hasNext: true, nextCursor: warehouseId },
    });
    expect(tx.warehouse.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        take: 2,
        where: {
          tenantId: null,
          ownershipScope: 'PLATFORM',
          deletedAt: null,
          status: 'ACTIVE',
        },
        select: { id: true, name: true },
      }),
    );
  });
  it('lists only active carrier services using a bounded cursor and name projection', async () => {
    tx.carrierService.findMany.mockResolvedValue([
      { id: serviceId, name: 'Test service' },
    ]);
    expect(
      await directory.list({
        platformUserId: userId,
        kind: 'CARRIER_SERVICE',
        limit: 20,
        cursor: warehouseId,
      }),
    ).toEqual({
      items: [{ id: serviceId, name: 'Test service' }],
      pagination: { limit: 20, hasNext: false, nextCursor: null },
    });
    expect(tx.carrierService.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        take: 21,
        cursor: { id: warehouseId },
        skip: 1,
        select: { id: true, name: true },
      }),
    );
  });
  it('accepts a generic allocation strategy without requiring a fixed warehouse', async () => {
    expect(
      await directory.verify({
        platformUserId: userId,
        warehouseId: null,
        referencedWarehouseIds: [],
        carrierServiceIds: [],
      }),
    ).toBe(true);
    expect(tx.warehouse.findMany).not.toHaveBeenCalled();
    expect(tx.carrierService.findMany).not.toHaveBeenCalled();
  });
  it('checks platform warehouse scope with live RLS and a minimal ID projection', async () => {
    expect(
      await directory.verify({
        platformUserId: userId,
        warehouseId,
        referencedWarehouseIds: [warehouseId],
        carrierServiceIds: [],
      }),
    ).toBe(true);
    expect(db.withOrcaActor).toHaveBeenCalledWith(
      {
        actorScope: 'PLATFORM',
        platformUserId: userId,
        action: 'warehouse.read',
      },
      expect.any(Function),
    );
    expect(tx.warehouse.findMany).toHaveBeenCalledWith({
      where: {
        id: { in: [warehouseId] },
        tenantId: null,
        ownershipScope: 'PLATFORM',
        deletedAt: null,
        status: 'ACTIVE',
      },
      select: { id: true },
    });
  });
  it('rejects a missing, inactive or unassigned warehouse before checking carrier services', async () => {
    tx.warehouse.findMany.mockResolvedValue([]);
    expect(
      await directory.verify({
        platformUserId: userId,
        warehouseId,
        referencedWarehouseIds: [],
        carrierServiceIds: [serviceId],
      }),
    ).toBe(false);
    expect(tx.carrierService.findMany).not.toHaveBeenCalled();
  });
  it('checks carrier and service activation without exposing credentials', async () => {
    expect(
      await directory.verify({
        platformUserId: userId,
        warehouseId: null,
        referencedWarehouseIds: [],
        carrierServiceIds: [serviceId],
      }),
    ).toBe(true);
    expect(tx.carrierService.findMany).toHaveBeenCalledWith({
      where: {
        id: { in: [serviceId] },
        isActive: true,
        deletedAt: null,
        carrier: { isActive: true, deletedAt: null },
      },
      select: { id: true },
    });
  });
  it('rejects any unknown or inactive carrier service in a fallback chain', async () => {
    tx.carrierService.findMany.mockResolvedValue([]);
    expect(
      await directory.verify({
        platformUserId: userId,
        warehouseId: null,
        referencedWarehouseIds: [],
        carrierServiceIds: [serviceId],
      }),
    ).toBe(false);
  });
});
