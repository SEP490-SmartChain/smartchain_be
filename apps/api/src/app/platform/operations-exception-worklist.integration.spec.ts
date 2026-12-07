import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';

import { PrismaService, type OrcaDatabaseContext } from '@orca/db';
import { OperationsExceptionWorklistService } from '@orca/platform';

const enabled =
  process.env['ORCA_DISPOSABLE_DB'] === '1' &&
  Boolean(process.env['OPERATIONS_TEST_APP_URL']);

function safeUrl(key: string): string {
  const value = process.env[key];
  if (!enabled || !value || new URL(value).hostname !== '127.0.0.1') {
    throw new Error('Disposable loopback services required.');
  }
  return value;
}

(enabled ? describe : describe.skip)(
  'ORCA-EXC-WORK-001 PostgreSQL worklist read projection',
  () => {
    let owner: PrismaClient;
    let app: PrismaService;
    let service: OperationsExceptionWorklistService;
    const tenantId = randomUUID();
    const warehouseId = randomUUID();
    const otherWarehouseId = randomUUID();
    const actors = {
      ORCA_ADMIN: randomUUID(),
      OPS_DISPATCHER: randomUUID(),
      WAREHOUSE_MANAGER: randomUUID(),
      WAREHOUSE_STAFF: randomUUID(),
    };

    const ctx = (role: keyof typeof actors): OrcaDatabaseContext => ({
      actorScope: 'PLATFORM',
      platformUserId: actors[role],
      action: 'exception.read',
    });

    beforeAll(async () => {
      owner = new PrismaClient({
        datasources: { db: { url: safeUrl('OPERATIONS_TEST_OWNER_URL') } },
      });
      app = new PrismaService({
        datasources: { db: { url: safeUrl('OPERATIONS_TEST_APP_URL') } },
      });
      service = new OperationsExceptionWorklistService(app);

      await owner.tenant.create({
        data: {
          id: tenantId,
          name: 'Worklist Seller',
          slug: `wl-${tenantId}`,
        },
      });
      for (const id of [warehouseId, otherWarehouseId]) {
        await owner.warehouse.create({
          data: {
            id,
            code: id.slice(0, 8),
            name: `WH ${id.slice(0, 8)}`,
            address: 'Synthetic',
            provinceCode: '01',
            wardCode: '00001',
            dailyCapacity: 1000,
            latitude: 21,
            longitude: 105,
            operatingStartMinute: 0,
            operatingEndMinute: 1440,
            cutoffMinute: 1439,
          },
        });
      }
      for (const [role, id] of Object.entries(actors)) {
        await owner.platformUser.create({
          data: {
            id,
            email: `${id}@example.test`,
            fullName: role,
            passwordHash: 'synthetic-test-only',
          },
        });
        const grant = await owner.role.findFirstOrThrow({
          where: { code: role },
        });
        await owner.platformUserRole.create({
          data: { platformUserId: id, roleId: grant.id },
        });
        if (role !== 'ORCA_ADMIN') {
          await owner.platformUserWarehouse.create({
            data: { platformUserId: id, warehouseId },
          });
        }
      }
    });

    afterAll(async () => {
      await Promise.all([owner?.$disconnect(), app?.$disconnect()]);
    });

    it('paginates consistently across pages with dedup, counts, highlight, and scope isolation', async () => {
      const order = await owner.order.create({
        data: {
          tenantId,
          externalOrderCode: 'DH-WL-INT',
          sourceChannel: 'synthetic',
          recipientName: 'PRIVATE RECIPIENT',
          recipientPhone: '0900000000',
          recipientAddress: 'PRIVATE ADDRESS',
          toProvinceCode: '01',
          toWardCode: '00001',
          declaredValue: '100000',
          codAmount: '50000',
          totalAmount: '100000',
          customerShippingFee: '0',
          shippingFeePayer: 'RECIPIENT',
          status: 'FAILED',
          holdReason: 'VALIDATION_FAILED',
        },
      });
      const parcel = await owner.fulfillmentOrder.create({
        data: {
          tenantId,
          parentOrderId: order.id,
          warehouseId,
          sequenceNo: 1,
          codAmount: '0',
          chargeableWeightG: 500,
          status: 'PACKED',
        },
      });
      const otherParcel = await owner.fulfillmentOrder.create({
        data: {
          tenantId,
          parentOrderId: order.id,
          warehouseId: otherWarehouseId,
          sequenceNo: 2,
          codAmount: '0',
          chargeableWeightG: 500,
          status: 'PACKED',
        },
      });

      const overdue = await owner.operationalException.create({
        data: {
          id: '22222222-3333-c444-8555-666666666601',
          tenantId,
          warehouseId,
          orderId: order.id,
          aggregateType: 'fulfillment_order',
          aggregateId: parcel.id,
          reasonCode: 'SLA.HANDOVER_OVERDUE',
          status: 'OPEN',
          correlationId: randomUUID(),
          evidenceRefs: { deadline: '2026-12-01T07:00:00Z' },
        },
      });
      const queue = await owner.operationalException.create({
        data: {
          aggregateType: 'queue',
          aggregateId: randomUUID(),
          reasonCode: 'QUEUE.FAILED',
          status: 'OPEN',
          correlationId: randomUUID(),
          evidenceRefs: { queueState: 'FAILED' },
        },
      });
      await owner.operationalException.create({
        data: {
          tenantId,
          warehouseId: otherWarehouseId,
          orderId: order.id,
          aggregateType: 'fulfillment_order',
          aggregateId: otherParcel.id,
          reasonCode: 'SLA.HANDOVER_OVERDUE',
          status: 'OPEN',
          correlationId: randomUUID(),
          evidenceRefs: { deadline: '2026-12-01T06:00:00Z' },
        },
      });

      const page1 = await service.list(ctx('OPS_DISPATCHER'), {
        limit: 1,
        highlight: queue.id,
      });
      expect(page1.counts.all).toBe(2);
      expect(page1.items).toHaveLength(1);
      expect(page1.items[0]?.id).toBe(overdue.id);
      expect(page1.items[0]?.source).toBe('SLA');
      expect(page1.focusedItem?.id).toBe(queue.id);
      expect(page1.nextCursor).not.toBeNull();

      const page2 = await service.list(ctx('OPS_DISPATCHER'), {
        limit: 1,
        cursor: page1.nextCursor as string,
      });
      expect(page2.items).toHaveLength(1);
      expect(page2.items[0]?.id).toBe(queue.id);
      expect(page2.nextCursor).toBeNull();

      await expect(service.list(ctx('WAREHOUSE_STAFF'))).rejects.toMatchObject({
        code: 'OPERATIONS.FORBIDDEN',
      });

      const managerContext = ctx('WAREHOUSE_MANAGER');
      const managerPage = await service.list(managerContext);
      expect(managerPage.items.map((item) => item.id)).toEqual([overdue.id]);
      expect(managerPage.counts).toEqual({ all: 1, mine: 0, unassigned: 1 });

      const collectionState = await owner.operationsCollectionState.delete({
        where: { id: 1 },
      });
      try {
        await expect(service.list(managerContext)).resolves.toEqual({
          ...managerPage,
          collection: {
            status: 'NOT_READY',
            queuesScanned: 0,
            checkedAt: null,
            lastSuccessAt: null,
          },
        });
      } finally {
        await owner.operationsCollectionState.create({ data: collectionState });
      }
    });
  },
);
