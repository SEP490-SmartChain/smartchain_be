import 'reflect-metadata';
import { randomUUID } from 'node:crypto';

import { PrismaService, type OrcaDatabaseContext } from '@smartchain/db';

import type { CreateProductInput } from '../domain/product.types';
import { PrismaProductRepository } from './prisma-product.repository';
import { PrismaWarehouseRepository } from './prisma-warehouse.repository';
import { PrismaWarehouseLayoutRepository } from './prisma-warehouse-layout.repository';

const runPostgres = process.env['ORCA_DB_TEST_APP_URL']
  ? describe
  : describe.skip;
const admin: OrcaDatabaseContext = {
  actorScope: 'PLATFORM',
  platformUserId: '00000300-0000-0000-0000-000000000001',
  action: 'warehouse.read',
};
const manager: OrcaDatabaseContext = {
  ...admin,
  platformUserId: '00000300-0000-4000-8000-000000000099',
  action: 'warehouse_layout.read',
};
const seller: OrcaDatabaseContext = {
  actorScope: 'TENANT',
  sellerUserId: '00000200-0000-0000-0000-000000000001',
  tenantId: '00000100-0000-0000-0000-000000000001',
  action: 'warehouse.read',
};
const staff: OrcaDatabaseContext = {
  actorScope: 'PLATFORM',
  platformUserId: '00000300-0000-0000-0000-000000000004',
  action: 'warehouse.read',
};
const tenantId = '00000100-0000-0000-0000-000000000001';
const otherTenantId = '00000100-0000-0000-0000-000000000002';
const occupiedWarehouseId = '00000400-0000-0000-0000-000000000001';
const occupiedBinId = '00000420-0000-0000-0000-000000000001';
const range = {
  aisleStart: 3,
  aisleCount: 1,
  rackStart: 2,
  rackCount: 1,
  levelStart: 1,
  levelCount: 2,
};
const capacity = { maxWeightG: '100000', maxVolumeM3: '1.5' };

