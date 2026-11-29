import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { PrismaClient, type InboundShipmentStatus } from '@prisma/client';
import { type PrismaService, type OrcaRlsContext } from '@orca/db';
import { InventoryClock } from '../adapters/inventory-clock';
import { createInventoryIntegrationPrisma } from '../repositories/integration-prisma.fixture';
import { IntegrationPrincipals } from '../repositories/integration-principals.fixture';
import { PrismaAsnRepository } from '../repositories/prisma-asn.repository';
import { AsnArrivalService } from './asn-arrival.service';

function testUrl(name: string): string {
  const value = process.env[name];
  if (!value || process.env['ORCA_DISPOSABLE_DB'] !== '1')
    throw new Error('Explicit disposable database required');
  const url = new URL(value);
  if (
    !url.pathname.endsWith('_test') ||
    !['localhost', '127.0.0.1'].includes(url.hostname)
  )
    throw new Error('Only loopback *_test databases');
  return value;
}
const enabled = Boolean(
  process.env['INVENTORY_TEST_OWNER_URL'] &&
    process.env['INVENTORY_TEST_APP_URL'],
);
(enabled ? describe : describe.skip)(
  'UC-37 arrival on restricted PostgreSQL with live grants',
  () => {
    let owner: PrismaClient,
      app: PrismaService,
      service: AsnArrivalService,
      principals: IntegrationPrincipals;
    let staffId: string, managerId: string, sellerId: string;
    const tenantId = randomUUID(),
      warehouseId = randomUUID(),
      otherWarehouse = randomUUID(),
      productId = randomUUID();
    const now = new Date('2026-10-11T08:00:00.000Z');
    const clock: InventoryClock = { now: () => now };
    const context = (
      actor = staffId,
      warehouse = warehouseId,
    ): OrcaRlsContext => ({
      actorScope: 'PLATFORM',
      platformUserId: actor,
      warehouseId: warehouse,
      action: 'asn_arrival.create',
    });
    async function submitted(status: InboundShipmentStatus = 'SUBMITTED') {
      const asn = await owner.inboundShipment.create({
        data: {
          tenantId,
          warehouseId,
          asnCode: `ARR-${randomUUID()}`,
          status,
          cartonLabelRefs: [],
          createdByUserId: sellerId,
          submittedAt: status === 'SUBMITTED' ? now : null,
        },
      });
      await owner.inboundLine.create({
        data: {
          tenantId,
          warehouseId,
          inboundShipmentId: asn.id,
          productId,
          lineNo: 1,
          declaredQty: 10,
        },
      });
      return asn;
    }
    beforeAll(async () => {
      owner = new PrismaClient({
        datasources: { db: { url: testUrl('INVENTORY_TEST_OWNER_URL') } },
      });
      app = createInventoryIntegrationPrisma({
        datasources: { db: { url: testUrl('INVENTORY_TEST_APP_URL') } },
      });
      const [role] = await app.$queryRaw<
        { rolsuper: boolean; rolbypassrls: boolean }[]
      >`SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user`;
      expect(role).toEqual({ rolsuper: false, rolbypassrls: false });
      principals = new IntegrationPrincipals(owner);
      await owner.tenant.create({
        data: {
          id: tenantId,
          name: 'Arrival test seller',
          slug: `arrival-${tenantId}`,
        },
      });
      sellerId = await principals.sellerUser(tenantId, 'SELLER_OWNER');
      staffId = await principals.platformUser('WAREHOUSE_STAFF');
      managerId = await principals.platformUser('WAREHOUSE_MANAGER');
      await owner.warehouse.createMany({
        data: [warehouseId, otherWarehouse].map((id) => ({
          id,
          code: `ARR-${id}`,
          name: 'Arrival test warehouse',
          address: 'Test Street',
          provinceCode: '01',
          wardCode: '001',
          latitude: 21,
          longitude: 105,
          ownershipScope: 'PLATFORM',
          status: 'ACTIVE',
          dailyCapacity: 1000,
        })),
      });
      await principals.assignWarehouse(staffId, warehouseId);
      await principals.assignWarehouse(managerId, warehouseId);
      await owner.product.create({
        data: {
          id: productId,
          tenantId,
          sku: `ARR-${productId}`,
          name: 'Arrival test SKU',
          weightG: 100,
          lengthCm: '10',
          widthCm: '10',
          heightCm: '10',
          declaredValue: '10000',
        },
      });
      service = new AsnArrivalService(app, clock);
    });
    afterAll(async () => {
      if (owner) {
        await owner.outboxEvent.deleteMany({ where: { tenantId } });
        await owner.inboundReceipt.deleteMany({ where: { tenantId } });
        await owner.inboundLine.deleteMany({ where: { tenantId } });
        await owner.inboundShipment.deleteMany({ where: { tenantId } });
        await owner.product.deleteMany({ where: { tenantId } });
        await principals?.cleanup();
        await owner.warehouse.deleteMany({
          where: { id: { in: [warehouseId, otherWarehouse] } },
        });
        await owner.tenant.delete({ where: { id: tenantId } });
        await owner.$disconnect();
      }
      await app?.$disconnect();
    });
    it('opens one receipt and one audit event without posting declared stock', async () => {
      const asn = await submitted();

      const result = await service.checkIn(asn.id, asn.version, context());

      expect(result).toMatchObject({
        asnId: asn.id,
        warehouseId,
        arrivedAt: now,
        version: 2,
      });
      expect(
        await owner.inboundReceipt.findUnique({
          where: { id: result.receiptId },
        }),
      ).toMatchObject({
        status: 'RECEIVING',
        receivedByPlatformUserId: staffId,
        startedAt: now,
      });
      expect(
        await owner.inboundShipment.findUnique({ where: { id: asn.id } }),
      ).toMatchObject({ status: 'ARRIVED', arrivedAt: now });
      const events = await owner.outboxEvent.findMany({
        where: { aggregateId: asn.id },
      });
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        type: 'asn.arrived',
        tenantId,
        warehouseId,
      });
      expect(await owner.inventoryStock.count({ where: { tenantId } })).toBe(0);
      expect(
        await owner.inventoryTransaction.count({ where: { tenantId } }),
      ).toBe(0);
    });
    it('returns the original arrival for a repeated scan using the original version', async () => {
      const asn = await submitted();
      const first = await service.checkIn(asn.id, 1, context());

      expect(await service.checkIn(asn.id, 1, context())).toEqual(first);
      expect(
        await owner.inboundReceipt.count({
          where: { inboundShipmentId: asn.id },
        }),
      ).toBe(1);
      expect(
        await owner.outboxEvent.count({ where: { aggregateId: asn.id } }),
      ).toBe(1);
    });
    it.each([
      ['another aggregate type', { aggregateType: 'inventory' }],
      ['another event type', { type: 'asn.received' }],
      [
        'platform ownership',
        { ownerScope: 'PLATFORM' as const, tenantId: null },
      ],
      ['another seller', { tenantId: randomUUID() }],
      ['another warehouse', { warehouseId: otherWarehouse }],
      ['an unknown ASN', { aggregateId: randomUUID() }],
    ])('rejects an arrival outbox event with %s', async (_name, override) => {
      const asn = await submitted();
      await service.checkIn(asn.id, asn.version, context());
      const eventId = randomUUID();

      await expect(
        app.withOrcaContext(context(), (tx) =>
          tx.outboxEvent.createMany({
            data: [
              {
                id: eventId,
                tenantId,
                warehouseId,
                ownerScope: 'TENANT',
                aggregateType: 'asn',
                aggregateId: asn.id,
                type: 'asn.arrived',
                payload: { version: 1 },
                ...override,
              },
            ],
          }),
        ),
      ).rejects.toThrow('row-level security policy');

      expect(await owner.outboxEvent.count({ where: { id: eventId } })).toBe(0);
    });
    it('rejects arrival audit evidence before the ASN has arrived', async () => {
      const asn = await submitted();
      const eventId = randomUUID();

      await expect(
        app.withOrcaContext(context(), (tx) =>
          tx.outboxEvent.createMany({
            data: [
              {
                id: eventId,
                tenantId,
                warehouseId,
                ownerScope: 'TENANT',
                aggregateType: 'asn',
                aggregateId: asn.id,
                type: 'asn.arrived',
                payload: { version: 1 },
              },
            ],
          }),
        ),
      ).rejects.toThrow('row-level security policy');

      expect(await owner.outboxEvent.count({ where: { id: eventId } })).toBe(0);
      expect(
        await owner.inboundShipment.findUnique({ where: { id: asn.id } }),
      ).toMatchObject({ status: 'SUBMITTED', version: 1 });
    });
    it('serializes concurrent scans into one arrival, receipt and event', async () => {
      const asn = await submitted();

      const results = await Promise.all(
        Array.from({ length: 8 }, () => service.checkIn(asn.id, 1, context())),
      );

      expect(new Set(results.map((result) => result.receiptId)).size).toBe(1);
      expect(
        await owner.inboundReceipt.count({
          where: { inboundShipmentId: asn.id },
        }),
      ).toBe(1);
      expect(
        await owner.outboxEvent.count({ where: { aggregateId: asn.id } }),
      ).toBe(1);
    });
    it('rejects stale first check-in without creating a receipt or event', async () => {
      const asn = await submitted();

      await expect(service.checkIn(asn.id, 2, context())).rejects.toMatchObject(
        { code: 'INBOUND.ASN_VERSION_CONFLICT' },
      );

      expect(
        await owner.inboundReceipt.count({
          where: { inboundShipmentId: asn.id },
        }),
      ).toBe(0);
      expect(
        await owner.outboxEvent.count({ where: { aggregateId: asn.id } }),
      ).toBe(0);
    });
    it('serializes seller cancellation against physical arrival without a cancelled receipt', async () => {
      const asn = await submitted();
      const results = await Promise.allSettled([
        service.checkIn(asn.id, 1, context()),
        new PrismaAsnRepository(app).cancel(
          asn.id,
          { version: 1, reason: 'Seller cancelled before arrival' },
          {
            actorScope: 'TENANT',
            tenantId,
            sellerUserId: sellerId,
            action: 'asn.update',
          },
        ),
      ]);
      expect(
        results.filter((result) => result.status === 'fulfilled'),
      ).toHaveLength(1);
      const current = await owner.inboundShipment.findUniqueOrThrow({
        where: { id: asn.id },
      });
      const count = await owner.inboundReceipt.count({
        where: { inboundShipmentId: asn.id },
      });
      expect(['ARRIVED', 'CANCELLED']).toContain(current.status);
      expect(count).toBe(current.status === 'ARRIVED' ? 1 : 0);
      expect(current.version).toBe(2);
      const failed = results.find((result) => result.status === 'rejected');
      expect(
        failed?.status === 'rejected' ? failed.reason : null,
      ).toMatchObject({ code: 'INBOUND.ASN_INVALID_STATE' });
    });
    it.each(['DRAFT', 'CANCELLED'] as const)(
      'rejects %s without opening receiving',
      async (status) => {
        const asn = await submitted(status);

        await expect(
          service.checkIn(asn.id, 1, context()),
        ).rejects.toMatchObject({
          code:
            status === 'DRAFT'
              ? 'INBOUND.ASN_NOT_FOUND'
              : 'INBOUND.ASN_INVALID_STATE',
        });
        expect(
          await owner.inboundReceipt.count({
            where: { inboundShipmentId: asn.id },
          }),
        ).toBe(0);
      },
    );
    it('rejects the wrong warehouse without disclosing the seller ASN', async () => {
      const asn = await submitted();

      await expect(
        service.checkIn(asn.id, 1, context(staffId, otherWarehouse)),
      ).rejects.toMatchObject({ code: 'INBOUND.ASN_NOT_FOUND' });
      expect(
        await owner.inboundReceipt.count({
          where: { inboundShipmentId: asn.id },
        }),
      ).toBe(0);
    });
    it('denies Manager-only principals even when assigned', async () => {
      const asn = await submitted();

      await expect(
        service.checkIn(asn.id, 1, context(managerId)),
      ).rejects.toMatchObject({ code: 'INBOUND.ASN_NOT_FOUND' });
    });
    it('rechecks assignment immediately after revocation', async () => {
      const actor = await principals.platformUser('WAREHOUSE_STAFF');
      await principals.assignWarehouse(actor, warehouseId);
      const asn = await submitted();
      await owner.platformUserWarehouse.updateMany({
        where: { platformUserId: actor, warehouseId },
        data: { revokedAt: now },
      });

      await expect(
        service.checkIn(asn.id, 1, context(actor)),
      ).rejects.toMatchObject({ code: 'INBOUND.ASN_NOT_FOUND' });
    });
    it('rechecks the role grant immediately after revocation', async () => {
      const actor = await principals.platformUser('WAREHOUSE_STAFF');
      await principals.assignWarehouse(actor, warehouseId);
      const asn = await submitted();
      await owner.platformUserRole.deleteMany({
        where: { platformUserId: actor },
      });

      await expect(
        service.checkIn(asn.id, 1, context(actor)),
      ).rejects.toMatchObject({ code: 'INBOUND.ASN_NOT_FOUND' });
    });
    it('prevents Staff from using arrival scope to edit seller declarations', async () => {
      const asn = await submitted();

      await expect(
        app.withOrcaContext(context(), (tx) =>
          tx.inboundShipment.update({
            where: { id: asn.id },
            data: { externalReference: 'Forbidden seller edit' },
          }),
        ),
      ).rejects.toBeDefined();

      expect(
        (
          await owner.inboundShipment.findUniqueOrThrow({
            where: { id: asn.id },
          })
        ).externalReference,
      ).toBeNull();
    });
    it('does not allow arrival scope to complete a receiving receipt', async () => {
      const asn = await submitted();
      const arrival = await service.checkIn(asn.id, 1, context());

      await expect(
        app.withOrcaContext(context(), (tx) =>
          tx.inboundReceipt.update({
            where: { id: arrival.receiptId },
            data: { status: 'COMPLETED', completedAt: now },
          }),
        ),
      ).rejects.toBeDefined();
      expect(
        (
          await owner.inboundReceipt.findUniqueOrThrow({
            where: { id: arrival.receiptId },
          })
        ).status,
      ).toBe('RECEIVING');
    });
    it('rejects a seller context before any transaction', async () => {
      const asn = await submitted();

      await expect(
        service.checkIn(asn.id, 1, {
          actorScope: 'TENANT',
          tenantId,
          sellerUserId: sellerId,
          action: 'asn.update',
        }),
      ).rejects.toMatchObject({ code: 'INBOUND.ARRIVAL_FORBIDDEN' });
    });
  },
);
