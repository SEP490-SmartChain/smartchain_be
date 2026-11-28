import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { PrismaClient } from '@prisma/client';
import { type PrismaService, type OrcaRlsContext } from '@orca/db';

import { createInventoryIntegrationPrisma } from '../repositories/integration-prisma.fixture';
import { InventoryClock } from '../adapters/inventory-clock';
import { PrismaAsnRepository } from '../repositories/prisma-asn.repository';
import { AsnService } from './asn.service';
import { AllocationSuggestionService } from './allocation-suggestion.service';
import { SalesVelocityService } from './sales-velocity.service';
import { AsnArrivalService } from './asn-arrival.service';
import { ReceiptCountService } from './receipt-count.service';
import { ReceiptEvidenceService } from './receipt-evidence.service';
import { ReceiptInspectionService } from './receipt-inspection.service';
import { ReceiptDiscrepancyService } from './receipt-discrepancy.service';
import { ReceiptReviewService } from './receipt-review.service';
import { ReceiptStockService } from './receipt-stock.service';
import { ReceiptNotificationService } from './receipt-notification.service';
import { PrismaInventoryFacade } from './prisma-inventory-facade';
import { PutawayPlanningService } from './putaway-planning.service';
import { PutawayConfirmationService } from './putaway-confirmation.service';
import type { ReceiptReviewInput } from '../domain/receipt-review';

const enabled = process.env['SS1100_REHEARSE'] === '1';
const site = process.env['SS1099_SITE'] ?? 'HN';
if (!['HN', 'DN'].includes(site))
  throw new Error('Unsupported rice fixture site.');
const id = (n: number): string =>
  `10990000-0000-4000-8000-${String(n).padStart(12, '0')}`;
function target(name: string): string {
  const value = process.env[name];
  if (!value || process.env['ORCA_DISPOSABLE_DB'] !== '1')
    throw new Error('SS-1100 requires its runner-owned disposable database.');
  const url = new URL(value);
  if (
    !['127.0.0.1', 'localhost'].includes(url.hostname) ||
    url.pathname !== '/orca_ss1099_test'
  )
    throw new Error('SS-1100 requires its dedicated loopback test database.');
  return value;
}

