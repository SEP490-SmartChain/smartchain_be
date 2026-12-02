import { Prisma } from '@prisma/client';

import { PrismaService } from '@orca/db';

import {
  CANONICAL_IDS,
  makeCanonicalActor,
} from '../../src/lib/mobile-inbound/shared';
import {
  PrismaMobileInboundRepository,
  runWithMobileInboundPrismaScope,
} from '../../src/lib/mobile-inbound/runtime/prisma-mobile-inbound.repository';

const WAREHOUSE_ID = CANONICAL_IDS.WAREHOUSE_ID;
const REQUEST_KEY = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

function fakeRepository(transaction: object): PrismaMobileInboundRepository {
  const prisma = {
    withOrcaContext: async (
      _context: unknown,
      operation: (tx: unknown) => Promise<unknown>,
    ): Promise<unknown> => operation(transaction),
  };
  return new PrismaMobileInboundRepository(prisma as unknown as PrismaService);
}

function scope() {
  return {
    warehouseId: WAREHOUSE_ID,
    actor: makeCanonicalActor(),
  };
}

describe('PrismaMobileInboundRepository', () => {
  it('rejects when no warehouse/actor scope was established', async () => {
    const repository = fakeRepository({});

    await expect(
      repository.findShipmentById(WAREHOUSE_ID, CANONICAL_IDS.ASN_ID),
    ).rejects.toMatchObject({
      code: 'INBOUND.PRISMA_SCOPE_MISSING',
      statusCode: 500,
    });
  });

  it('maps a Prisma shipment row, including DISCREPANCY -> DISCREPANCY_PENDING', async () => {
    const findMany = jest.fn().mockResolvedValue([
      {
        id: CANONICAL_IDS.ASN_ID,
        tenantId: CANONICAL_IDS.TENANT_ID,
        warehouseId: WAREHOUSE_ID,
        asnCode: 'ASN-2026-0800',
        externalReference: 'PO-SELLER-800',
        cartonLabelRefs: ['CTN-2026-0800-01'],
        cartonCount: 2,
        status: 'DISCREPANCY',
        expectedArrivalAt: null,
        arrivedAt: new Date('2026-11-15T10:00:00.000Z'),
        version: 3,
        createdAt: new Date('2026-11-14T08:00:00.000Z'),
        updatedAt: new Date('2026-11-15T10:00:00.000Z'),
        orcaTenant: { name: 'Shop Thời Trang Local Brand' },
      },
    ]);
    const repository = fakeRepository({
      inboundShipment: { findMany },
    });

    const result = await runWithMobileInboundPrismaScope(scope(), () =>
      repository.findShipmentByCode(WAREHOUSE_ID, 'PO-SELLER-800'),
    );

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ warehouseId: WAREHOUSE_ID }),
      }),
    );
    expect(result).toMatchObject({
      id: CANONICAL_IDS.ASN_ID,
      sellerName: 'Shop Thời Trang Local Brand',
      cartonLabelRefs: ['CTN-2026-0800-01'],
      status: 'DISCREPANCY_PENDING',
      version: 3,
    });
  });

  it('derives declaredQtySnapshot and varianceQty and restores the request key', async () => {
    const findMany = jest.fn().mockResolvedValue([
      {
        id: '00000560-0000-4000-8000-000000000001',
        tenantId: CANONICAL_IDS.TENANT_ID,
        warehouseId: WAREHOUSE_ID,
        receiptId: CANONICAL_IDS.RECEIPT_ID,
        inboundLineId: CANONICAL_IDS.LINE_1_ID,
        receivedQty: 750,
        operationKey: '11111111-1111-4111-8111-111111111111',
        requestOperationKey: REQUEST_KEY,
        payloadHash: 'a'.repeat(64),
        countedByPlatformUserId: CANONICAL_IDS.STAFF_USER_ID,
        countedAt: new Date('2026-11-15T10:00:00.000Z'),
        receiptVersion: 1,
        receivingRound: 1,
        inboundLine: { declaredQty: 800 },
      },
    ]);
    const repository = fakeRepository({
      receiptCount: { findMany },
    });

    const counts = await runWithMobileInboundPrismaScope(scope(), () =>
      repository.findReceiptCountsByRequestKey(REQUEST_KEY),
    );

    expect(counts).toHaveLength(1);
    expect(counts[0]).toMatchObject({
      declaredQtySnapshot: 800,
      receivedQty: 750,
      varianceQty: -50,
      operationKey: REQUEST_KEY,
    });
  });

  it('persists the request key separately from the per-line unique row key', async () => {
    const create = jest.fn().mockImplementation(({ data }) =>
      Promise.resolve({
        ...data,
        inboundLine: { declaredQty: 800 },
      }),
    );
    const repository = fakeRepository({
      receiptCount: { create },
    });

    await runWithMobileInboundPrismaScope(scope(), () =>
      repository.insertReceiptCount({
        id: '00000560-0000-4000-8000-000000000002',
        tenantId: CANONICAL_IDS.TENANT_ID,
        warehouseId: WAREHOUSE_ID,
        receiptId: CANONICAL_IDS.RECEIPT_ID,
        inboundLineId: CANONICAL_IDS.LINE_1_ID,
        declaredQtySnapshot: 800,
        receivedQty: 750,
        varianceQty: -50,
        operationKey: REQUEST_KEY,
        payloadHash: 'b'.repeat(64),
        countedByPlatformUserId: CANONICAL_IDS.STAFF_USER_ID,
        countedAt: '2026-11-15T10:00:00.000Z',
        receiptVersion: 1,
        receivingRound: 1,
      }),
    );

    const data = create.mock.calls[0]?.[0]?.data as
      | {
          operationKey: string;
          requestOperationKey: string;
          receivedQty: number;
        }
      | undefined;
    expect(data).toBeDefined();
    expect(data?.requestOperationKey).toBe(REQUEST_KEY);
    expect(data?.operationKey).not.toBe(REQUEST_KEY);
    expect(data?.operationKey).toMatch(/^[0-9a-f-]{36}$/);
    expect(data?.receivedQty).toBe(750);
  });

  it('splits the putaway task request key from the per-line unique row key', async () => {
    const create = jest.fn().mockImplementation(({ data }) =>
      Promise.resolve({
        ...data,
        requestOperationKey: data.requestOperationKey,
        orcaToBin: { code: 'BIN-A01-R02-S01' },
      }),
    );
    const repository = fakeRepository({
      putawayTask: { create },
    });

    await runWithMobileInboundPrismaScope(scope(), () =>
      repository.insertPutawayTask({
        id: '00000570-0000-4000-8000-000000000001',
        tenantId: CANONICAL_IDS.TENANT_ID,
        warehouseId: WAREHOUSE_ID,
        receivingRecordId: '00000540-0000-4000-8000-000000000001',
        lotId: '00000550-0000-4000-8000-000000000001',
        fromBinId: null,
        toBinId: CANONICAL_IDS.BIN_STORAGE_ID,
        toBinCode: 'BIN-A01-R02-S01',
        qty: 800,
        confirmedQty: 800,
        status: 'COMPLETED',
        resultingStockState: 'SELLABLE',
        putawayByPlatformUserId: CANONICAL_IDS.STAFF_USER_ID,
        putawayAt: '2026-11-15T10:00:00.000Z',
        operationKey: REQUEST_KEY,
        version: 1,
      }),
    );

    const data = create.mock.calls[0]?.[0]?.data as
      | {
          operationKey: string;
          requestOperationKey: string;
          confirmedQty: number;
        }
      | undefined;
    expect(data).toBeDefined();
    expect(data?.requestOperationKey).toBe(REQUEST_KEY);
    expect(data?.operationKey).not.toBe(REQUEST_KEY);
    expect(data?.operationKey).toMatch(/^[0-9a-f-]{36}$/);
    expect(data?.confirmedQty).toBe(800);
  });

  it('reads pending seller notifications through the SYSTEM outbox path', async () => {
    const findMany = jest.fn().mockResolvedValue([
      {
        id: '00000580-0000-4000-8000-000000000001',
        tenantId: CANONICAL_IDS.TENANT_ID,
        warehouseId: WAREHOUSE_ID,
        aggregateId: '00000540-0000-4000-8000-000000000001',
        type: 'inbound.discrepancy.seller_notified',
        payload: { declaredQty: 800, actualReceivedQty: 750, qty: 50 },
        createdAt: new Date('2026-11-15T10:00:00.000Z'),
        publishedAt: null,
      },
    ]);
    const withSystemJobContext = jest.fn(
      (
        _job: string,
        _action: string,
        operation: (tx: unknown) => Promise<unknown>,
      ): Promise<unknown> => operation({ outboxEvent: { findMany } }),
    );
    const repository = new PrismaMobileInboundRepository({
      withSystemJobContext,
    } as unknown as PrismaService);

    const rows = await repository.findPendingSellerNotifications(10);

    expect(withSystemJobContext).toHaveBeenCalledWith(
      'mobile_inbound_seller_notification',
      'mobile_inbound.read',
      expect.any(Function),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      eventType: 'inbound.discrepancy.seller_notified',
      aggregateId: '00000540-0000-4000-8000-000000000001',
      publishedAt: null,
    });
    expect(JSON.parse(rows[0]?.payloadJson ?? '{}')).toMatchObject({
      declaredQty: 800,
      actualReceivedQty: 750,
      qty: 50,
    });
  });

  it('uses scoped aggregate bin capacity for the mobile response', async () => {
    const binFindFirst = jest.fn().mockResolvedValue({
      id: CANONICAL_IDS.BIN_STORAGE_ID,
      warehouseId: WAREHOUSE_ID,
      zoneId: CANONICAL_IDS.ZONE_STORAGE_ID,
      code: 'BIN-A01-R02-S01',
      barcode: 'QR-BIN-A01-R02-S01',
      isActive: true,
      maxWeightG: 500_000n,
      maxVolumeM3: new Prisma.Decimal('5.000000'),
      orcaZone: { code: 'ZONE-A', zoneType: 'STORAGE' },
    });
    const queryRaw = jest
      .fn()
      .mockResolvedValue([{ weight: '340000', volume: '4.600001' }]);
    const repository = fakeRepository({
      binLocation: { findFirst: binFindFirst },
      $queryRaw: queryRaw,
    });

    const bin = await runWithMobileInboundPrismaScope(scope(), () =>
      repository.findBinByCode(WAREHOUSE_ID, 'QR-BIN-A01-R02-S01'),
    );

    expect(queryRaw).toHaveBeenCalledWith(
      expect.anything(),
      WAREHOUSE_ID,
      CANONICAL_IDS.BIN_STORAGE_ID,
    );
    expect(bin).toMatchObject({
      id: CANONICAL_IDS.BIN_STORAGE_ID,
      zoneCode: 'ZONE-A',
      availableWeightG: 340_000,
      availableVolumeM3: '4.600001',
    });
  });
});
