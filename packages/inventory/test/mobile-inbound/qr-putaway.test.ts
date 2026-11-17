import {
  CANONICAL_IDS,
  COLLECTIONS,
  createTestApp,
  makeCanonicalActor,
  makeCanonicalReceipt,
  seedCanonicalMobileInboundScenario,
  type InboundShipmentDoc,
  type PutawayTaskDoc,
  type ReceivingRecordDoc,
  type TestAppHarness,
} from '../../src/lib/mobile-inbound/shared';
import {
  C06_CONTROLLERS,
  C06_PROVIDERS,
  C06_ROUTES,
  QrPutawayController,
} from '../../src/lib/mobile-inbound/features/qr-putaway';

const CLOCK_NOW = '2026-11-15T10:00:00.000Z';
const PUTAWAY_OPERATION_KEY = '55555555-5555-4555-8555-555555555555';
const REJECTED_OPERATION_KEY = '99999999-9999-4999-8999-999999999999';

const RECEIVING_RECORD_ID = '00000600-0000-4000-8000-000000000001';
const RECEIVING_RECORD_OPERATION_KEY = '66666666-6666-4666-8666-666666666666';
const COUNT_ID = '00000610-0000-4000-8000-000000000001';
const LOT_ID = '00000700-0000-4000-8000-000000000001';

const UNKNOWN_RECEIVING_RECORD_ID = '00000900-0000-4000-8000-000000000001';

interface SeedPutawayOptions {
  readonly receiptStatus?: 'COUNTED' | 'AWAITING_SELLER_CONFIRMATION';
  readonly receiptVersion?: number;
  readonly records?: readonly ReceivingRecordDoc[];
  readonly binAvailableWeightG?: number;
}

function createSubject() {
  const app = createTestApp({
    controllers: C06_CONTROLLERS,
    providers: C06_PROVIDERS,
  });
  return {
    app,
    controller: app.get(QrPutawayController),
    actor: makeCanonicalActor(),
    warehouseId: CANONICAL_IDS.WAREHOUSE_ID,
  };
}

function makeReceivingRecord(
  overrides?: Partial<ReceivingRecordDoc>,
): ReceivingRecordDoc {
  return {
    id: RECEIVING_RECORD_ID,
    tenantId: CANONICAL_IDS.TENANT_ID,
    warehouseId: CANONICAL_IDS.WAREHOUSE_ID,
    receiptId: CANONICAL_IDS.RECEIPT_ID,
    countId: COUNT_ID,
    inboundLineId: CANONICAL_IDS.LINE_1_ID,
    lotId: LOT_ID,
    lotCode: 'LOT-SHIRT-202611',
    receivedQty: 800,
    acceptedQty: 800,
    quarantinedQty: 0,
    rejectedQty: 0,
    qcState: 'APPROVED',
    receivedByPlatformUserId: CANONICAL_IDS.STAFF_USER_ID,
    receivedAt: CLOCK_NOW,
    operationKey: RECEIVING_RECORD_OPERATION_KEY,
    evidenceKey: null,
    ...overrides,
  };
}

async function seedPutawayScenario(
  app: TestAppHarness,
  options: SeedPutawayOptions = {},
): Promise<{ receiptId: string; receiptVersion: number }> {
  const seeded = await seedCanonicalMobileInboundScenario(app.persistence);
  if (options.binAvailableWeightG !== undefined) {
    await app.persistence
      .collection(COLLECTIONS.BIN_LOCATIONS)
      .update(seeded.bin.id, (bin) => ({
        ...bin,
        availableWeightG: options.binAvailableWeightG ?? bin.availableWeightG,
      }));
  }

  const receipt = makeCanonicalReceipt({
    status: options.receiptStatus ?? 'COUNTED',
    version: options.receiptVersion ?? 3,
  });
  await app.persistence
    .collection(COLLECTIONS.INBOUND_RECEIPTS)
    .insert(receipt);

  const records = options.records ?? [makeReceivingRecord()];
  for (const record of records) {
    await app.persistence
      .collection(COLLECTIONS.RECEIVING_RECORDS)
      .insert(record);
  }

  return { receiptId: receipt.id, receiptVersion: receipt.version };
}