runPostgres(
  'Sprint 3 SKU and layout persistence with real PostgreSQL RLS',
  () => {
    let db: PrismaService;
    let owner: PrismaService;
    let products: PrismaProductRepository;
    let warehouses: PrismaWarehouseRepository;
    let layout: PrismaWarehouseLayoutRepository;
    beforeAll(() => {
      const url = new URL(process.env['ORCA_DB_TEST_APP_URL'] ?? '');
      if (
        !url.pathname.endsWith('_test') ||
        !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
      )
        throw new Error('Only loopback disposable *_test DB is allowed');
      db = new PrismaService({ datasources: { db: { url: url.toString() } } });
      const ownerUrl = new URL(process.env['ORCA_DB_TEST_OWNER_URL'] ?? '');
      if (
        ownerUrl.host !== url.host ||
        ownerUrl.pathname !== url.pathname ||
        ownerUrl.username !== 'postgres'
      )
        throw new Error('Disposable test owner must match test database');
      owner = new PrismaService({
        datasources: { db: { url: ownerUrl.toString() } },
      });
      products = new PrismaProductRepository(db);
      warehouses = new PrismaWarehouseRepository(db);
      layout = new PrismaWarehouseLayoutRepository(db);
    });
    afterAll(async () => {
      if (db) {
        // Keep stock-summary fixtures unchanged for the following Nx projects.
        for (const sellerId of [tenantId, otherTenantId])
          await db.withTenant(sellerId, (tx) =>
            tx.product.deleteMany({ where: { sku: { startsWith: 'S3-' } } }),
          );
        await db.$disconnect();
        await owner.$disconnect();
      }
    });
    const input = (): CreateProductInput => ({
      sku: `S3-${randomUUID()}`,
      name: 'Synthetic SKU',
      weightG: 500,
      lengthCm: 10,
      widthCm: 5,
      heightCm: 2,
      declaredValue: 1000,
      trackLot: true,
      trackExpiry: true,
      shelfLifeDays: 90,
      minInboundShelfLifePct: 50,
      minOutboundDays: 7,
      nearExpiryDays: 30,
    });
    const newWarehouse = async () => {
      const created = await warehouses.create(
        { ...admin, action: 'warehouse.create' },
        {
          code: `S3-${randomUUID().slice(0, 8)}`,
          name: 'Synthetic warehouse',
          address: 'Test',
          provinceCode: 'TEST',
          districtCode: 'TEST',
          wardCode: 'TEST',
          latitude: 0,
          longitude: 0,
          dailyCapacity: 10,
        },
      );
      await owner.platformUserWarehouse.create({
        data: {
          platformUserId: manager.platformUserId as string,
          warehouseId: created.id,
        },
      });
      return created;
    };
    const newZone = (id: string, code = 'A') =>
      layout.createZone({ ...manager, action: 'warehouse_layout.create' }, id, {
        code,
        zoneType: 'STORAGE',
        isActive: true,
      });
    it('exposes three distinct regional demonstration warehouses', async () => {
      const rows = (
        await warehouses.list(admin, { limit: 100, search: 'DEMO-' })
      ).items;
      expect(rows.map((row) => row.region).sort()).toEqual([
        'CENTRAL',
        'NORTH',
        'SOUTH',
      ]);
      expect(rows.every((row) => row.tenantId === null)).toBe(true);
    });
    it('isolates seller SKUs, handles concurrent duplicate import retries, and preserves existing values', async () => {
      const data = input();
      const results = await Promise.all([
        products.create(tenantId, data),
        products.create(tenantId, data),
      ]);
      expect(results.map((result) => result.status).sort()).toEqual([
        'CREATED',
        'UNCHANGED',
      ]);
      expect(new Set(results.map((result) => result.product.id)).size).toBe(1);
      expect(
        (await products.create(tenantId, { ...data, isFragile: true })).status,
      ).toBe('DUPLICATE');
      expect((await products.create(otherTenantId, data)).status).toBe(
        'CREATED',
      );
      expect(
        (await products.list(tenantId, { limit: 100, search: data.sku })).items,
      ).toHaveLength(1);
      const firstResult = results[0];
      if (!firstResult) throw new Error('Missing create result');
      const created = firstResult.product;
      expect(
        (
          await products.configure(
            otherTenantId,
            created.id,
            created.updatedAt,
            data,
          )
        ).status,
      ).toBe('NOT_FOUND');
      const configuration = {
        trackLot: data.trackLot,
        trackExpiry: data.trackExpiry,
        shelfLifeDays: data.shelfLifeDays,
        minInboundShelfLifePct: data.minInboundShelfLifePct,
        minOutboundDays: data.minOutboundDays,
        nearExpiryDays: data.nearExpiryDays,
      };
      expect(
        (
          await products.configure(tenantId, created.id, created.updatedAt, {
            ...configuration,
            nearExpiryDays: 14,
          })
        ).status,
      ).toBe('UPDATED');
      expect(
        (
          await products.configure(
            tenantId,
            created.id,
            created.updatedAt,
            configuration,
          )
        ).status,
      ).toBe('STALE');
    });
    it('paginates, creates exact codes and barcode values, and makes identical bulk retries safe', async () => {
      const warehouse = await newWarehouse();
      const zone = await newZone(warehouse.id);
      const command = { zoneId: zone.id, ...capacity, ...range };
      const bins = await layout.bulkBins(
        { ...manager, action: 'warehouse_layout.create' },
        warehouse.id,
        command,
      );
      expect(bins.map((bin) => bin.code)).toEqual([
        `${warehouse.code}-A-03-02-01`,
        `${warehouse.code}-A-03-02-02`,
      ]);
      expect(bins.every((bin) => bin.code === bin.barcode)).toBe(true);
      expect(
        (
          await layout.bulkBins(
            { ...manager, action: 'warehouse_layout.create' },
            warehouse.id,
            command,
          )
        ).map((bin) => bin.id),
      ).toEqual(bins.map((bin) => bin.id));
      const first = await layout.listBins(manager, warehouse.id, {
        limit: 1,
        zoneId: zone.id,
      });
      const second = await layout.listBins(manager, warehouse.id, {
        limit: 1,
        zoneId: zone.id,
        cursor: first.pagination.nextCursor ?? undefined,
      });
      const filtered = await layout.listBins(manager, warehouse.id, {
        limit: 100,
        search: '03-02-02',
      });
      expect(filtered.items.map((row) => row.id)).toEqual([bins[1]?.id]);
      expect(first.pagination.hasNext).toBe(true);
      expect(second.items[0]?.id).not.toBe(first.items[0]?.id);
    });
    it('rolls back the entire bulk request when one existing code conflicts', async () => {
      const warehouse = await newWarehouse();
      const zone = await newZone(warehouse.id);
      await layout.createBin(
        { ...manager, action: 'warehouse_layout.create' },
        warehouse.id,
        { zoneId: zone.id, ...capacity, code: `${warehouse.code}-A-03-02-01` },
      );
      await expect(
        layout.bulkBins(
          { ...manager, action: 'warehouse_layout.create' },
          warehouse.id,
          { zoneId: zone.id, ...capacity, maxWeightG: '200000', ...range },
        ),
      ).rejects.toMatchObject({ code: 'WAREHOUSE.LAYOUT_DUPLICATE' });
      expect(
        (
          await layout.listBins(
            { ...admin, action: 'warehouse_layout.read' },
            warehouse.id,
            { limit: 100 },
          )
        ).items,
      ).toHaveLength(1);
    });
    it('denies seller writes and warehouse staff access to unassigned warehouses', async () => {
      const warehouse = await newWarehouse();
      await expect(
        layout.createZone(
          { ...seller, action: 'warehouse.create' },
          warehouse.id,
          { code: 'X', zoneType: 'STORAGE', isActive: true },
        ),
      ).rejects.toBeDefined();
      await expect(
        layout.listZones(staff, warehouse.id, { limit: 100 }),
      ).rejects.toMatchObject({ code: 'WAREHOUSE.LAYOUT_NOT_FOUND' });
      expect(
        (
          await layout.listZones(
            { ...admin, action: 'warehouse_layout.read' },
            warehouse.id,
            { limit: 100 },
          )
        ).items,
      ).toEqual([]);
    });
    it('requires the zone to belong to the requested warehouse and rejects stale edits', async () => {
      const warehouse = await newWarehouse();
      const other = await newWarehouse();
      const zone = await newZone(warehouse.id);
      await expect(
        layout.createBin(
          { ...manager, action: 'warehouse_layout.create' },
          other.id,
          {
            zoneId: zone.id,
            code: 'FOREIGN',
            ...capacity,
          },
        ),
      ).rejects.toMatchObject({ code: 'WAREHOUSE.LAYOUT_NOT_FOUND' });
      const bin = await layout.createBin(
        { ...manager, action: 'warehouse_layout.create' },
        warehouse.id,
        { zoneId: zone.id, code: 'ONE', ...capacity },
      );
      await layout.updateBin(
        { ...manager, action: 'warehouse_layout.update' },
        warehouse.id,
        bin.id,
        { ...capacity, isActive: false, expectedVersion: bin.version },
      );
      await expect(
        layout.updateBin(
          { ...manager, action: 'warehouse_layout.update' },
          warehouse.id,
          bin.id,
          { ...capacity, isActive: true, expectedVersion: bin.version },
        ),
      ).rejects.toMatchObject({ code: 'WAREHOUSE.LAYOUT_STALE' });
      await layout.updateZone(
        { ...manager, action: 'warehouse_layout.update' },
        warehouse.id,
        zone.id,
        {
          zoneType: 'PACKING',
          isActive: false,
          expectedUpdatedAt: zone.updatedAt,
        },
      );
      await expect(
        layout.updateZone(
          { ...manager, action: 'warehouse_layout.update' },
          warehouse.id,
          zone.id,
          {
            zoneType: 'STORAGE',
            isActive: true,
            expectedUpdatedAt: zone.updatedAt,
          },
        ),
      ).rejects.toMatchObject({ code: 'WAREHOUSE.LAYOUT_STALE' });
    });
    it('cannot deactivate a zone while active bins remain', async () => {
      const warehouse = await newWarehouse();
      const zone = await newZone(warehouse.id);
      await layout.createBin(
        { ...manager, action: 'warehouse_layout.create' },
        warehouse.id,
        { zoneId: zone.id, code: 'ONE', ...capacity },
      );
      await expect(
        layout.updateZone(
          { ...manager, action: 'warehouse_layout.update' },
          warehouse.id,
          zone.id,
          {
            zoneType: zone.zoneType,
            isActive: false,
            expectedUpdatedAt: zone.updatedAt,
          },
        ),
      ).rejects.toMatchObject({ code: 'WAREHOUSE.LAYOUT_IN_USE' });
    });
    it('checks all seller stock when Manager shrinks or deactivates an occupied bin', async () => {
      const occupied = (
        await layout.listBins(
          { ...admin, action: 'warehouse_layout.read' },
          occupiedWarehouseId,
          { limit: 100 },
        )
      ).items.find((bin) => bin.id === occupiedBinId);
      if (!occupied) throw new Error('Missing occupied fixture bin');
      expect(occupied).toBeDefined();
      await expect(
        layout.updateBin(
          { ...manager, action: 'warehouse_layout.update' },
          occupiedWarehouseId,
          occupiedBinId,
          {
            ...capacity,
            maxWeightG: '1',
            isActive: true,
            expectedVersion: occupied.version,
          },
        ),
      ).rejects.toMatchObject({ code: 'WAREHOUSE.LAYOUT_IN_USE' });
      await expect(
        layout.updateBin(
          { ...manager, action: 'warehouse_layout.update' },
          occupiedWarehouseId,
          occupiedBinId,
          {
            maxWeightG: occupied.maxWeightG,
            maxVolumeM3: occupied.maxVolumeM3,
            isActive: false,
            expectedVersion: occupied.version,
          },
        ),
      ).rejects.toMatchObject({ code: 'WAREHOUSE.LAYOUT_IN_USE' });
    });
  },
);
