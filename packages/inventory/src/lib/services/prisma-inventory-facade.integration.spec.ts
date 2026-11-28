import { randomUUID } from 'node:crypto';

import { PrismaClient } from '@prisma/client';
import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { Test, type TestingModule } from '@nestjs/testing';
import { Queue, QueueEvents } from 'bullmq';

import { PrismaService, type OrcaRlsContext } from '@orca/db';
import { ApplicationError } from '@orca/shared';

import { createInventoryIntegrationPrisma } from '../repositories/integration-prisma.fixture';
import { IntegrationPrincipals } from '../repositories/integration-principals.fixture';
import { PrismaInventoryFacade } from './prisma-inventory-facade';
import { InventoryDetailService } from './inventory-detail.service';
import { InventoryClock } from '../adapters/inventory-clock';
import { ReservationSweepService } from './reservation-sweep.service';
import { RESERVATION_SWEEP_QUEUE } from './reservation-sweep.service';
import { InventoryWorkerModule } from '../inventory-worker.module';

const ownerUrl = process.env['INVENTORY_TEST_OWNER_URL'];
const appUrl = process.env['INVENTORY_TEST_APP_URL'];
const workerUrl = process.env['INVENTORY_TEST_WORKER_URL'];
const connectionLimit = 10;
const integration = ownerUrl && appUrl ? describe : describe.skip;

