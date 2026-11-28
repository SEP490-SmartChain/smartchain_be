import 'reflect-metadata';
import { randomUUID } from 'node:crypto';

import { type Prisma, PrismaClient } from '@prisma/client';

import { type OrcaRlsContext, type PrismaService } from '@orca/db';

import { createInventoryIntegrationPrisma } from './integration-prisma.fixture';
import { IntegrationPrincipals } from './integration-principals.fixture';
import { PrismaInventoryReservationRepository } from './prisma-inventory-reservation.repository';
import { PrismaInventoryStockRepository } from './prisma-inventory-stock.repository';

function testUrl(name: string): string {
  const value = process.env[name];
  if (!value || !new URL(value).pathname.endsWith('_test')) {
    throw new Error(`${name} must point to a dedicated *_test database`);
  }
  return value;
}

const hasDatabase = Boolean(
  process.env['INVENTORY_TEST_OWNER_URL'] &&
    process.env['INVENTORY_TEST_APP_URL'],
);
const describeDatabase = hasDatabase ? describe : describe.skip;
const now = new Date('2030-01-01T00:00:00Z');

interface Position {
  readonly id: string;
  readonly lotId: string;
  readonly binId: string;
}
interface Fixture {
  readonly tenantId: string;
  readonly sellerId: string;
  readonly managerId: string;
  readonly warehouseId: string;
  readonly productId: string;
  readonly positions: readonly Position[];
  readonly legacyId: string;
  readonly fulfillmentId: string;
  readonly reservationId: string;
}

function positionAt(fixture: Fixture, index: number): Position {
  const position = fixture.positions[index];
  if (!position) throw new Error('Missing stock fixture');
  return position;
}