async function findAsn(
  app: TestAppHarness,
  asnId: string,
): Promise<InboundShipmentDoc | null> {
  return app.persistence
    .collection(COLLECTIONS.INBOUND_SHIPMENTS)
    .findById(asnId);
}

async function countPutawayWrites(
  app: TestAppHarness,
): Promise<{ tasks: number; stocks: number; transactions: number }> {
  const [tasks, stocks, transactions] = await Promise.all([
    app.persistence.collection(COLLECTIONS.PUTAWAY_TASKS).findMany(() => true),
    app.persistence
      .collection(COLLECTIONS.INVENTORY_STOCKS)
      .findMany(() => true),
    app.persistence
      .collection(COLLECTIONS.INVENTORY_TRANSACTIONS)
      .findMany(() => true),
  ]);
  return {
    tasks: tasks.length,
    stocks: stocks.length,
    transactions: transactions.length,
  };
}

describe('QrPutawayController.lookupBin', () => {
  it('returns bin, zone and availability fields when scanning the barcode or the bin code', async () => {
    const { app, controller, actor, warehouseId } = createSubject();
    await seedPutawayScenario(app);

    const byBarcode = await controller.lookupBin(
      actor,
      warehouseId,
      '  QR-BIN-A01-R02-S01  ',
    );
    const byCode = await controller.lookupBin(
      actor,
      warehouseId,
      'BIN-A01-R02-S01',
    );

    expect(byBarcode).toEqual({
      binId: CANONICAL_IDS.BIN_STORAGE_ID,
      binCode: 'BIN-A01-R02-S01',
      barcode: 'QR-BIN-A01-R02-S01',
      warehouseId: CANONICAL_IDS.WAREHOUSE_ID,
      zoneId: CANONICAL_IDS.ZONE_STORAGE_ID,
      zoneCode: 'ZONE-A',
      zoneType: 'STORAGE',
      availableWeightG: 450_000,
      availableVolumeM3: '4.500000',
    });
    expect(byCode.binId).toBe(CANONICAL_IDS.BIN_STORAGE_ID);
  });

  it('rejects with INBOUND.BIN_NOT_FOUND when the scanned bin is inactive', async () => {
    const { app, controller, actor, warehouseId } = createSubject();
    await seedPutawayScenario(app);
    await app.persistence
      .collection(COLLECTIONS.BIN_LOCATIONS)
      .update(CANONICAL_IDS.BIN_STORAGE_ID, (bin) => ({
        ...bin,
        isActive: false,
      }));

    await expect(
      controller.lookupBin(actor, warehouseId, 'QR-BIN-A01-R02-S01'),
    ).rejects.toMatchObject({
      statusCode: 404,
      code: 'INBOUND.BIN_NOT_FOUND',
      message: 'Không tìm thấy vị trí kệ kho',
    });
  });

  it('rejects with INBOUND.MOBILE_INVALID_INPUT when the scanned code is blank', async () => {
    const { controller, actor, warehouseId } = createSubject();

    await expect(
      controller.lookupBin(actor, warehouseId, '   '),
    ).rejects.toMatchObject({
      statusCode: 400,
      code: 'INBOUND.MOBILE_INVALID_INPUT',
    });
  });

  it('rejects with INBOUND.FORBIDDEN_WAREHOUSE_SCOPE for another warehouse', async () => {
    const { app, controller, warehouseId } = createSubject();
    await seedPutawayScenario(app);
    const otherWarehouseActor = makeCanonicalActor({
      assignedWarehouseIds: [CANONICAL_IDS.OTHER_WAREHOUSE_ID],
    });

    await expect(
      controller.lookupBin(
        otherWarehouseActor,
        warehouseId,
        'QR-BIN-A01-R02-S01',
      ),
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'INBOUND.FORBIDDEN_WAREHOUSE_SCOPE',
    });
  });
});