integration(
  'InventoryFacade physical effects with restricted PostgreSQL RLS',
  () => {
    let owner: PrismaClient;
    let app: PrismaService;
    let facade: PrismaInventoryFacade;
    let principals: IntegrationPrincipals;
    let tenantId: string;
    let warehouseId: string;
    let managerId: string;
    let sellerId: string;
    let context: Extract<OrcaRlsContext, { actorScope: 'PLATFORM' }>;

    beforeAll(async () => {
      for (const value of [ownerUrl, appUrl]) {
        const url = new URL(value ?? '');
        if (
          !url.pathname.endsWith('_test') ||
          !['127.0.0.1', 'localhost'].includes(url.hostname)
        )
          throw new Error(
            'Only loopback disposable *_test databases are allowed.',
          );
      }
      owner = new PrismaClient({ datasources: { db: { url: ownerUrl } } });
      const boundedAppUrl = new URL(appUrl ?? '');
      boundedAppUrl.searchParams.set(
        'connection_limit',
        String(connectionLimit),
      );
      app = createInventoryIntegrationPrisma({
        datasources: { db: { url: boundedAppUrl.toString() } },
      });
      const [role] = await app.$queryRaw<
        { rolsuper: boolean; rolbypassrls: boolean }[]
      >`SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user`;
      if (!role || role.rolsuper || role.rolbypassrls)
        throw new Error('App connection must enforce RLS.');
      principals = new IntegrationPrincipals(owner);
      const tenant = await owner.tenant.create({
        data: {
          id: randomUUID(),
          name: 'Synthetic Sprint4',
          slug: `s4-${randomUUID()}`,
        },
      });
      tenantId = tenant.id;
      const warehouse = await owner.warehouse.create({
        data: {
          id: randomUUID(),
          code: `S4-${randomUUID()}`,
          name: 'Synthetic warehouse',
          address: 'Synthetic address',
          provinceCode: '01',
          wardCode: '00001',
          latitude: 21,
          longitude: 105,
          // Allow the 100-request inventory race plus the suite's earlier child fixtures.
          dailyCapacity: 1000,
          // These inventory effects are exercised independently of the wall-clock hour.
          // Calendar opening/closing boundaries have their own SS-1305 integration suite.
          operatingStartMinute: 0,
          operatingEndMinute: 1440,
        },
      });
      warehouseId = warehouse.id;
      managerId = await principals.platformUser('WAREHOUSE_MANAGER');
      await principals.assignWarehouse(managerId, warehouseId);
      sellerId = await principals.sellerUser(tenantId, 'SELLER_OWNER');
      context = {
        actorScope: 'PLATFORM',
        platformUserId: managerId,
        warehouseId,
        tenantId,
        action: 'inventory.update',
      };
      facade = new PrismaInventoryFacade(app, new InventoryClock());
    });

    afterAll(async () => {
      // Fixtures deliberately remain only in the disposable database, removed with its container.
      await app?.$disconnect();
      await owner?.$disconnect();
    });

    async function fixture(qty = 10) {
      const product = await owner.product.create({
        data: {
          id: randomUUID(),
          tenantId,
          sku: `S4-${randomUUID()}`,
          name: 'Synthetic product',
          weightG: 100,
          lengthCm: 10,
          widthCm: 10,
          heightCm: 10,
          declaredValue: '1000',
          trackExpiry: false,
        },
      });
      const lot = await owner.productLot.create({
        data: {
          id: randomUUID(),
          tenantId,
          productId: product.id,
          lotCode: `LOT-${randomUUID()}`,
          status: 'SELLABLE',
          firstReceivedAt: new Date(),
        },
      });
      const zone = await owner.warehouseZone.create({
        data: {
          id: randomUUID(),
          warehouseId,
          code: `ZONE-${randomUUID()}`,
          zoneType: 'STORAGE',
          isActive: true,
        },
      });
      const bins = [];
      for (let index = 0; index < 2; index++)
        bins.push(
          await owner.binLocation.create({
            data: {
              id: randomUUID(),
              warehouseId,
              zoneId: zone.id,
              code: `BIN-${randomUUID()}`,
              barcode: randomUUID(),
              maxWeightG: 1000000n,
              maxVolumeM3: '10',
              isActive: true,
            },
          }),
        );
      const first = bins[0];
      const second = bins[1];
      if (!first || !second) throw new Error('Missing fixture bins');
      const stock = await owner.inventoryStock.create({
        data: {
          id: randomUUID(),
          tenantId,
          warehouseId,
          productId: product.id,
          lotId: lot.id,
          binId: first.id,
          stockState: 'SELLABLE',
          unitWeightG: 100,
          unitVolumeM3: '0.001',
          onHandQty: qty,
        },
      });
      return { product, lot, stock, first, second };
    }

    async function actualReceipt(
      f: Awaited<ReturnType<typeof fixture>>,
      acceptedQty = 8,
      quarantinedQty = 0,
    ) {
      const bins = [];
      for (const zoneType of ['RECEIVING', 'QUARANTINE'] as const) {
        const zone = await owner.warehouseZone.create({
          data: {
            id: randomUUID(),
            warehouseId,
            code: randomUUID(),
            zoneType,
            isActive: true,
          },
        });
        bins.push(
          await owner.binLocation.create({
            data: {
              id: randomUUID(),
              warehouseId,
              zoneId: zone.id,
              code: randomUUID(),
              barcode: randomUUID(),
              maxWeightG: 1000000n,
              maxVolumeM3: '10',
              isActive: true,
            },
          }),
        );
      }
      const bin = bins[0],
        quarantine = bins[1];
      if (!bin || !quarantine) throw new Error('Missing receipt fixture bins');
      const asn = await owner.inboundShipment.create({
        data: {
          id: randomUUID(),
          tenantId,
          warehouseId,
          asnCode: randomUUID(),
          status: 'RECEIVING',
          cartonLabelRefs: [],
          createdByUserId: sellerId,
        },
      });
      const line = await owner.inboundLine.create({
        data: {
          id: randomUUID(),
          tenantId,
          warehouseId,
          inboundShipmentId: asn.id,
          productId: f.product.id,
          declaredQty: 100,
          lineNo: 1,
        },
      });
      const record = await owner.receivingRecord.create({
        data: {
          id: randomUUID(),
          tenantId,
          warehouseId,
          inboundLineId: line.id,
          lotId: f.lot.id,
          receivedQty: acceptedQty + quarantinedQty,
          acceptedQty,
          quarantinedQty,
          rejectedQty: 0,
          qcState: 'APPROVED',
          approvedByPlatformUserId: managerId,
          receivedByPlatformUserId: managerId,
          receivedAt: new Date('2026-10-10T00:00:00Z'),
          operationKey: randomUUID(),
          evidenceKey: 'synthetic-receipt-evidence',
        },
      });
      return { bin, quarantine, record };
    }

    async function approvedCount(
      stockId: string,
      expectedQty: number,
      observedQty: number,
      snapshotAt = new Date(),
    ) {
      const count = await owner.cycleCount.create({
        data: {
          id: randomUUID(),
          warehouseId,
          status: 'APPROVED',
          snapshotAt,
          movementCutoffRef: 'synthetic-snapshot',
          assignedToPlatformUserId: managerId,
          approvedByPlatformUserId: managerId,
        },
      });
      return owner.cycleCountLine.create({
        data: {
          id: randomUUID(),
          tenantId,
          warehouseId,
          cycleCountId: count.id,
          stockId,
          expectedQty,
          observedQty,
          varianceQty: observedQty - expectedQty,
          reviewStatus: 'APPROVED',
          evidenceKey: 'synthetic-count-evidence',
        },
      });
    }

    it('SS-1120 splits actual receipt quarantine and permits sellable stock only after matching physical putaway', async () => {
      const f = await fixture(1);
      const receipt = await actualReceipt(f, 6, 2);
      const received = await facade.receive(
        {
          tenantId,
          warehouseId,
          operationKey: randomUUID(),
          receivingRecordId: receipt.record.id,
          binId: receipt.bin.id,
          quarantineBinId: receipt.quarantine.id,
        },
        context,
      );
      expect(received.map((row) => row.onHandQty)).toEqual([6, 2]);
      const stockId = received[0]?.stockId;
      if (!stockId) throw new Error('Missing received stock');
      const move = {
        tenantId,
        warehouseId,
        operationKey: randomUUID(),
        stockId,
        toBinId: f.second.id,
        qty: 6,
      };
      await expect(facade.move(move, context)).rejects.toMatchObject({
        code: 'INVENTORY.PUTAWAY_REQUIRED',
      });
      const task = await owner.putawayTask.create({
        data: {
          id: randomUUID(),
          tenantId,
          warehouseId,
          taskKind: 'INBOUND',
          sourceRefType: 'receiving_record',
          sourceRefId: receipt.record.id,
          receivingRecordId: receipt.record.id,
          lotId: f.lot.id,
          fromBinId: receipt.bin.id,
          toBinId: f.second.id,
          qty: 6,
          confirmedQty: 6,
          status: 'COMPLETED',
          assignedToPlatformUserId: managerId,
          operationKey: randomUUID(),
        },
      });
      const posted = await facade.move(
        { ...move, putawayTaskId: task.id },
        context,
      );
      expect(posted.map((row) => row.onHandQty)).toEqual([0, 6]);
      expect(
        (
          await owner.inventoryStock.findFirstOrThrow({
            where: { binId: f.second.id, lotId: f.lot.id },
          })
        ).stockState,
      ).toBe('SELLABLE');
      await expect(
        facade.move(
          { ...move, putawayTaskId: task.id, operationKey: randomUUID() },
          context,
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.ALREADY_PUTAWAY' });
      const ledger = await owner.inventoryTransaction.findMany({
        where: { refId: task.id },
      });
      expect(
        ledger.map((row) => row.onHandDelta).sort((a, b) => a - b),
      ).toEqual([-6, 6]);
    });

    it('SS-1120 quarantines below 50% entered expiry and rejects missing expiry evidence', async () => {
      const f = await fixture(1);
      await owner.product.update({
        where: { id: f.product.id },
        data: { trackExpiry: true, shelfLifeDays: 100 },
      });
      await owner.productLot.update({
        where: { id: f.lot.id },
        data: { manufacturedOn: null, expiresOn: new Date('2026-11-28') },
      });
      await expect(actualReceipt(f)).rejects.toThrow(
        /Short shelf-life stock must be quarantined/,
      );
      const r = await actualReceipt(f, 0, 8);
      const command = {
        tenantId,
        warehouseId,
        operationKey: randomUUID(),
        receivingRecordId: r.record.id,
        binId: r.quarantine.id,
      };
      const result = await facade.receive(command, context);
      expect(result[0]?.onHandQty).toBe(8);
      expect(
        (
          await owner.inventoryStock.findUniqueOrThrow({
            where: { id: result[0]?.stockId },
          })
        ).stockState,
      ).toBe('QUARANTINE');
      const missing = await fixture(1);
      await owner.product.update({
        where: { id: missing.product.id },
        data: { trackExpiry: true, shelfLifeDays: 100 },
      });
      await owner.productLot.update({
        where: { id: missing.lot.id },
        data: { expiresOn: new Date('2027-01-18') },
      });
      const receipt = await actualReceipt(missing);
      // Defensive recheck after QC if source metadata loses its expiry before recognition.
      await owner.productLot.update({
        where: { id: missing.lot.id },
        data: { expiresOn: null },
      });
      await expect(
        facade.receive(
          {
            ...command,
            operationKey: randomUUID(),
            receivingRecordId: receipt.record.id,
            binId: receipt.bin.id,
          },
          context,
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.MISSING_EXPIRY' });
    });

    it('SS-1120 posts approved count once and rejects stale snapshots or balances below holds', async () => {
      const f = await fixture(10);
      const line = await approvedCount(f.stock.id, 10, 8);
      const command = {
        tenantId,
        warehouseId,
        operationKey: randomUUID(),
        stockId: f.stock.id,
        cycleCountLineId: line.id,
      };
      const result = await facade.adjust(command, context);
      expect(result[0]).toMatchObject({ onHandQty: 8, reservedQty: 0 });
      expect(await facade.adjust(command, context)).toEqual(result);
      await expect(
        facade.adjust({ ...command, operationKey: randomUUID() }, context),
      ).rejects.toMatchObject({ code: 'INVENTORY.ALREADY_ADJUSTED' });
      const held = await fixture(3);
      await facade.reserveFefo(await allocation(held.product.id, 2), context);
      const invalid = await approvedCount(held.stock.id, 3, 1);
      await expect(
        facade.adjust(
          {
            ...command,
            operationKey: randomUUID(),
            stockId: held.stock.id,
            cycleCountLineId: invalid.id,
          },
          context,
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.STALE_COUNT' });
      const stale = await fixture(10);
      const old = await approvedCount(stale.stock.id, 10, 8, new Date(0));
      await facade.move(
        {
          tenantId,
          warehouseId,
          operationKey: randomUUID(),
          stockId: stale.stock.id,
          toBinId: stale.second.id,
          qty: 1,
        },
        context,
      );
      await expect(
        facade.adjust(
          {
            ...command,
            operationKey: randomUUID(),
            stockId: stale.stock.id,
            cycleCountLineId: old.id,
          },
          context,
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.STALE_COUNT' });
    });

    async function allocation(productId: string, qty: number) {
      const order = await owner.order.create({
        data: {
          id: randomUUID(),
          tenantId,
          externalOrderCode: randomUUID(),
          sourceChannel: 'SYNTHETIC',
          recipientName: 'Synthetic',
          recipientPhone: '0000000000',
          recipientAddress: 'Synthetic',
          toProvinceCode: '01',
          toWardCode: '00001',
          declaredValue: 0,
          codAmount: 0,
          totalAmount: 0,
          shippingFeePayer: 'SENDER',
          customerShippingFee: 0,
          status: 'VALIDATED',
        },
      });
      const original = await owner.orderItem.create({
        data: {
          id: randomUUID(),
          tenantId,
          orderId: order.id,
          productId,
          qty,
          unitPrice: 0,
        },
      });
      const parcel = await owner.fulfillmentOrder.create({
        data: {
          id: randomUUID(),
          tenantId,
          parentOrderId: order.id,
          warehouseId,
          sequenceNo: 1,
          codAmount: 0,
          chargeableWeightG: 100,
          status: 'CREATED',
        },
      });
      const item = await owner.fulfillmentOrderItem.create({
        data: {
          id: randomUUID(),
          tenantId,
          fulfillmentOrderId: parcel.id,
          productId,
          qty,
          warehouseId,
          parentOrderItemId: original.id,
        },
      });
      return {
        tenantId,
        warehouseId,
        operationKey: randomUUID(),
        fulfillmentOrderId: parcel.id,
        fulfillmentItemId: item.id,
        productId,
        qty,
      };
    }

    it('reserves mapped FIFO positions atomically with source references and durable replay', async () => {
      const f = await fixture(2);
      const command = await allocation(f.product.id, 2);
      const result = await facade.reserveFefo(command, context);
      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({
        stockId: f.stock.id,
        lotId: f.lot.id,
        binId: f.first.id,
        qty: 2,
        reservedQty: 2,
      });
      expect(await facade.reserveFefo(command, context)).toEqual(result);
      expect(
        await owner.inventoryReservation.count({
          where: { fulfillmentOrderId: command.fulfillmentOrderId },
        }),
      ).toBe(1);
      await expect(
        facade.reserveFefo({ ...command, operationKey: randomUUID() }, context),
      ).rejects.toMatchObject({ code: 'INVENTORY.ALREADY_RESERVED' });
    });

    it('consumes confirmed physical picks once and never expires an assigned hold', async () => {
      const f = await fixture(3);
      const allocationCommand = await allocation(f.product.id, 3);
      const [hold] = await facade.reserveFefo(allocationCommand, context);
      if (!hold) throw new Error('Missing fixture hold');
      await owner.inventoryReservation.update({
        where: { id: hold.reservationId },
        data: {
          status: 'PICK_ASSIGNED',
          assignedAt: new Date(),
          expiresAt: new Date(0),
        },
      });
      expect(
        await facade.release(
          {
            tenantId,
            warehouseId,
            reservationId: hold.reservationId,
            operationKey: randomUUID(),
            reason: 'EXPIRED',
          },
          context,
        ),
      ).toEqual([]);
      const proof = await owner.pickConfirmation.create({
        data: {
          id: randomUUID(),
          tenantId,
          warehouseId,
          fulfillmentItemLotId: hold.fulfillmentItemLotId,
          qty: 2,
          pickedByPlatformUserId: managerId,
          pickedAt: new Date(),
          operationKey: randomUUID(),
        },
      });
      const command = {
        tenantId,
        warehouseId,
        reservationId: hold.reservationId,
        pickConfirmationId: proof.id,
        operationKey: randomUUID(),
      };
      const picked = await facade.consume(command, context);
      expect(picked[0]).toMatchObject({ onHandQty: 1, reservedQty: 1 });
      expect(await facade.consume(command, context)).toEqual(picked);
      await expect(
        facade.consume({ ...command, operationKey: randomUUID() }, context),
      ).rejects.toMatchObject({ code: 'INVENTORY.ALREADY_PICKED' });
      await owner.fulfillmentOrder.update({
        where: { id: allocationCommand.fulfillmentOrderId },
        data: { status: 'CANCELLED' },
      });
      const released = await facade.release(
        {
          tenantId,
          warehouseId,
          reservationId: hold.reservationId,
          operationKey: randomUUID(),
          reason: 'CANCEL',
        },
        context,
      );
      expect(released[0]).toMatchObject({ onHandQty: 1, reservedQty: 0 });
      expect(
        (
          await owner.fulfillmentItemLot.findUniqueOrThrow({
            where: { id: hold.fulfillmentItemLotId },
          })
        ).pickedQty,
      ).toBe(2);
    });

    it('rechecks live expiry eligibility at physical pick time', async () => {
      const f = await fixture(2);
      await owner.product.update({
        where: { id: f.product.id },
        data: { trackExpiry: true, minOutboundDays: 0 },
      });
      await owner.productLot.update({
        where: { id: f.lot.id },
        data: { expiresOn: new Date(Date.now() + 3 * 86_400_000) },
      });
      const allocationCommand = await allocation(f.product.id, 2);
      const [hold] = await facade.reserveFefo(allocationCommand, context);
      if (!hold) throw new Error('Missing fixture hold');
      await owner.inventoryReservation.update({
        where: { id: hold.reservationId },
        data: { status: 'PICK_ASSIGNED', assignedAt: new Date() },
      });
      await owner.productLot.update({
        where: { id: f.lot.id },
        data: { expiresOn: new Date(Date.now() - 86_400_000) },
      });
      const proof = await owner.pickConfirmation.create({
        data: {
          id: randomUUID(),
          tenantId,
          warehouseId,
          fulfillmentItemLotId: hold.fulfillmentItemLotId,
          qty: 1,
          pickedByPlatformUserId: managerId,
          pickedAt: new Date(),
          operationKey: randomUUID(),
        },
      });
      await expect(
        facade.consume(
          {
            tenantId,
            warehouseId,
            reservationId: hold.reservationId,
            pickConfirmationId: proof.id,
            operationKey: randomUUID(),
          },
          context,
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.LIVE_EXPIRY_BLOCK' });
      await expect(
        owner.inventoryStock.findUniqueOrThrow({ where: { id: f.stock.id } }),
      ).resolves.toMatchObject({ onHandQty: 2, reservedQty: 2 });
    });

    it('sweeps only due unassigned holds with restricted worker scope and idempotent retry', async () => {
      if (!workerUrl)
        throw new Error(
          'INVENTORY_TEST_WORKER_URL is required for TTL integration.',
        );
      const url = new URL(workerUrl);
      if (
        !url.pathname.endsWith('_test') ||
        !['127.0.0.1', 'localhost'].includes(url.hostname)
      )
        throw new Error('Only disposable worker database allowed.');
      const worker = createInventoryIntegrationPrisma({
        datasources: { db: { url: workerUrl } },
      });
      try {
        const [role] = await worker.$queryRaw<
          { current_user: string; rolsuper: boolean; rolbypassrls: boolean }[]
        >`SELECT current_user,rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user`;
        expect(role).toMatchObject({
          current_user: 'orca_worker_app',
          rolsuper: false,
          rolbypassrls: false,
        });
        const [privileges] = await worker.$queryRaw<
          { canReadAsn: boolean; canReadReceipt: boolean }[]
        >`SELECT has_table_privilege(current_user,'public.inbound_shipments','SELECT') AS "canReadAsn",
          has_table_privilege(current_user,'public.inbound_receipts','SELECT') AS "canReadReceipt"`;
        expect(privileges).toEqual({
          canReadAsn: false,
          canReadReceipt: false,
        });
        await expect(worker.inboundShipment.findMany()).rejects.toThrow(
          'permission denied for table inbound_shipments',
        );
        const f = await fixture(1);
        const command = await allocation(f.product.id, 1);
        const [hold] = await facade.reserveFefo(command, context);
        if (!hold) throw new Error('Missing fixture hold');
        await owner.inventoryReservation.update({
          where: { id: hold.reservationId },
          data: { expiresAt: new Date(0) },
        });
        const scoped = {
          actorScope: 'SYSTEM' as const,
          systemJob: 'reservation_sweep',
          tenantId,
          jobId: hold.reservationId,
          action: 'inventory.update' as const,
        };
        const release = {
          tenantId,
          warehouseId,
          reservationId: hold.reservationId,
          reason: 'EXPIRED' as const,
          operationKey: `ttl:${hold.reservationId}`,
        };
        await expect(facade.release(release, scoped)).rejects.toBeDefined();
        const sweeper = new ReservationSweepService(
          worker,
          new PrismaInventoryFacade(worker, new InventoryClock()),
          new InventoryClock(),
        );
        await sweeper.sweep();
        expect(
          (
            await owner.inventoryReservation.findUniqueOrThrow({
              where: { id: hold.reservationId },
            })
          ).status,
        ).toBe('EXPIRED');
        expect(
          (
            await owner.inventoryStock.findUniqueOrThrow({
              where: { id: f.stock.id },
            })
          ).reservedQty,
        ).toBe(0);
        await sweeper.sweep();
        expect(
          await owner.inventoryTransaction.count({
            where: { refId: hold.reservationId, type: 'RELEASE' },
          }),
        ).toBe(1);
        const releaseEvents = await owner.outboxEvent.findMany({
          where: {
            tenantId,
            warehouseId,
            type: 'inventory.release_committed',
            payload: { path: ['operationKey'], equals: release.operationKey },
          },
        });
        expect(releaseEvents).toHaveLength(1);
        expect(releaseEvents[0]).toMatchObject({
          tenantId,
          warehouseId,
          type: 'inventory.release_committed',
        });
        expect(
          await worker.withSystemJobContext(
            'reservation_sweep',
            'inventory.update',
            (tx) => tx.inventoryStock.findMany(),
            {
              jobId: hold.reservationId,
              tenantId: randomUUID(),
            },
          ),
        ).toEqual([]);
        expect(
          await worker.withSystemJobContext(
            'unknown_job',
            'inventory.read',
            (tx) => tx.inventoryStock.findMany(),
          ),
        ).toEqual([]);
      } finally {
        await worker.$disconnect();
      }
    });

    it('SS-1125 runs the actual scheduled BullMQ TTL processor against restricted worker PostgreSQL', async () => {
      const port = Number(process.env['INVENTORY_TEST_REDIS_PORT']);
      if (
        process.env['ORCA_DISPOSABLE_DB'] !== '1' ||
        !workerUrl ||
        !Number.isInteger(port) ||
        port < 1 ||
        port > 65535
      )
        throw new Error(
          'Explicit disposable database, worker URL and loopback Redis port are required.',
        );
      const workerTarget = new URL(workerUrl);
      if (
        !['postgres:', 'postgresql:'].includes(workerTarget.protocol) ||
        !['127.0.0.1', 'localhost'].includes(workerTarget.hostname) ||
        !workerTarget.pathname.endsWith('_test')
      )
        throw new Error(
          'Worker must use a loopback disposable *_test database.',
        );
      const f = await fixture(1);
      const [hold] = await facade.reserveFefo(
        await allocation(f.product.id, 1),
        context,
      );
      if (!hold) throw new Error('Missing queue fixture');
      await owner.inventoryReservation.update({
        where: { id: hold.reservationId },
        data: { expiresAt: new Date(0) },
      });
      const worker = createInventoryIntegrationPrisma({
        datasources: { db: { url: workerUrl } },
      });
      const connection = { host: '127.0.0.1', port };
      const prefix = `sprint4-${randomUUID()}`;
      const events = new QueueEvents(RESERVATION_SWEEP_QUEUE, {
        connection,
        prefix,
      });
      let module: TestingModule | undefined;
      try {
        await events.waitUntilReady();
        module = await Test.createTestingModule({
          imports: [
            BullModule.forRoot({ connection, prefix }),
            InventoryWorkerModule,
          ],
        })
          .overrideProvider(PrismaService)
          .useValue(worker)
          .compile();
        await module.init();
        const queue = module.get<Queue>(getQueueToken(RESERVATION_SWEEP_QUEUE));
        expect(await queue.getJobSchedulers()).toEqual(
          expect.arrayContaining([expect.objectContaining({ every: 60000 })]),
        );
        const job = await queue.add(
          'sweep',
          {},
          { jobId: `acceptance-${randomUUID()}` },
        );
        expect(typeof (await job.waitUntilFinished(events, 10000))).toBe(
          'number',
        );
        expect(
          (
            await owner.inventoryReservation.findUniqueOrThrow({
              where: { id: hold.reservationId },
            })
          ).status,
        ).toBe('EXPIRED');
        expect(
          (
            await owner.inventoryStock.findUniqueOrThrow({
              where: { id: f.stock.id },
            })
          ).reservedQty,
        ).toBe(0);
        expect(
          await owner.inventoryTransaction.count({
            where: { refId: hold.reservationId, type: 'RELEASE' },
          }),
        ).toBe(1);
        const invalid = await queue.add('unknown', {}, { attempts: 3 });
        await expect(invalid.waitUntilFinished(events, 10000)).rejects.toThrow(
          'Unknown reservation sweep job',
        );
        expect((await queue.getJob(invalid.id ?? ''))?.attemptsMade).toBe(1);
      } finally {
        await module?.close();
        await events.close();
        const cleanup = new Queue(RESERVATION_SWEEP_QUEUE, {
          connection,
          prefix,
        });
        await cleanup.obliterate({ force: true });
        await cleanup.close();
        await worker.$disconnect();
      }
    });

    it('SS-1125 keeps assignment/expiry races consistent and retries a deferred TTL key', async () => {
      if (!workerUrl) throw new Error('INVENTORY_TEST_WORKER_URL is required.');
      const worker = createInventoryIntegrationPrisma({
        datasources: { db: { url: workerUrl } },
      });
      try {
        const workerFacade = new PrismaInventoryFacade(
          worker,
          new InventoryClock(),
        );
        for (let index = 0; index < 3; index++) {
          const f = await fixture(1);
          const [hold] = await facade.reserveFefo(
            await allocation(f.product.id, 1),
            context,
          );
          if (!hold) throw new Error('Missing race fixture');
          const release = {
            tenantId,
            warehouseId,
            reservationId: hold.reservationId,
            reason: 'EXPIRED' as const,
            operationKey: `ttl:${hold.reservationId}`,
          };
          const scoped = {
            actorScope: 'SYSTEM' as const,
            systemJob: 'reservation_sweep',
            jobId: hold.reservationId,
            tenantId,
            action: 'inventory.update' as const,
          };
          expect(await workerFacade.release(release, scoped)).toEqual([]);
          expect(
            await owner.inventoryOperationRecord.count({
              where: { tenantId, operationKey: release.operationKey },
            }),
          ).toBe(0);
          await owner.inventoryReservation.update({
            where: { id: hold.reservationId },
            data: { expiresAt: new Date(0) },
          });
          const [assigned, expired] = await Promise.all([
            app.withOrcaContext(context, async (tx) => {
              // P4 must follow the facade's bin -> reservation lock order when assigning a wave.
              await tx.$queryRaw`SELECT id FROM bin_locations WHERE id=${f.first.id}::uuid FOR UPDATE`;
              return tx.inventoryReservation.updateMany({
                where: { id: hold.reservationId, status: 'ACTIVE' },
                data: {
                  status: 'PICK_ASSIGNED',
                  assignedAt: new Date(),
                  version: { increment: 1 },
                },
              });
            }),
            workerFacade.release(release, scoped),
          ]);
          const current = await owner.inventoryReservation.findUniqueOrThrow({
            where: { id: hold.reservationId },
          });
          const stock = await owner.inventoryStock.findUniqueOrThrow({
            where: { id: f.stock.id },
          });
          if (assigned.count === 1) {
            expect(current.status).toBe('PICK_ASSIGNED');
            expect(stock.reservedQty).toBe(1);
            expect(expired).toEqual([]);
          } else {
            expect(current.status).toBe('EXPIRED');
            expect(stock.reservedQty).toBe(0);
            expect(expired).toHaveLength(1);
          }
          expect(
            await owner.inventoryTransaction.count({
              where: { refId: hold.reservationId, type: 'RELEASE' },
            }),
          ).toBe(assigned.count === 1 ? 0 : 1);
        }
      } finally {
        await worker.$disconnect();
      }
    });

    it('SS-1125 returns a retryable 3-second contention error with zero partial effects', async () => {
      const f = await fixture(1);
      const command = await allocation(f.product.id, 1);
      let unlock: () => void = () => undefined;
      let ready: () => void = () => undefined;
      const locked = new Promise<void>((resolve) => {
        ready = resolve;
      });
      const release = new Promise<void>((resolve) => {
        unlock = resolve;
      });
      const blocker = owner.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM bin_locations WHERE id=${f.first.id}::uuid FOR UPDATE`;
          ready();
          await release;
        },
        { timeout: 10000 },
      );
      await locked;
      try {
        await expect(
          facade.reserveFefo(command, context),
        ).rejects.toMatchObject({
          code: 'INVENTORY.CONTENTION',
          retryable: true,
        });
      } finally {
        unlock();
        await blocker;
      }
      expect(
        (
          await owner.inventoryStock.findUniqueOrThrow({
            where: { id: f.stock.id },
          })
        ).reservedQty,
      ).toBe(0);
      expect(
        await owner.inventoryOperationRecord.count({
          where: { tenantId, operationKey: command.operationKey },
        }),
      ).toBe(0);
      expect(await facade.reserveFefo(command, context)).toHaveLength(1);
    });

    it('SS-1125 rejects unconfirmed cancellation, mismatched pick evidence and caller transaction scope', async () => {
      const f = await fixture(1);
      const [hold] = await facade.reserveFefo(
        await allocation(f.product.id, 1),
        context,
      );
      if (!hold) throw new Error('Missing acceptance fixture');
      await expect(
        facade.release(
          {
            tenantId,
            warehouseId,
            reservationId: hold.reservationId,
            reason: 'CANCEL',
            operationKey: randomUUID(),
          },
          context,
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.CANCELLATION_REQUIRED' });
      await expect(
        facade.consume(
          {
            tenantId,
            warehouseId,
            reservationId: hold.reservationId,
            pickConfirmationId: randomUUID(),
            operationKey: randomUUID(),
          },
          context,
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.PICK_ASSIGNMENT_REQUIRED' });
      await expect(
        facade.transaction(context, (tx) =>
          facade.move(
            {
              tenantId,
              warehouseId,
              operationKey: randomUUID(),
              stockId: f.stock.id,
              toBinId: f.second.id,
              qty: 1,
            },
            { ...context, tenantId: undefined },
            tx,
          ),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.FORBIDDEN' });
      expect(
        (
          await owner.inventoryStock.findUniqueOrThrow({
            where: { id: f.stock.id },
          })
        ).reservedQty,
      ).toBe(1);
    });

    it('SS-1306 reserves only eligible lots with warehouse-calendar shelf life and received-time ties', async () => {
      const f = await fixture(1);
      const instant = new Date('2026-10-10T18:01:00Z'); // Asia/Ho_Chi_Minh is already 11 October.
      const exp = (days: number) =>
        new Date(Date.parse('2026-10-11') + days * 86_400_000);
      await owner.product.update({
        where: { id: f.product.id },
        data: { trackExpiry: true, shelfLifeDays: 100 },
      });
      await owner.productLot.update({
        where: { id: f.lot.id },
        data: { expiresOn: exp(29) },
      });
      const created = [];
      for (const input of [
        {
          status: 'SELLABLE' as const,
          days: 45,
          received: new Date('2026-09-01'),
        },
        {
          status: 'SELLABLE' as const,
          days: 30,
          received: new Date('2026-10-10'),
        },
        {
          status: 'NEAR_EXPIRY' as const,
          days: 30,
          received: new Date('2026-10-09'),
        },
        {
          status: 'QUARANTINE' as const,
          days: 30,
          received: new Date('2026-09-01'),
        },
        {
          status: 'RECALLED' as const,
          days: 30,
          received: new Date('2026-09-01'),
        },
        {
          status: 'EXPIRED' as const,
          days: -1,
          received: new Date('2026-09-01'),
        },
      ]) {
        const lot = await owner.productLot.create({
          data: {
            id: randomUUID(),
            tenantId,
            productId: f.product.id,
            lotCode: randomUUID(),
            expiresOn: exp(input.days),
            firstReceivedAt: input.received,
            status: input.status,
          },
        });
        const stock = await owner.inventoryStock.create({
          data: {
            id: randomUUID(),
            tenantId,
            warehouseId,
            productId: f.product.id,
            lotId: lot.id,
            binId: f.first.id,
            stockState: 'SELLABLE',
            unitWeightG: 100,
            unitVolumeM3: '0.001',
            onHandQty: 1,
          },
        });
        created.push({ lot, stock });
      }
      const scopedFacade = new PrismaInventoryFacade(app, {
        now: () => instant,
      });
      const command = await allocation(f.product.id, 2);
      const held = await scopedFacade.reserveFefo(command, context);
      expect(held.map((row) => row.lotId)).toEqual([
        created[2]?.lot.id,
        created[1]?.lot.id,
      ]);
      const stocks = await owner.inventoryStock.findMany({
        where: { tenantId, productId: f.product.id },
      });
      expect(stocks.filter((row) => row.reservedQty > 0)).toHaveLength(2);
      expect(
        stocks.every(
          (row) => row.reservedQty >= 0 && row.reservedQty <= row.onHandQty,
        ),
      ).toBe(true);
    });

    it('SS-1124 demo: 100 competing facade requests for one unit have exactly one winner', async () => {
      const f = await fixture(1);
      const requests = [];
      for (let index = 0; index < 100; index++)
        requests.push(await allocation(f.product.id, 1));
      let contentionRetries = 0;
      const outcomes = await Promise.allSettled(
        requests.map(async (command) => {
          // A timeout is retryable, not a completed allocation outcome. Keep the
          // same operation key and bounded pool; never relax the one-winner invariant.
          for (let attempt = 0; ; attempt++) {
            try {
              return await facade.reserveFefo(command, context);
            } catch (error) {
              if (
                !(error instanceof ApplicationError) ||
                ![
                  'INVENTORY.CONTENTION',
                  'DATABASE.TRANSACTION_UNAVAILABLE',
                ].includes(error.code) ||
                attempt >= 3
              )
                throw error;
              expect(error.retryable).toBe(true);
              contentionRetries++;
              // Let the bounded connection pool drain before the same command retries.
              await new Promise((resolve) =>
                setTimeout(resolve, 25 * (attempt + 1)),
              );
            }
          }
        }),
      );
      const winners = outcomes.filter(
        (result) => result.status === 'fulfilled',
      );
      const losers = outcomes.filter((result) => result.status === 'rejected');
      expect(winners).toHaveLength(1);
      expect(losers).toHaveLength(99);
      for (const loser of losers) {
        if (loser.status === 'rejected')
          expect(loser.reason).toMatchObject({
            code: 'INVENTORY.INSUFFICIENT_STOCK',
          });
      }
      const after = await owner.inventoryStock.findUniqueOrThrow({
        where: { id: f.stock.id },
      });
      expect(after).toMatchObject({
        onHandQty: 1,
        reservedQty: 1,
        availableQty: 0,
      });
      expect(
        await owner.inventoryReservation.count({
          where: { stockId: f.stock.id, status: 'ACTIVE' },
        }),
      ).toBe(1);
      expect(
        await owner.inventoryTransaction.count({
          where: { stockId: f.stock.id, type: 'RESERVE' },
        }),
      ).toBe(1);
      expect(
        await owner.inventoryOperationRecord.count({
          where: {
            tenantId,
            operationKey: {
              in: requests.map((command) => command.operationKey),
            },
          },
        }),
      ).toBe(1);
      process.stdout.write(
        JSON.stringify({
          task: 'SS-1124',
          requests: 100,
          winners: winners.length,
          rejected: losers.length,
          onHandQty: after.onHandQty,
          reservedQty: after.reservedQty,
          availableQty: after.availableQty,
          connectionLimit,
          contentionRetries,
        }) + '\n',
      );
    }, 60000);

    it('rolls back every line in a caller-owned transaction if another line is short', async () => {
      const first = await fixture(2);
      const second = await fixture(1);
      const a = await allocation(first.product.id, 2);
      const b = await allocation(second.product.id, 2);
      await expect(
        facade.transaction(context, async (tx) => {
          await facade.reserveFefo(a, context, tx);
          await facade.reserveFefo(b, context, tx);
        }),
      ).rejects.toMatchObject({ code: 'INVENTORY.INSUFFICIENT_STOCK' });
      expect(
        (
          await owner.inventoryStock.findUniqueOrThrow({
            where: { id: first.stock.id },
          })
        ).reservedQty,
      ).toBe(0);
      expect(
        await owner.inventoryReservation.count({
          where: { fulfillmentOrderId: a.fulfillmentOrderId },
        }),
      ).toBe(0);
      expect(
        await owner.inventoryOperationRecord.count({
          where: { tenantId, operationKey: a.operationKey },
        }),
      ).toBe(0);
    });

    it('moves once under concurrent retries, preserves quantities and writes two source-linked ledger rows', async () => {
      const f = await fixture();
      const command = {
        tenantId,
        warehouseId,
        operationKey: randomUUID(),
        stockId: f.stock.id,
        toBinId: f.second.id,
        qty: 3,
      };
      const [first, retry] = await Promise.all([
        facade.move(command, context),
        facade.move(command, context),
      ]);
      expect(retry).toEqual(first);
      const stocks = await owner.inventoryStock.findMany({
        where: { tenantId, productId: f.product.id },
        orderBy: { onHandQty: 'asc' },
      });
      expect(stocks.map((row) => row.onHandQty)).toEqual([3, 7]);
      const ledger = await owner.inventoryTransaction.findMany({
        where: { tenantId, productId: f.product.id },
      });
      expect(
        ledger.map((row) => row.onHandDelta).sort((a, b) => a - b),
      ).toEqual([-3, 3]);
      expect(
        ledger.every(
          (row) =>
            row.actorPlatformUserId === managerId && row.lotId === f.lot.id,
        ),
      ).toBe(true);
      expect(
        await owner.inventoryOperationRecord.count({
          where: { tenantId, operationKey: command.operationKey },
        }),
      ).toBe(1);
      await expect(
        facade.move({ ...command, qty: 4 }, context),
      ).rejects.toMatchObject({ code: 'INVENTORY.IDEMPOTENCY_CONFLICT' });
    });

    it('rolls back destination, ledger and replay record when the source is short', async () => {
      const f = await fixture(1);
      const command = {
        tenantId,
        warehouseId,
        operationKey: randomUUID(),
        stockId: f.stock.id,
        toBinId: f.second.id,
        qty: 2,
      };
      await expect(facade.move(command, context)).rejects.toMatchObject({
        code: 'INVENTORY.INSUFFICIENT_STOCK',
      });
      expect(
        await owner.inventoryStock.count({
          where: { tenantId, productId: f.product.id },
        }),
      ).toBe(1);
      expect(
        (
          await owner.inventoryStock.findUniqueOrThrow({
            where: { id: f.stock.id },
          })
        ).onHandQty,
      ).toBe(1);
      expect(
        await owner.inventoryTransaction.count({
          where: { tenantId, productId: f.product.id },
        }),
      ).toBe(0);
      expect(
        await owner.inventoryOperationRecord.count({
          where: { tenantId, operationKey: command.operationKey },
        }),
      ).toBe(0);
    });

    it('denies seller physical mutation and a revoked warehouse assignment', async () => {
      const f = await fixture();
      const command = {
        tenantId,
        warehouseId,
        operationKey: randomUUID(),
        stockId: f.stock.id,
        toBinId: f.second.id,
        qty: 1,
      };
      await expect(
        facade.move(command, {
          actorScope: 'TENANT',
          sellerUserId: sellerId,
          tenantId,
          action: 'inventory.update',
        }),
      ).rejects.toMatchObject({ code: 'INVENTORY.FORBIDDEN' });
      const revoked = await principals.platformUser('WAREHOUSE_MANAGER');
      await principals.assignWarehouse(revoked, warehouseId);
      await owner.platformUserWarehouse.updateMany({
        where: { platformUserId: revoked, warehouseId },
        data: { revokedAt: new Date() },
      });
      await expect(
        facade.move(command, {
          ...context,
          actorScope: 'PLATFORM',
          platformUserId: revoked,
        }),
      ).rejects.toBeDefined();
      expect(
        (
          await owner.inventoryStock.findUniqueOrThrow({
            where: { id: f.stock.id },
          })
        ).onHandQty,
      ).toBe(10);
    });

    it('recognizes reviewed actual receipt once, without making receiving stock sellable', async () => {
      const f = await fixture();
      const zone = await owner.warehouseZone.create({
        data: {
          id: randomUUID(),
          warehouseId,
          code: `RECEIVING-${randomUUID()}`,
          zoneType: 'RECEIVING',
          isActive: true,
        },
      });

      const bin = await owner.binLocation.create({
        data: {
          id: randomUUID(),
          warehouseId,
          zoneId: zone.id,
          code: randomUUID(),
          barcode: randomUUID(),
          maxWeightG: 1000000n,
          maxVolumeM3: '10',
          isActive: true,
        },
      });
      const asn = await owner.inboundShipment.create({
        data: {
          id: randomUUID(),
          tenantId,
          warehouseId,
          asnCode: randomUUID(),
          status: 'RECEIVING',
          cartonLabelRefs: [],
          createdByUserId: sellerId,
        },
      });
      const line = await owner.inboundLine.create({
        data: {
          id: randomUUID(),
          tenantId,
          warehouseId,
          inboundShipmentId: asn.id,
          productId: f.product.id,
          declaredQty: 100,
          lineNo: 1,
        },
      });
      const record = await owner.receivingRecord.create({
        data: {
          id: randomUUID(),
          tenantId,
          warehouseId,
          inboundLineId: line.id,
          lotId: f.lot.id,
          receivedQty: 8,
          acceptedQty: 8,
          quarantinedQty: 0,
          rejectedQty: 0,
          qcState: 'APPROVED',
          approvedByPlatformUserId: managerId,
          receivedByPlatformUserId: managerId,
          receivedAt: new Date(),
          operationKey: randomUUID(),
          evidenceKey: 'synthetic-receipt-evidence',
        },
      });
      const command = {
        tenantId,
        warehouseId,
        operationKey: randomUUID(),
        receivingRecordId: record.id,
        binId: bin.id,
      };
      const first = await facade.receive(command, context);
      expect(first[0]?.onHandQty).toBe(8);
      expect(await facade.receive(command, context)).toEqual(first);
      const received = await owner.inventoryStock.findFirstOrThrow({
        where: { tenantId, binId: bin.id, productId: f.product.id },
      });
      expect(received.stockState).toBe('RECEIVING');
      await expect(
        facade.receive({ ...command, operationKey: randomUUID() }, context),
      ).rejects.toMatchObject({ code: 'INVENTORY.ALREADY_RECEIVED' });
    });
    it('returns newest ledger movements first across cursor pages with timestamp ties and hidden cursors', async () => {
      const f = await fixture();
      const ids = Array.from({ length: 4 }, () => randomUUID()).sort();
      const times = [
        '2026-10-20T00:00:00Z',
        '2026-10-27T00:00:00Z',
        '2026-10-27T00:00:00Z',
        '2026-10-25T00:00:00Z',
      ];
      await owner.inventoryTransaction.createMany({
        data: ids.map((id, index) => ({
          id,
          tenantId,
          productId: f.product.id,
          warehouseId,
          type: 'ADJUST',
          onHandDelta: 0,
          reservedDelta: 0,
          onHandAfter: 10,
          reservedAfter: 0,
          refType: 'ordering_fixture',
          refId: f.stock.id,
          createdAt: new Date(times[index] ?? ''),
        })),
      });
      const reader: OrcaRlsContext = {
        actorScope: 'TENANT',
        tenantId,
        sellerUserId: sellerId,
        action: 'inventory.read',
      };
      const detail = new InventoryDetailService(app);
      const query = { limit: 1, search: f.product.sku };
      const seen: string[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 4; page++) {
        const result = await detail.ledger({ ...query, cursor }, reader);
        expect(result.items).toHaveLength(1);
        seen.push(result.items[0]?.id ?? '');
        expect(result.pagination.hasNext).toBe(page < 3);
        cursor = result.pagination.nextCursor ?? undefined;
      }
      expect(seen).toEqual([ids[2], ids[1], ids[3], ids[0]]);
      expect(
        (
          await detail.ledger(
            { ...query, limit: 50, from: '2026-10-26' },
            reader,
          )
        ).items.map((row) => row.id),
      ).toEqual([ids[2], ids[1]]);
      expect(
        (await detail.ledger({ ...query, cursor: randomUUID() }, reader)).items,
      ).toEqual([]);
      const other = await owner.tenant.create({
        data: {
          id: randomUUID(),
          name: 'Cursor isolation',
          slug: randomUUID(),
        },
      });
      const foreignActor = await principals.sellerUser(
        other.id,
        'SELLER_OWNER',
      );
      expect(
        (
          await detail.ledger(
            { ...query, cursor: ids[2] },
            {
              actorScope: 'TENANT',
              tenantId: other.id,
              sellerUserId: foreignActor,
              action: 'inventory.read',
            },
          )
        ).items,
      ).toEqual([]);
    });
    it('keeps scoped SKU/lot/bin/state filtering and cursor pages with a large unrelated catalog', async () => {
      const f = await fixture();
      await owner.product.createMany({
        data: Array.from({ length: 250 }, () => ({
          id: randomUUID(),
          tenantId,
          sku: `UNSTOCKED-${randomUUID()}`,
          name: 'Unrelated catalog fixture',
          weightG: 1,
          lengthCm: 1,
          widthCm: 1,
          heightCm: 1,
          declaredValue: '1',
        })),
      });
      await facade.move(
        {
          tenantId,
          warehouseId,
          stockId: f.stock.id,
          toBinId: f.second.id,
          qty: 1,
          operationKey: randomUUID(),
        },
        context,
      );
      const reader: OrcaRlsContext = {
        actorScope: 'PLATFORM',
        platformUserId: managerId,
        warehouseId,
        action: 'inventory.read',
      };
      const detail = new InventoryDetailService(app),
        query = {
          limit: 1,
          warehouseId,
          search: f.product.sku,
          lotCode: f.lot.lotCode,
          stockState: 'SELLABLE' as const,
          lotStatus: 'SELLABLE' as const,
        };
      const first = await detail.positions(query, reader);
      expect(first.items).toHaveLength(1);
      expect(first.pagination.hasNext).toBe(true);
      const cursor = first.pagination.nextCursor;
      if (!cursor) throw new Error('Expected current position cursor');
      const second = await detail.positions({ ...query, cursor }, reader);
      expect(second.items).toHaveLength(1);
      expect(second.pagination.hasNext).toBe(false);
      expect(first.items[0]?.id).not.toBe(second.items[0]?.id);
      expect(
        [...first.items, ...second.items].reduce(
          (sum, row) => sum + row.onHandQty,
          0,
        ),
      ).toBe(10);
      expect(
        (
          await detail.positions(
            { ...query, limit: 50, binCode: f.second.code },
            reader,
          )
        ).items,
      ).toEqual([
        expect.objectContaining({ binCode: f.second.code, onHandQty: 1 }),
      ]);
      expect(
        (await detail.positions({ ...query, stockState: 'QUARANTINE' }, reader))
          .items,
      ).toEqual([]);
      expect(
        (await detail.positions({ ...query, search: 'UNSTOCKED-' }, reader))
          .items,
      ).toEqual([]);
      const ledgerQuery = {
        limit: 1,
        warehouseId,
        search: f.product.sku,
        lotCode: f.lot.lotCode,
      };
      const one = await detail.ledger(ledgerQuery, reader);
      const next = one.pagination.nextCursor;
      expect(one.pagination.hasNext).toBe(true);
      if (!next) throw new Error('Expected ledger cursor');
      const two = await detail.ledger({ ...ledgerQuery, cursor: next }, reader);
      expect(two.pagination.hasNext).toBe(false);
      expect(two.items).toHaveLength(1);
      expect(
        [...one.items, ...two.items].reduce(
          (sum, row) => sum + row.onHandDelta,
          0,
        ),
      ).toBe(0);
      for (const row of [
        ...first.items,
        ...second.items,
        ...one.items,
        ...two.items,
      ])
        for (const field of ['declaredValue', 'basePrice', 'email', 'tenantId'])
          expect(row).not.toHaveProperty(field);
    });
    it('projects lot/bin and ledger without financial/contact data and hides foreign seller balances', async () => {
      const f = await fixture();
      const detail = new InventoryDetailService(app);
      const command = {
        tenantId,
        warehouseId,
        operationKey: randomUUID(),
        stockId: f.stock.id,
        toBinId: f.second.id,
        qty: 1,
      };
      await facade.move(command, context);
      const query = { limit: 50, warehouseId, search: f.product.sku };
      const seller: OrcaRlsContext = {
        actorScope: 'TENANT',
        tenantId,
        sellerUserId: sellerId,
        action: 'inventory.read',
      };
      const page = await detail.positions(query, seller);
      expect(page.items).toHaveLength(2);
      expect(
        page.items.every(
          (row) =>
            row.lotCode === f.lot.lotCode &&
            row.eligibilityReason === 'ELIGIBLE',
        ),
      ).toBe(true);
      const ledger = await detail.ledger(query, seller);
      expect(ledger.items).toHaveLength(2);
      expect(
        ledger.items.every(
          (row) => row.refId === f.stock.id && row.actorReference === managerId,
        ),
      ).toBe(true);
      for (const field of ['codAmount', 'email', 'declaredCostVnd'])
        expect(ledger.items[0]).not.toHaveProperty(field);
      const other = await owner.tenant.create({
        data: {
          id: randomUUID(),
          name: 'Foreign fixture seller',
          slug: randomUUID(),
        },
      });
      const foreignActor = await principals.sellerUser(
        other.id,
        'SELLER_OWNER',
      );
      expect(
        (
          await detail.positions(query, {
            actorScope: 'TENANT',
            tenantId: other.id,
            sellerUserId: foreignActor,
            action: 'inventory.read',
          })
        ).items,
      ).toEqual([]);
      expect(
        (
          await detail.positions(query, {
            actorScope: 'PLATFORM',
            platformUserId: managerId,
            warehouseId,
            action: 'inventory.read',
          })
        ).items,
      ).toHaveLength(2);
    });
    it('reads platform lot/ledger without seller context and bounds SKU dependencies to live warehouse assignments', async () => {
      const f = await fixture();
      await facade.move(
        {
          tenantId,
          warehouseId,
          stockId: f.stock.id,
          toBinId: f.second.id,
          qty: 1,
          operationKey: randomUUID(),
        },
        context,
      );
      const unrelated = await owner.product.create({
        data: {
          tenantId,
          sku: randomUUID(),
          name: 'Unstocked catalog metadata',
          weightG: 1,
          lengthCm: 1,
          widthCm: 1,
          heightCm: 1,
          declaredValue: '1',
        },
      });
      const detail = new InventoryDetailService(app);
      const query = { limit: 50, warehouseId, search: f.product.sku };
      const reader: OrcaRlsContext = {
        actorScope: 'PLATFORM',
        platformUserId: managerId,
        warehouseId,
        action: 'inventory.read',
      };
      expect((await detail.positions(query, reader)).items).toEqual([
        expect.objectContaining({ lotCode: f.lot.lotCode }),
        expect.objectContaining({ lotCode: f.lot.lotCode }),
      ]);
      expect((await detail.ledger(query, reader)).items).toEqual([
        expect.objectContaining({ lotCode: f.lot.lotCode }),
        expect.objectContaining({ lotCode: f.lot.lotCode }),
      ]);
      expect(
        await app.withOrcaContext(reader, (tx) =>
          tx.product.findMany({
            where: { id: { in: [f.product.id, unrelated.id] } },
            select: { id: true },
          }),
        ),
      ).toEqual([{ id: f.product.id }]);
      expect(
        await app.withOrcaContext(reader, (tx) =>
          tx.product.updateMany({
            where: { id: f.product.id },
            data: { name: 'Forbidden metadata edit' },
          }),
        ),
      ).toEqual({ count: 0 });
      expect(
        await app.withOrcaContext(reader, (tx) =>
          tx.product.deleteMany({ where: { id: f.product.id } }),
        ),
      ).toEqual({ count: 0 });
      const ops = await principals.platformUser('OPS_DISPATCHER');
      await principals.assignWarehouse(ops, warehouseId);
      expect(
        (await detail.ledger(query, { ...reader, platformUserId: ops })).items,
      ).toHaveLength(2);
      const union = await principals.platformUser('WAREHOUSE_MANAGER');
      const adminRole = await owner.role.findUniqueOrThrow({
        where: { code: 'ORCA_ADMIN' },
      });
      await owner.platformUserRole.create({
        data: { platformUserId: union, roleId: adminRole.id },
      });
      // Even a global admin role cannot widen this inventory-specific dependency policy.
      expect(
        (await detail.positions(query, { ...reader, platformUserId: union }))
          .items,
      ).toEqual([]);
      await principals.assignWarehouse(union, warehouseId);
      expect(
        (await detail.positions(query, { ...reader, platformUserId: union }))
          .items,
      ).toHaveLength(2);
      await owner.platformUserWarehouse.updateMany({
        where: { platformUserId: union, warehouseId },
        data: { revokedAt: new Date() },
      });
      expect(
        (await detail.ledger(query, { ...reader, platformUserId: union }))
          .items,
      ).toEqual([]);
      await expect(
        detail.positions({ ...query, warehouseId: randomUUID() }, reader),
      ).rejects.toMatchObject({ code: 'INVENTORY.FORBIDDEN' });
    }, 30000);
  },
);