describeDatabase(
  'ORCA lot/bin inventory repositories with real PostgreSQL',
  () => {
    let owner: PrismaClient;
    let app: PrismaService;
    let principals: IntegrationPrincipals;
    let stocks: PrismaInventoryStockRepository;
    let reservations: PrismaInventoryReservationRepository;
    const tenantIds: string[] = [];
    const warehouseIds: string[] = [];

    beforeAll(() => {
      owner = new PrismaClient({
        datasources: { db: { url: testUrl('INVENTORY_TEST_OWNER_URL') } },
      });
      app = createInventoryIntegrationPrisma({
        datasources: { db: { url: testUrl('INVENTORY_TEST_APP_URL') } },
      });
      principals = new IntegrationPrincipals(owner);
      stocks = new PrismaInventoryStockRepository(app);
      reservations = new PrismaInventoryReservationRepository(app);
    });

    async function arrange(): Promise<Fixture> {
      const tenantId = randomUUID(),
        warehouseId = randomUUID(),
        productId = randomUUID();
      tenantIds.push(tenantId);
      warehouseIds.push(warehouseId);
      await owner.tenant.create({
        data: {
          id: tenantId,
          name: 'ORCA integration seller',
          slug: `orca-it-${tenantId}`,
        },
      });
      const sellerId = await principals.sellerUser(tenantId, 'SELLER_OWNER');
      const managerId = await principals.platformUser('WAREHOUSE_MANAGER');
      await owner.warehouse.create({
        data: {
          id: warehouseId,
          ownershipScope: 'PLATFORM',
          tenantId: null,
          code: `ORCA-${warehouseId}`,
          name: 'ORCA integration warehouse',
          address: 'Synthetic address',
          provinceCode: '01',
          wardCode: '00001',
          latitude: 21,
          longitude: 105,
          dailyCapacity: 100,
          // Calendar boundaries have their own suite; lot/bin assertions must run after 18:00 too.
          operatingStartMinute: 0,
          operatingEndMinute: 1440,
        },
      });
      await principals.assignWarehouse(managerId, warehouseId);
      const zone = await owner.warehouseZone.create({
        data: {
          warehouseId,
          code: 'STORAGE',
          zoneType: 'STORAGE',
          isActive: true,
        },
      });
      await owner.product.create({
        data: {
          id: productId,
          tenantId,
          sku: 'ORCA-IT',
          name: 'ORCA integration SKU',
          weightG: 250,
          lengthCm: '10',
          widthCm: '10',
          heightCm: '10',
          declaredValue: '100000',
          trackExpiry: true,
          shelfLifeDays: 180,
          minOutboundDays: 30,
        },
      });
      const positions: Position[] = [];
      for (let index = 0; index < 4; index++) {
        const bin = await owner.binLocation.create({
          data: {
            warehouseId,
            zoneId: zone.id,
            code: `BIN-${index}`,
            barcode: `IT-${warehouseId}-${index}`,
            maxWeightG: 100000n,
            maxVolumeM3: '1',
            isActive: true,
          },
        });
        const lot = await owner.productLot.create({
          data: {
            tenantId,
            productId,
            lotCode: `LOT-${index}`,
            firstReceivedAt: now,
            status: index === 2 ? 'NEAR_EXPIRY_LOCKED' : 'SELLABLE',
            manufacturedOn: new Date('1999-01-01'),
            expiresOn: new Date(index >= 2 ? '2000-01-01' : '2099-01-01'),
          },
        });
        const stock = await owner.inventoryStock.create({
          data: {
            tenantId,
            warehouseId,
            productId,
            lotId: lot.id,
            binId: bin.id,
            positionKind: 'LOT_BIN',
            stockState: index === 2 ? 'QUARANTINE' : 'SELLABLE',
            onHandQty: 10,
            reservedQty: index < 2 ? 2 : 0,
            unitWeightG: 250,
            unitVolumeM3: '0.001',
          },
        });
        positions.push({ id: stock.id, lotId: lot.id, binId: bin.id });
      }
      const legacy = await owner.inventoryStock.create({
        data: {
          tenantId,
          warehouseId,
          productId,
          positionKind: 'LEGACY_UNMAPPED',
          onHandQty: 99,
          reservedQty: 9,
        },
      });
      const order = await owner.order.create({
        data: {
          tenantId,
          externalOrderCode: `IT-${randomUUID()}`,
          sourceChannel: 'API',
          recipientName: 'Synthetic recipient',
          recipientPhone: '0900000000',
          recipientAddress: 'Synthetic address',
          toProvinceCode: '01',
          toWardCode: '00001',
          toDistrictCode: '001',
          declaredValue: '200000',
          codAmount: '0',
          totalAmount: '200000',
          shippingFeePayer: 'SENDER',
          customerShippingFee: '0',
        },
      });
      const parentItem = await owner.orderItem.create({
        data: {
          tenantId,
          orderId: order.id,
          productId,
          qty: 2,
          unitPrice: '100000',
        },
      });
      const fulfillment = await owner.fulfillmentOrder.create({
        data: {
          tenantId,
          parentOrderId: order.id,
          warehouseId,
          sequenceNo: 1,
          codAmount: '0',
          chargeableWeightG: 500,
          status: 'STOCK_RESERVED',
        },
      });
      const item = await owner.fulfillmentOrderItem.create({
        data: {
          tenantId,
          fulfillmentOrderId: fulfillment.id,
          warehouseId,
          productId,
          parentOrderItemId: parentItem.id,
          qty: 2,
        },
      });
      const first = positions[0];
      if (!first) throw new Error('Missing first position');
      const allocation = await owner.fulfillmentItemLot.create({
        data: {
          tenantId,
          warehouseId,
          productId,
          fulfillmentItemId: item.id,
          stockId: first.id,
          lotId: first.lotId,
          binId: first.binId,
          allocatedQty: 2,
          pickedQty: 0,
          returnedQty: 0,
        },
      });
      const reservation = await owner.inventoryReservation.create({
        data: {
          tenantId,
          warehouseId,
          productId,
          fulfillmentOrderId: fulfillment.id,
          stockId: first.id,
          fulfillmentItemLotId: allocation.id,
          qty: 2,
          expiresAt: new Date('2030-01-01T00:30:00Z'),
        },
      });
      return {
        tenantId,
        sellerId,
        managerId,
        warehouseId,
        productId,
        positions,
        legacyId: legacy.id,
        fulfillmentId: fulfillment.id,
        reservationId: reservation.id,
      };
    }

    const sellerContext = (f: Fixture): OrcaRlsContext => ({
      actorScope: 'TENANT',
      tenantId: f.tenantId,
      sellerUserId: f.sellerId,
      action: 'inventory.read',
    });
    const releaseContext = (f: Fixture): OrcaRlsContext => ({
      actorScope: 'PLATFORM',
      tenantId: f.tenantId,
      platformUserId: f.managerId,
      action: 'inventory.update',
    });
    const release = (f: Fixture) =>
      reservations.releaseActiveForFulfillmentOrder(
        {
          tenantId: f.tenantId,
          fulfillmentOrderId: f.fulfillmentId,
          actorUserId: f.managerId,
          reason: 'MANUAL',
          now,
        },
        releaseContext(f),
      );

    afterAll(async () => {
      if (owner) {
        // Only this suite's own fixtures in a dedicated *_test DB; append-only evidence cannot be
        // deleted through normal application code. Teardown is isolated from the behavior under test.
        await owner.$transaction(async (tx: Prisma.TransactionClient) => {
          await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
          const where = { tenantId: { in: tenantIds } };
          await tx.outboxEvent.deleteMany({ where });
          await tx.inventoryTransaction.deleteMany({ where });
          await tx.inventoryReservation.deleteMany({ where });
          await tx.fulfillmentItemLot.deleteMany({ where });
          await tx.fulfillmentOrderItem.deleteMany({ where });
          await tx.fulfillmentOrder.deleteMany({ where });
          await tx.orderItem.deleteMany({ where });
          await tx.order.deleteMany({ where });
          await tx.inventoryStock.deleteMany({ where });
          await tx.binOccupancy.deleteMany({ where });
          await tx.productLot.deleteMany({ where });
          await tx.product.deleteMany({ where });
        });
        await principals.cleanup();
        const warehouseWhere = { warehouseId: { in: warehouseIds } };
        await owner.binLocation.deleteMany({ where: warehouseWhere });
        await owner.warehouseZone.deleteMany({ where: warehouseWhere });
        await owner.warehouse.deleteMany({
          where: { id: { in: warehouseIds } },
        });
        await owner.tenant.deleteMany({ where: { id: { in: tenantIds } } });
        await owner.$disconnect();
      }
      await app?.$disconnect();
    });

    it('aggregates every physical lot/bin into one SKU/warehouse row with an aggregate cursor', async () => {
      const f = await arrange();
      const page = await stocks.list(
        f.tenantId,
        { limit: 1 },
        sellerContext(f),
      );
      expect(page.items).toHaveLength(1);
      expect(page.items[0]).toMatchObject({
        productId: f.productId,
        warehouseId: f.warehouseId,
        onHandQty: 139,
        reservedQty: 13,
        availableQty: 126,
      });
      expect(page.items[0]?.id).toBe(
        [f.legacyId, ...f.positions.map((p) => p.id)].sort()[0],
      );
      expect(page.pagination.hasNext).toBe(false);
      await expect(
        stocks.list(
          f.tenantId,
          { limit: 1, cursor: page.items[0]?.id },
          sellerContext(f),
        ),
      ).resolves.toMatchObject({ items: [] });
    });

    it('excludes unmapped, quarantined, expired and recalled stock from allocation KPI', async () => {
      const f = await arrange();
      await expect(
        stocks.summarize(f.tenantId, sellerContext(f)),
      ).resolves.toEqual({ totalSkus: 1, availableUnits: 16 });
      await owner.productLot.update({
        where: { id: positionAt(f, 1).lotId },
        data: {
          status: 'RECALLED',
          recallReason: 'Synthetic recall',
          recalledAt: now,
        },
      });
      // Release reserved units before recalling a lot in real flows; this fixture updates only lot
      // state to prove the read model never presents a blocked lot as allocatable.
      await expect(
        stocks.summarize(f.tenantId, sellerContext(f)),
      ).resolves.toEqual({ totalSkus: 1, availableUnits: 8 });
    });

    it('applies the SKU outbound days boundary using the warehouse local date', async () => {
      const f = await arrange();
      const [day] = await owner.$queryRaw<{ localDate: string }[]>`
        SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Ho_Chi_Minh')::date::text AS "localDate"
      `;
      if (!day) throw new Error('Missing database date');
      const expiry = new Date(day.localDate);
      expiry.setUTCDate(expiry.getUTCDate() + 29);
      await owner.productLot.update({
        where: { id: positionAt(f, 0).lotId },
        data: { expiresOn: expiry },
      });
      await expect(
        stocks.summarize(f.tenantId, sellerContext(f)),
      ).resolves.toMatchObject({ availableUnits: 8 });
      expiry.setUTCDate(expiry.getUTCDate() + 1);
      await owner.productLot.update({
        where: { id: positionAt(f, 0).lotId },
        data: { expiresOn: expiry },
      });
      await expect(
        stocks.summarize(f.tenantId, sellerContext(f)),
      ).resolves.toMatchObject({ availableUnits: 16 });
    });

    it('includes non-expiry lots and rejects deactivation of a bin with physical stock', async () => {
      const f = await arrange();
      await owner.product.update({
        where: { id: f.productId },
        data: { trackExpiry: false },
      });
      await owner.productLot.updateMany({
        where: { productId: f.productId },
        data: { expiresOn: null },
      });
      await expect(
        stocks.summarize(f.tenantId, sellerContext(f)),
      ).resolves.toMatchObject({ availableUnits: 26 });
      // UC-23 now protects occupied bins at the DB boundary, including owner writes.
      await expect(
        owner.binLocation.update({
          where: { id: positionAt(f, 0).binId },
          data: { isActive: false },
        }),
      ).rejects.toThrow('23514');
      expect(
        await owner.binLocation.findUniqueOrThrow({
          where: { id: positionAt(f, 0).binId },
          select: { isActive: true },
        }),
      ).toEqual({ isActive: true });
      await expect(
        stocks.summarize(f.tenantId, sellerContext(f)),
      ).resolves.toMatchObject({ availableUnits: 26 });
    });

    it('releases only the recorded source position and preserves lot/bin/actor in immutable ledger', async () => {
      const f = await arrange();
      await expect(release(f)).resolves.toMatchObject({ status: 'RELEASED' });
      const first = positionAt(f, 0);
      expect(
        await owner.inventoryStock.findUniqueOrThrow({
          where: { id: first.id },
        }),
      ).toMatchObject({ onHandQty: 10, reservedQty: 0 });
      expect(
        await owner.inventoryStock.findUniqueOrThrow({
          where: { id: positionAt(f, 1).id },
        }),
      ).toMatchObject({ reservedQty: 2 });
      expect(
        await owner.inventoryStock.findUniqueOrThrow({
          where: { id: f.legacyId },
        }),
      ).toMatchObject({ reservedQty: 9 });
      expect(
        await owner.inventoryTransaction.findMany({
          where: { tenantId: f.tenantId },
        }),
      ).toEqual([
        expect.objectContaining({
          stockId: first.id,
          lotId: first.lotId,
          binId: first.binId,
          actorScope: 'PLATFORM',
          actorPlatformUserId: f.managerId,
          operationKey: `reservation-release:${f.reservationId}`,
          reservedDelta: -2,
        }),
      ]);
    });

    it('commits a mapped release exactly once when duplicate requests race', async () => {
      const f = await arrange();
      const outcomes = await Promise.all([release(f), release(f)]);
      expect(outcomes.map((o) => o.status).sort()).toEqual([
        'NOT_ACTIVE',
        'RELEASED',
      ]);
      expect(
        await owner.inventoryTransaction.count({
          where: { tenantId: f.tenantId },
        }),
      ).toBe(1);
      expect(
        await owner.outboxEvent.count({ where: { tenantId: f.tenantId } }),
      ).toBe(1);
    });

    it('rolls back reservation claim and all evidence when the exact source lacks reserved units', async () => {
      const f = await arrange();
      await owner.inventoryStock.update({
        where: { id: positionAt(f, 0).id },
        data: { reservedQty: 1 },
      });
      await expect(release(f)).rejects.toMatchObject({
        code: 'INVENTORY.RESERVATION_STOCK_MISMATCH',
      });
      expect(
        await owner.inventoryReservation.findUniqueOrThrow({
          where: { id: f.reservationId },
        }),
      ).toMatchObject({ status: 'ACTIVE' });
      expect(
        await owner.inventoryStock.findUniqueOrThrow({
          where: { id: positionAt(f, 1).id },
        }),
      ).toMatchObject({ reservedQty: 2 });
      expect(
        await owner.inventoryTransaction.count({
          where: { tenantId: f.tenantId },
        }),
      ).toBe(0);
      expect(
        await owner.outboxEvent.count({ where: { tenantId: f.tenantId } }),
      ).toBe(0);
    });

    it('keeps PICK_ASSIGNED stock reserved even with no expiry', async () => {
      const f = await arrange();
      await owner.inventoryReservation.update({
        where: { id: f.reservationId },
        data: { status: 'PICK_ASSIGNED', assignedAt: now, expiresAt: null },
      });
      await expect(release(f)).resolves.toEqual({ status: 'NOT_ACTIVE' });
      expect(
        await owner.inventoryStock.findUniqueOrThrow({
          where: { id: positionAt(f, 0).id },
        }),
      ).toMatchObject({ reservedQty: 2 });
      expect(
        await owner.inventoryTransaction.count({
          where: { tenantId: f.tenantId },
        }),
      ).toBe(0);
    });

    it('keeps historical release on its historical row when ORCA positions share its SKU/warehouse', async () => {
      const f = await arrange();
      await owner.inventoryReservation.update({
        where: { id: f.reservationId },
        data: { stockId: null, fulfillmentItemLotId: null },
      });
      await expect(release(f)).resolves.toMatchObject({ status: 'RELEASED' });
      expect(
        await owner.inventoryStock.findUniqueOrThrow({
          where: { id: f.legacyId },
        }),
      ).toMatchObject({ reservedQty: 7 });
      expect(
        await owner.inventoryStock.findUniqueOrThrow({
          where: { id: positionAt(f, 0).id },
        }),
      ).toMatchObject({ reservedQty: 2 });
    });

    it('never merges balances across sellers even when an actor supplies another tenant filter', async () => {
      const a = await arrange(),
        b = await arrange();
      await expect(
        stocks.list(a.tenantId, { limit: 10 }, sellerContext(b)),
      ).resolves.toMatchObject({ items: [] });
      await expect(
        stocks.summarize(a.tenantId, sellerContext(b)),
      ).resolves.toMatchObject({ availableUnits: 0 });
    });
  },
);