describe('QrPutawayController.confirmPutaway', () => {
  it('puts matched goods away as SELLABLE and completes the receipt and ASN', async () => {
    const { app, controller, actor, warehouseId } = createSubject();
    const { receiptVersion } = await seedPutawayScenario(app);

    const result = await controller.confirmPutaway(
      actor,
      warehouseId,
      CANONICAL_IDS.ASN_ID,
      {
        operationKey: PUTAWAY_OPERATION_KEY,
        expectedReceiptVersion: receiptVersion,
        scannedBinCode: 'QR-BIN-A01-R02-S01',
      },
    );

    expect(result).toMatchObject({
      asnId: CANONICAL_IDS.ASN_ID,
      asnCode: 'ASN-2026-0800',
      receiptId: CANONICAL_IDS.RECEIPT_ID,
      receiptVersion: receiptVersion + 1,
      receiptStatus: 'COMPLETED',
      asnStatus: 'COMPLETED',
      binId: CANONICAL_IDS.BIN_STORAGE_ID,
      binCode: 'BIN-A01-R02-S01',
      putawayByUserId: CANONICAL_IDS.STAFF_USER_ID,
      putawayAt: CLOCK_NOW,
      sellerNotificationQueued: false,
    });
    expect(result.effects).toHaveLength(1);
    expect(result.effects[0]).toMatchObject({
      receivingRecordId: RECEIVING_RECORD_ID,
      lotId: LOT_ID,
      lotCode: 'LOT-SHIRT-202611',
      toBinId: CANONICAL_IDS.BIN_STORAGE_ID,
      toBinCode: 'BIN-A01-R02-S01',
      putawayQty: 800,
      stockState: 'SELLABLE',
    });

    const tasks = await app.persistence
      .collection(COLLECTIONS.PUTAWAY_TASKS)
      .findMany(() => true);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({
      receivingRecordId: RECEIVING_RECORD_ID,
      lotId: LOT_ID,
      fromBinId: null,
      toBinId: CANONICAL_IDS.BIN_STORAGE_ID,
      toBinCode: 'BIN-A01-R02-S01',
      qty: 800,
      confirmedQty: 800,
      status: 'COMPLETED',
      resultingStockState: 'SELLABLE',
      putawayByPlatformUserId: CANONICAL_IDS.STAFF_USER_ID,
      putawayAt: CLOCK_NOW,
      operationKey: PUTAWAY_OPERATION_KEY,
      version: 1,
    });
    expect(result.effects[0]?.putawayTaskId).toBe(tasks[0]?.id);

    const stocks = await app.persistence
      .collection(COLLECTIONS.INVENTORY_STOCKS)
      .findMany(() => true);
    expect(stocks).toHaveLength(1);
    expect(stocks[0]).toMatchObject({
      binId: CANONICAL_IDS.BIN_STORAGE_ID,
      lotId: LOT_ID,
      stockState: 'SELLABLE',
      onHandQty: 800,
      reservedQty: 0,
      version: 1,
      updatedAt: CLOCK_NOW,
    });
    expect(result.effects[0]?.stockId).toBe(stocks[0]?.id);

    const transactions = await app.persistence
      .collection(COLLECTIONS.INVENTORY_TRANSACTIONS)
      .findMany(() => true);
    expect(transactions).toHaveLength(1);
    expect(transactions[0]).toMatchObject({
      stockId: stocks[0]?.id,
      binId: CANONICAL_IDS.BIN_STORAGE_ID,
      lotId: LOT_ID,
      type: 'PUTAWAY',
      onHandDelta: 800,
      refType: 'putaway_task',
      refId: tasks[0]?.id,
      actorPlatformUserId: CANONICAL_IDS.STAFF_USER_ID,
      operationKey: PUTAWAY_OPERATION_KEY,
      createdAt: CLOCK_NOW,
    });

    const receipt = await app.persistence
      .collection(COLLECTIONS.INBOUND_RECEIPTS)
      .findById(CANONICAL_IDS.RECEIPT_ID);
    expect(receipt).toMatchObject({
      status: 'COMPLETED',
      version: receiptVersion + 1,
      completedAt: CLOCK_NOW,
      updatedAt: CLOCK_NOW,
    });

    const asn = await findAsn(app, CANONICAL_IDS.ASN_ID);
    expect(asn).toMatchObject({ status: 'COMPLETED', version: 2 });

    const bin = await app.persistence
      .collection(COLLECTIONS.BIN_LOCATIONS)
      .findById(CANONICAL_IDS.BIN_STORAGE_ID);
    expect(bin).toMatchObject({
      availableWeightG: 290_000,
      availableVolumeM3: '4.100000',
    });
  });

  it('puts damaged goods physically in the bin as QUARANTINE and keeps seller confirmation pending', async () => {
    const { app, controller, actor, warehouseId } = createSubject();
    const { receiptVersion } = await seedPutawayScenario(app, {
      receiptStatus: 'AWAITING_SELLER_CONFIRMATION',
      records: [
        makeReceivingRecord({
          qcState: 'QUARANTINED_DISCREPANCY',
          receivedQty: 800,
          acceptedQty: 750,
          quarantinedQty: 50,
        }),
      ],
    });

    const result = await controller.confirmPutaway(
      actor,
      warehouseId,
      CANONICAL_IDS.ASN_ID,
      {
        operationKey: PUTAWAY_OPERATION_KEY,
        expectedReceiptVersion: receiptVersion,
        scannedBinCode: 'BIN-A01-R02-S01',
      },
    );

    expect(result).toMatchObject({
      receiptStatus: 'AWAITING_SELLER_CONFIRMATION',
      asnStatus: 'DISCREPANCY_PENDING',
      sellerNotificationQueued: true,
      putawayAt: CLOCK_NOW,
    });
    expect(result.effects[0]).toMatchObject({
      stockState: 'QUARANTINE',
      putawayQty: 800,
      toBinId: CANONICAL_IDS.BIN_STORAGE_ID,
    });

    const tasks = await app.persistence
      .collection(COLLECTIONS.PUTAWAY_TASKS)
      .findMany(() => true);
    expect(tasks[0]).toMatchObject({
      status: 'COMPLETED',
      resultingStockState: 'QUARANTINE',
      toBinId: CANONICAL_IDS.BIN_STORAGE_ID,
      qty: 800,
    });

    const stocks = await app.persistence
      .collection(COLLECTIONS.INVENTORY_STOCKS)
      .findMany(() => true);
    expect(stocks[0]).toMatchObject({
      stockState: 'QUARANTINE',
      onHandQty: 800,
      binId: CANONICAL_IDS.BIN_STORAGE_ID,
    });

    const receipt = await app.persistence
      .collection(COLLECTIONS.INBOUND_RECEIPTS)
      .findById(CANONICAL_IDS.RECEIPT_ID);
    expect(receipt).toMatchObject({
      status: 'AWAITING_SELLER_CONFIRMATION',
      version: receiptVersion + 1,
      completedAt: null,
    });

    const asn = await findAsn(app, CANONICAL_IDS.ASN_ID);
    expect(asn).toMatchObject({ status: 'DISCREPANCY_PENDING', version: 2 });
  });

  it('rejects with INBOUND.BIN_CAPACITY_EXCEEDED and writes nothing when the bin is too small', async () => {
    const { app, controller, actor, warehouseId } = createSubject();
    const { receiptVersion } = await seedPutawayScenario(app, {
      binAvailableWeightG: 1_000,
    });

    await expect(
      controller.confirmPutaway(actor, warehouseId, CANONICAL_IDS.ASN_ID, {
        operationKey: PUTAWAY_OPERATION_KEY,
        expectedReceiptVersion: receiptVersion,
        scannedBinCode: 'QR-BIN-A01-R02-S01',
      }),
    ).rejects.toMatchObject({
      statusCode: 422,
      code: 'INBOUND.BIN_CAPACITY_EXCEEDED',
      details: {
        requestedWeightG: 160_000,
        shortWeightG: 159_000,
      },
    });

    expect(await countPutawayWrites(app)).toEqual({
      tasks: 0,
      stocks: 0,
      transactions: 0,
    });

    const receipt = await app.persistence
      .collection(COLLECTIONS.INBOUND_RECEIPTS)
      .findById(CANONICAL_IDS.RECEIPT_ID);
    expect(receipt).toMatchObject({
      status: 'COUNTED',
      version: receiptVersion,
    });

    const asn = await findAsn(app, CANONICAL_IDS.ASN_ID);
    expect(asn).toMatchObject({ status: 'SUBMITTED', version: 1 });
  });

  it('rejects with INBOUND.VERSION_CONFLICT when the expected receipt version is stale', async () => {
    const { app, controller, actor, warehouseId } = createSubject();
    const { receiptVersion } = await seedPutawayScenario(app);

    await expect(
      controller.confirmPutaway(actor, warehouseId, CANONICAL_IDS.ASN_ID, {
        operationKey: PUTAWAY_OPERATION_KEY,
        expectedReceiptVersion: receiptVersion + 1,
        scannedBinCode: 'QR-BIN-A01-R02-S01',
      }),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'INBOUND.VERSION_CONFLICT',
    });

    expect(await countPutawayWrites(app)).toEqual({
      tasks: 0,
      stocks: 0,
      transactions: 0,
    });

    const receipt = await app.persistence
      .collection(COLLECTIONS.INBOUND_RECEIPTS)
      .findById(CANONICAL_IDS.RECEIPT_ID);
    expect(receipt?.version).toBe(receiptVersion);
  });

  it('rejects with INBOUND.COUNT_REQUIRED when the receipt has no receiving records', async () => {
    const { app, controller, actor, warehouseId } = createSubject();
    const { receiptVersion } = await seedPutawayScenario(app, { records: [] });

    await expect(
      controller.confirmPutaway(actor, warehouseId, CANONICAL_IDS.ASN_ID, {
        operationKey: PUTAWAY_OPERATION_KEY,
        expectedReceiptVersion: receiptVersion,
        scannedBinCode: 'QR-BIN-A01-R02-S01',
      }),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'INBOUND.COUNT_REQUIRED',
    });

    expect(await countPutawayWrites(app)).toEqual({
      tasks: 0,
      stocks: 0,
      transactions: 0,
    });
  });

  it('rejects with INBOUND.RECEIPT_STATE_INVALID when QC is still pending', async () => {
    const { app, controller, actor, warehouseId } = createSubject();
    const { receiptVersion } = await seedPutawayScenario(app, {
      records: [
        makeReceivingRecord({
          qcState: 'PENDING',
          receivedQty: 800,
          acceptedQty: 0,
          quarantinedQty: 0,
        }),
      ],
    });

    await expect(
      controller.confirmPutaway(actor, warehouseId, CANONICAL_IDS.ASN_ID, {
        operationKey: PUTAWAY_OPERATION_KEY,
        expectedReceiptVersion: receiptVersion,
        scannedBinCode: 'QR-BIN-A01-R02-S01',
      }),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'INBOUND.RECEIPT_STATE_INVALID',
    });

    expect((await countPutawayWrites(app)).tasks).toBe(0);
  });

  it('rejects with INBOUND.PUTAWAY_ALREADY_COMPLETED when the receipt is completed', async () => {
    const { app, controller, actor, warehouseId } = createSubject();
    const { receiptId, receiptVersion } = await seedPutawayScenario(app);
    await app.persistence
      .collection(COLLECTIONS.INBOUND_RECEIPTS)
      .update(receiptId, (receipt) => ({ ...receipt, status: 'COMPLETED' }));

    await expect(
      controller.confirmPutaway(actor, warehouseId, CANONICAL_IDS.ASN_ID, {
        operationKey: PUTAWAY_OPERATION_KEY,
        expectedReceiptVersion: receiptVersion,
        scannedBinCode: 'QR-BIN-A01-R02-S01',
      }),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'INBOUND.PUTAWAY_ALREADY_COMPLETED',
    });

    expect((await countPutawayWrites(app)).tasks).toBe(0);
  });

  it('replays the same operationKey without re-writing tasks, stocks or the receipt version', async () => {
    const { app, controller, actor, warehouseId } = createSubject();
    const { receiptVersion } = await seedPutawayScenario(app);
    const input = {
      operationKey: PUTAWAY_OPERATION_KEY,
      expectedReceiptVersion: receiptVersion,
      scannedBinCode: 'QR-BIN-A01-R02-S01',
    };

    const first = await controller.confirmPutaway(
      actor,
      warehouseId,
      CANONICAL_IDS.ASN_ID,
      input,
    );
    const second = await controller.confirmPutaway(
      actor,
      warehouseId,
      CANONICAL_IDS.ASN_ID,
      input,
    );

    expect(second).toEqual(first);
    expect(await countPutawayWrites(app)).toEqual({
      tasks: 1,
      stocks: 1,
      transactions: 1,
    });

    const tasks = await app.persistence
      .collection(COLLECTIONS.PUTAWAY_TASKS)
      .findMany(() => true);
    expect(second.effects[0]?.putawayTaskId).toBe(tasks[0]?.id);

    const receipt = await app.persistence
      .collection(COLLECTIONS.INBOUND_RECEIPTS)
      .findById(CANONICAL_IDS.RECEIPT_ID);
    expect(receipt?.version).toBe(receiptVersion + 1);

    const bin = await app.persistence
      .collection(COLLECTIONS.BIN_LOCATIONS)
      .findById(CANONICAL_IDS.BIN_STORAGE_ID);
    expect(bin?.availableWeightG).toBe(290_000);
  });

  it('rejects with INBOUND.IDEMPOTENCY_CONFLICT when the operationKey belongs to another receipt', async () => {
    const { app, controller, actor, warehouseId } = createSubject();
    const { receiptVersion } = await seedPutawayScenario(app);
    const foreignTask: PutawayTaskDoc = {
      id: '00000910-0000-4000-8000-000000000001',
      tenantId: CANONICAL_IDS.TENANT_ID,
      warehouseId: CANONICAL_IDS.WAREHOUSE_ID,
      receivingRecordId: UNKNOWN_RECEIVING_RECORD_ID,
      lotId: LOT_ID,
      fromBinId: null,
      toBinId: CANONICAL_IDS.BIN_STORAGE_ID,
      toBinCode: 'BIN-A01-R02-S01',
      qty: 800,
      confirmedQty: 800,
      status: 'COMPLETED',
      resultingStockState: 'SELLABLE',
      putawayByPlatformUserId: CANONICAL_IDS.STAFF_USER_ID,
      putawayAt: CLOCK_NOW,
      operationKey: PUTAWAY_OPERATION_KEY,
      version: 1,
    };
    await app.persistence
      .collection(COLLECTIONS.PUTAWAY_TASKS)
      .insert(foreignTask);

    await expect(
      controller.confirmPutaway(actor, warehouseId, CANONICAL_IDS.ASN_ID, {
        operationKey: PUTAWAY_OPERATION_KEY,
        expectedReceiptVersion: receiptVersion,
        scannedBinCode: 'QR-BIN-A01-R02-S01',
      }),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'INBOUND.IDEMPOTENCY_CONFLICT',
    });
  });

  it('rejects with INBOUND.FORBIDDEN_WAREHOUSE_SCOPE for another warehouse', async () => {
    const { app, controller, warehouseId } = createSubject();
    const { receiptVersion } = await seedPutawayScenario(app);
    const otherWarehouseActor = makeCanonicalActor({
      assignedWarehouseIds: [CANONICAL_IDS.OTHER_WAREHOUSE_ID],
    });

    await expect(
      controller.confirmPutaway(
        otherWarehouseActor,
        warehouseId,
        CANONICAL_IDS.ASN_ID,
        {
          operationKey: REJECTED_OPERATION_KEY,
          expectedReceiptVersion: receiptVersion,
          scannedBinCode: 'QR-BIN-A01-R02-S01',
        },
      ),
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'INBOUND.FORBIDDEN_WAREHOUSE_SCOPE',
    });

    expect((await countPutawayWrites(app)).tasks).toBe(0);
  });
});

describe('C06 route precedence', () => {
  it('declares the static bin lookup route before the dynamic putaway route', () => {
    const staticRoutes = C06_ROUTES.filter(
      (route) => route.routeKind === 'STATIC',
    );
    const dynamicRoutes = C06_ROUTES.filter(
      (route) => route.routeKind === 'DYNAMIC',
    );

    expect(staticRoutes.map((route) => route.path)).toEqual(['/bins/lookup']);
    expect(dynamicRoutes.map((route) => route.path)).toEqual([
      '/asns/:asnId/confirm-putaway',
    ]);
    const staticIndex = C06_ROUTES.findIndex(
      (route) => route.path === '/bins/lookup',
    );
    const dynamicIndex = C06_ROUTES.findIndex((route) =>
      route.path.includes(':asnId'),
    );
    expect(staticIndex).toBeGreaterThanOrEqual(0);
    expect(staticIndex).toBeLessThan(dynamicIndex);
  });
});