(enabled ? describe : describe.skip)('SS-1100 connected rice rehearsal', () => {
  let owner: PrismaClient, app: PrismaService, worker: PrismaService;
  const clock = new InventoryClock();
  const platform = (
    action: OrcaRlsContext['action'],
    actor = 12,
  ): OrcaRlsContext => ({
    actorScope: 'PLATFORM',
    platformUserId: id(actor),
    warehouseId: id(20),
    action,
  });
  const seller = (action: OrcaRlsContext['action']): OrcaRlsContext => ({
    actorScope: 'TENANT',
    tenantId: id(1),
    sellerUserId: id(2),
    action,
  });
  beforeAll(async () => {
    owner = new PrismaClient({ datasourceUrl: target('SS1099_OWNER_URL') });
    app = createInventoryIntegrationPrisma({
      datasourceUrl: target('SS1099_APP_URL'),
    });
    worker = createInventoryIntegrationPrisma({
      datasourceUrl: target('WORKER_DATABASE_URL'),
    });
    const [marker] = await owner.$queryRaw<{ marker: string }[]>`
      SELECT shobj_description(oid, 'pg_database') AS marker
      FROM pg_database WHERE datname=current_database()`;
    expect(marker?.marker).toBe('orca:ss1099:disposable');
    expect(
      await owner.warehouse.findUniqueOrThrow({ where: { id: id(20) } }),
    ).toMatchObject({
      code: `SS1099-${site}`,
      region: site === 'DN' ? 'CENTRAL' : 'NORTH',
      provinceCode: site === 'DN' ? '48' : '01',
    });
    for (const client of [app, worker]) {
      const [role] = await client.$queryRaw<
        { rolsuper: boolean; rolbypassrls: boolean }[]
      >`SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user`;
      expect(role).toEqual({ rolsuper: false, rolbypassrls: false });
    }
  });
  afterAll(async () => {
    await app?.$disconnect();
    await worker?.$disconnect();
    await owner?.$disconnect();
  });

  it('suggests HN 60 / DN 50 / HCM 90 from sales history without committing the Seller decision', async () => {
    const regions = [
      { code: 'SS1099-HN', region: 'NORTH', province: '01', soldPerParcel: 6 },
      {
        code: 'SS1099-DN',
        region: 'CENTRAL',
        province: '48',
        soldPerParcel: 5,
      },
      { code: 'SS1099-HCM', region: 'SOUTH', province: '79', soldPerParcel: 9 },
    ] as const;
    for (const region of regions) {
      if (region.code !== `SS1099-${site}`) {
        await owner.warehouse.create({
          data: {
            id: randomUUID(),
            ownershipScope: 'PLATFORM',
            code: region.code,
            name: `SYNTHETIC — ${region.code}`,
            address: 'Synthetic regional suggestion fixture',
            provinceCode: region.province,
            wardCode: '001',
            latitude: 16,
            longitude: 108,
            dailyCapacity: 1000,
            status: 'ACTIVE',
            region: region.region,
            operatingStartMinute: 0,
            operatingEndMinute: 1440,
          },
        });
      }
      for (let day = 1; day <= 5; day++) {
        // Historical read-model evidence only. Destination, not source, sets
        // regional demand; every parcel deliberately uses the receiving site.
        const order = await owner.order.create({
          data: {
            id: randomUUID(),
            tenantId: id(1),
            externalOrderCode: randomUUID(),
            sourceChannel: 'SS1100-SYNTHETIC',
            kind: 'SALES',
            recipientName: 'Synthetic recipient',
            recipientPhone: '0000000000',
            recipientAddress: 'Synthetic destination',
            toProvinceCode: region.province,
            toWardCode: '001',
            declaredValue: 0,
            codAmount: 0,
            totalAmount: 0,
            shippingFeePayer: 'SENDER',
            customerShippingFee: 0,
          },
        });
        const fulfillment = await owner.fulfillmentOrder.create({
          data: {
            id: randomUUID(),
            tenantId: id(1),
            parentOrderId: order.id,
            warehouseId: id(20),
            sequenceNo: 1,
            codAmount: 0,
            chargeableWeightG: region.soldPerParcel * 5000,
            handedOverAt: new Date(clock.now().getTime() - day * 86400000),
          },
        });
        await owner.fulfillmentOrderItem.create({
          data: {
            id: randomUUID(),
            tenantId: id(1),
            fulfillmentOrderId: fulfillment.id,
            productId: id(50),
            qty: region.soldPerParcel,
          },
        });
      }
    }
    const input = {
      tenantId: id(1),
      productId: id(50),
      totalQuantity: 200,
      declaredExpiryOn: (
        await owner.inboundLine.findUniqueOrThrow({ where: { id: id(61) } })
      ).declaredExpiryOn,
    };
    const suggestions = new AllocationSuggestionService(
      new SalesVelocityService(app, clock, new ConfigService({})),
      app,
      clock,
    );
    const result = await suggestions.getSuggestion(
      input,
      seller('inventory.read'),
    );
    expect(result).toMatchObject({
      basis: 'HISTORICAL_VELOCITY_30D',
      hasSufficientHistory: true,
      totalQuantity: 200,
      unallocatedQuantity: 0,
      warnings: [],
    });
    expect(
      Object.fromEntries(
        result.allocations.map((row) => [row.warehouseCode, row.suggestedQty]),
      ),
    ).toEqual({ 'SS1099-HN': 60, 'SS1099-DN': 50, 'SS1099-HCM': 90 });
    expect(
      result.allocations.reduce((sum, row) => sum + row.suggestedQty, 0),
    ).toBe(200);
    expect(
      await suggestions.getSuggestion(input, seller('inventory.read')),
    ).toEqual(result);
    expect(
      await owner.inboundShipment.findUniqueOrThrow({ where: { id: id(60) } }),
    ).toMatchObject({ status: 'DRAFT', version: 1, warehouseId: id(20) });
    expect(
      await owner.inboundLine.findUniqueOrThrow({ where: { id: id(61) } }),
    ).toMatchObject({ declaredQty: 200, warehouseId: id(20) });
    for (const count of await Promise.all([
      owner.inventoryStock.count({ where: { tenantId: id(1) } }),
      owner.inventoryReservation.count({ where: { tenantId: id(1) } }),
      owner.inventoryTransaction.count({ where: { tenantId: id(1) } }),
      owner.forecast.count({ where: { tenantId: id(1) } }),
    ]))
      expect(count).toBe(0);
  });

  it('conserves 200 bags through damaged-carton QC, approval and replay-safe physical putaway', async () => {
    const asns = new AsnService(new PrismaAsnRepository(app));
    const submitted = await asns.submit(id(60), 1, seller('asn.update'));
    expect(submitted.warehouseId).toBe(id(20));
    expect(submitted.cartonLabelRefs).toHaveLength(20);
    await new AsnArrivalService(app, clock).checkIn(
      id(60),
      submitted.version,
      platform('asn_arrival.create'),
    );
    expect(
      await owner.inventoryStock.count({ where: { tenantId: id(1) } }),
    ).toBe(0);

    const declaration = await owner.inboundLine.findUniqueOrThrow({
      where: { id: id(61) },
    });
    if (!declaration.declaredExpiryOn)
      throw new Error('Rice fixture must declare expiry.');
    const expiry = declaration.declaredExpiryOn;
    const manufactured = new Date(expiry.getTime() - 180 * 86400000);
    const counted = await new ReceiptCountService(app, clock).record(
      id(60),
      {
        operationKey: randomUUID(),
        expectedVersion: 1,
        inboundLineId: id(61),
        receivedQty: 200,
        lots: [
          {
            lotCode: 'SS1099-RICE-LOT',
            receivedQty: 200,
            manufacturedOn: manufactured.toISOString().slice(0, 10),
            expiresOn: expiry.toISOString().slice(0, 10),
          },
        ],
      },
      platform('asn_count.create'),
    );
    const recordId = counted.lots[0]?.recordId;
    if (!recordId)
      throw new Error('Physical count must create a receiving record.');

    // Storage transport is stubbed here; real MinIO bytes are verified separately.
    const evidence = new ReceiptEvidenceService(
      app,
      {
        signUpload: async () => ({
          method: 'PUT' as const,
          uploadUrl: 'https://storage.example.test/ss1100',
          expiresInSeconds: 900,
          headers: {},
        }),
        verify: async () => undefined,
        signDownload: async () => ({
          downloadUrl: 'https://storage.example.test/ss1100',
          expiresInSeconds: 300,
        }),
      },
      { consume: async () => ({ isAllowed: true, retryAfterSeconds: 0 }) },
      clock,
    );
    const photoIds: string[] = [];
    for (const scope of [null, recordId]) {
      const upload = await evidence.presign(
        id(60),
        scope,
        {
          operationKey: randomUUID(),
          expectedRound: 1,
          contentType: 'image/png',
          fileSizeBytes: 68,
          sha256: 'a'.repeat(64),
        },
        platform('asn_evidence.create'),
      );
      await evidence.confirm(
        id(60),
        scope,
        upload.evidence.id,
        platform('asn_evidence.update'),
      );
      if (scope) photoIds.push(upload.evidence.id);
    }
    await new ReceiptInspectionService(app, clock).propose(
      id(60),
      recordId,
      {
        operationKey: randomUUID(),
        expectedVersion: 2,
        acceptedQty: 190,
        quarantinedQty: 10,
        rejectedQty: 0,
        reasonCode: 'DAMAGED',
        reason: 'Synthetic rehearsal: carton 20 torn; isolate 10 bags.',
        photoIds,
      },
      platform('asn_qc.create'),
    );
    await new ReceiptDiscrepancyService(app, clock).report(
      id(60),
      {
        operationKey: randomUUID(),
        expectedVersion: 3,
        inboundLineId: id(61),
        receivingRecordId: recordId,
        discrepancyType: 'DAMAGED',
        reason:
          'Synthetic rehearsal: 10 damaged-packaging bags need quarantine.',
      },
      platform('asn_discrepancy.create'),
    );

    const stock = new ReceiptStockService(
      app,
      new PrismaInventoryFacade(app, clock),
    );
    const reviews = new ReceiptReviewService(app, clock);
    const review = await reviews.get(id(60), platform('asn_review.read', 11));
    const decision: ReceiptReviewInput = {
      operationKey: randomUUID(),
      expectedVersion: review.receiptVersion,
      decision: 'APPROVE',
      reason: 'Manager verified count, photos and damaged-carton report.',
      inspectionIds: review.inspectionIds,
      discrepancyIds: review.discrepancyIds,
    };
    await expect(
      reviews.decide(id(60), decision, platform('asn_review.create')),
    ).rejects.toBeDefined();
    const recognition = {
      operationKey: randomUUID(),
      expectedVersion: review.receiptVersion,
      binId: id(40),
      quarantineBinId: id(41),
    };
    await expect(
      stock.post(id(60), recordId, recognition, platform('inventory.update')),
    ).rejects.toMatchObject({ code: 'INBOUND.STOCK_CONFLICT' });
    const approved = await reviews.decide(
      id(60),
      decision,
      platform('asn_review.create', 11),
    );
    expect(
      await reviews.decide(id(60), decision, platform('asn_review.create', 11)),
    ).toEqual(approved);
    const ready = await stock.get(id(60), recordId, platform('asn.read'));
    recognition.expectedVersion = ready.receiptVersion;
    const received = await stock.post(
      id(60),
      recordId,
      recognition,
      platform('inventory.update'),
    );
    expect(
      await stock.post(
        id(60),
        recordId,
        recognition,
        platform('inventory.update'),
      ),
    ).toEqual(received);
    const positions = () =>
      owner.inventoryStock.findMany({
        where: { tenantId: id(1), productId: id(50) },
      });
    expect(
      (await positions()).map((row) => [row.stockState, row.onHandQty]).sort(),
    ).toEqual([
      ['QUARANTINE', 10],
      ['RECEIVING', 190],
    ]);

    const planner = new PutawayPlanningService(worker, clock);
    const planned = await planner.generate(recordId, id(1));
    expect(planned.status).toBe('PLANNED');
    expect(planned.taskIds).toHaveLength(1);
    expect(await planner.generate(recordId, id(1))).toEqual({
      status: 'NO_WORK',
      taskIds: [],
    });
    const task = await owner.putawayTask.findUniqueOrThrow({
      where: { id: planned.taskIds[0] },
    });
    expect(task.qty).toBe(190);
    const destination = await owner.binLocation.findUniqueOrThrow({
      where: { id: task.toBinId },
    });
    const confirmation = new PutawayConfirmationService(
      app,
      new PrismaInventoryFacade(app, clock),
    );
    const assigned = await confirmation.assign(
      task.id,
      {
        operationKey: randomUUID(),
        expectedVersion: task.version,
        assigneeId: id(12),
      },
      platform('putaway.update', 11),
    );
    const scans = {
      operationKey: randomUUID(),
      expectedVersion: assigned.version,
      fromBinScan: 'SS1099-RCV-01',
      toBinScan: destination.code,
      skuScan: 'SS1099-RICE-5KG',
      lotScan: 'SS1099-RICE-LOT',
      qty: 190,
    };
    await expect(
      confirmation.confirm(
        task.id,
        { ...scans, toBinScan: 'WRONG-BIN' },
        platform('inventory.update'),
      ),
    ).rejects.toBeDefined();
    const moved = await confirmation.confirm(
      task.id,
      scans,
      platform('inventory.update'),
    );
    const movements = await owner.inventoryTransaction.count({
      where: { tenantId: id(1) },
    });
    expect(
      await confirmation.confirm(task.id, scans, platform('inventory.update')),
    ).toEqual(moved);
    expect(
      await owner.inventoryTransaction.count({ where: { tenantId: id(1) } }),
    ).toBe(movements);
    expect(
      await owner.putawayTask.count({ where: { receivingRecordId: recordId } }),
    ).toBe(1);
    const final = await positions();
    expect(final.every((row) => row.warehouseId === id(20))).toBe(true);
    expect(final.reduce((sum, row) => sum + row.onHandQty, 0)).toBe(200);
    expect(
      final
        .filter((row) => row.onHandQty > 0)
        .map((row) => [row.stockState, row.onHandQty])
        .sort(),
    ).toEqual([
      ['QUARANTINE', 10],
      ['SELLABLE', 190],
    ]);
    expect(final.find((row) => row.binId === destination.id)?.reservedQty).toBe(
      0,
    );
    const notices = await new ReceiptNotificationService(app, clock).pending(
      seller('asn_notification.read'),
    );
    expect(notices.items).toHaveLength(1);
    expect(notices.items[0]?.status).toBe('PENDING');
    expect(notices.items[0]?.payload).toMatchObject({
      asnId: id(60),
      receivedQty: 200,
      acceptedQty: 190,
      quarantinedQty: 10,
      rejectedQty: 0,
    });
  });
});
