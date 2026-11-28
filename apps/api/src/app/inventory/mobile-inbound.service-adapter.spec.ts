import { type AuthPrincipal } from '@orca/iam';
import {
  type AsnArrivalService,
  type AsnService,
  type AsnSummary,
  type PutawayBinOverrideService,
  type PutawayConfirmationService,
  type PutawayPlanningQueue,
  type ReceiptCountService,
  type ReceiptDiscrepancyService,
  type ReceiptEvidenceService,
  type ReceiptInspectionService,
  type ReceiptReviewService,
  type ReceiptStockService,
} from '@orca/inventory';
import { type PrismaService } from '@orca/db';

import { MobileInboundServiceAdapter } from './mobile-inbound.service-adapter';

const WAREHOUSE_ID = '00000400-0000-4000-8000-000000000001';
const ASN_ID = '00000500-0000-4000-8000-000000000001';
const RECEIPT_ID = '00000520-0000-4000-8000-000000000001';
const STAFF_ID = '00000200-0000-4000-8000-000000000011';
const LINE_ID = '00000510-0000-4000-8000-000000000001';
const RECORD_ID = '00000560-0000-4000-8000-000000000001';
const BIN_ID = '00000420-0000-4000-8000-000000000001';
const TASK_ID = '00000570-0000-4000-8000-000000000001';

const principal: AuthPrincipal = {
  userId: STAFF_ID,
  tenantId: null,
  actorScope: 'PLATFORM',
  email: 'staff@orca.local',
  fullName: 'Warehouse Staff',
  phone: null,
  avatarUrl: null,
  roles: ['WAREHOUSE_STAFF'],
  permissions: [],
  warehouseIds: [WAREHOUSE_ID],
  sessionId: '99999999-9999-4999-8999-999999999999',
};

function adapterWith(
  version: number,
  taskStatus: 'OPEN' | 'ASSIGNED' | 'COMPLETED' | 'MISSING',
  options: {
    taskBinId?: string;
    assignedToPlatformUserId?: string;
    waitingReason?: 'PLANNING' | 'STOCK_REQUIRED' | 'CAPACITY_REQUIRED';
    planRequest?: PutawayPlanningQueue['request'];
    overrideMobileDestination?: PutawayBinOverrideService['overrideMobileDestination'];
    presign?: ReceiptEvidenceService['presign'];
    assertLabelsVerified?: PutawayConfirmationService['assertLabelsVerified'];
    receiptStatus?: 'RECEIVING' | 'APPROVED';
    countedLines?: readonly boolean[];
    trackLot?: boolean;
  } = {},
): MobileInboundServiceAdapter {
  const asn = {
    id: ASN_ID,
    tenantId: '00000100-0000-4000-8000-000000000001',
    warehouseId: WAREHOUSE_ID,
    asnCode: 'ASN-2026-0800',
    externalReference: null,
    status: 'READY_FOR_PUTAWAY',
    expectedArrivalAt: null,
    arrivedAt: null,
    submittedAt: null,
    cartonLabelRefs: [],
    cartonCount: 1,
    cancellationReason: null,
    cancelledAt: null,
    receiptIds: [RECEIPT_ID],
    discrepancyIds: [],
    createdByUserId: STAFF_ID,
    version: 3,
    createdAt: new Date(),
    updatedAt: new Date(),
    lines: [],
  } as unknown as AsnSummary;

  const workspace = {
    receiptId: RECEIPT_ID,
    version,
    receivingRound: 1,
    lastReview: null,
    status: options.receiptStatus ?? 'APPROVED',
    asnId: ASN_ID,
    asnCode: 'ASN-2026-0800',
    cartonCount: 1,
    asnStatus: 'READY_FOR_PUTAWAY',
    lines: (options.countedLines ?? [true]).map((counted, index) => ({
      id: index === 0 ? LINE_ID : `line-${index + 1}`,
      lineNo: index + 1,
      sku: 'SKU-SHIRT-800',
      productName: 'Áo thun',
      declaredQty: 800,
      trackLot: index === 0 && (options.trackLot ?? true),
      manufactureRequired: false,
      trackExpiry: false,
      shelfLifeDays: null,
      minInboundShelfLifePct: 50,
      count: counted ? { lots: [{ recordId: RECORD_ID }] } : null,
    })),
  };

  const task = {
    id: TASK_ID,
    version: 1,
    status: taskStatus,
    qty: 800,
    confirmedQty: taskStatus === 'COMPLETED' ? 800 : 0,
    lotId: '00000550-0000-4000-8000-000000000001',
    fromBinId: '00000420-0000-4000-8000-000000000002',
    toBinId: options.taskBinId ?? BIN_ID,
    receivingRecordId: RECORD_ID,
    assignedToPlatformUserId: options.assignedToPlatformUserId ?? null,
    updatedAt: new Date(),
    orcaFromBin: { code: 'RCV-01', barcode: 'QR-RCV-01' },
    orcaToBin: { code: 'BIN-A-01-02', barcode: 'QR-BIN-A-01-02' },
    orcaLot: {
      lotCode: 'LOT-SHIRT-202611',
      orcaProduct: { sku: 'SKU-SHIRT-800' },
    },
  };

  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    inboundReceipt: {
      findUnique: jest.fn().mockResolvedValue({ startedAt: new Date() }),
    },
    tenant: { findUnique: jest.fn().mockResolvedValue({ name: 'Seller' }) },
    binLocation: {
      findFirst: jest.fn().mockResolvedValue({
        id: BIN_ID,
        code: 'BIN-A-01-02',
        barcode: 'QR-BIN-A-01-02',
      }),
    },
    receivingRecord: {
      findMany: jest
        .fn()
        .mockResolvedValue([
          { id: RECORD_ID, acceptedQty: 800, quarantinedQty: 0 },
        ]),
    },
    putawayTask: {
      findFirst: jest.fn().mockResolvedValue(task),
      findMany: jest
        .fn()
        .mockResolvedValue(taskStatus === 'MISSING' ? [] : [task]),
    },
    receiptEvidence: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ objectKey: 'evidence/video.mp4' }),
    },
  };

  const db = {
    withOrcaActor: jest.fn(
      async (
        _context: unknown,
        operation: (transaction: unknown) => Promise<unknown>,
      ): Promise<unknown> => operation(tx),
    ),
  } as unknown as PrismaService;

  return new MobileInboundServiceAdapter(
    { get: jest.fn().mockResolvedValue(asn) } as unknown as AsnService,
    {} as unknown as AsnArrivalService,
    {
      get: jest.fn().mockResolvedValue(workspace),
    } as unknown as ReceiptCountService,
    {} as unknown as ReceiptInspectionService,
    {} as unknown as ReceiptDiscrepancyService,
    {} as unknown as ReceiptReviewService,
    {} as unknown as ReceiptStockService,
    { request: options.planRequest } as unknown as PutawayPlanningQueue,
    {
      assertLabelsVerified:
        options.assertLabelsVerified ?? jest.fn().mockResolvedValue(undefined),
      waitingForAsn: jest
        .fn()
        .mockResolvedValue(
          options.waitingReason
            ? [{ receivingRecordId: RECORD_ID, reason: options.waitingReason }]
            : [],
        ),
    } as unknown as PutawayConfirmationService,
    {
      overrideMobileDestination: options.overrideMobileDestination,
    } as unknown as PutawayBinOverrideService,
    { presign: options.presign } as unknown as ReceiptEvidenceService,
    db,
  );
}

describe('MobileInboundServiceAdapter.presignEvidence', () => {
  it('returns the exact headers required to upload the video', async () => {
    const headers = {
      'Content-Type': 'video/mp4',
      'x-amz-checksum-sha256': Buffer.alloc(32, 0xab).toString('base64'),
    };
    const upload = {
      method: 'PUT',
      uploadUrl: 'https://uploads.example.test/evidence/video.mp4',
      expiresInSeconds: 900,
      headers,
    };
    const presign = jest.fn().mockResolvedValue({
      evidence: { id: 'evidence-id' },
      upload,
    });
    const adapter = adapterWith(2, 'OPEN', { presign });

    await expect(
      adapter.presignEvidence(principal, WAREHOUSE_ID, ASN_ID, {
        operationKey: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        contentType: 'video/mp4',
        fileSizeBytes: 1024,
        sha256: 'ab'.repeat(32),
      }),
    ).resolves.toEqual({
      ...upload,
      evidenceId: 'evidence-id',
      objectKey: 'evidence/video.mp4',
    });
  });
});

describe('MobileInboundServiceAdapter.startInspection', () => {
  it.each([
    [true, [true], 'COUNTED'],
    [true, [false], 'RECEIVING'],
    [false, [true], 'RECEIVING'],
    [true, [true, false], 'RECEIVING'],
    [true, [true, true], 'COUNTED'],
  ] as const)(
    'resumes the counted tracked ASN at warehouse review (%s, %s)',
    async (trackLot, countedLines, status) => {
      const adapter = adapterWith(2, 'OPEN', {
        receiptStatus: 'RECEIVING',
        countedLines,
        trackLot,
      });
      await expect(
        adapter.startInspection(principal, WAREHOUSE_ID, ASN_ID, 3),
      ).resolves.toMatchObject({
        status,
        receiptVersion: 2,
        receivingRound: 1,
      });
    },
  );
});

describe('MobileInboundServiceAdapter.confirmPutaway version guard', () => {
  it('rejects a non-positive expectedReceiptVersion before touching services', async () => {
    const adapter = adapterWith(2, 'OPEN');

    await expect(
      adapter.confirmPutaway(principal, WAREHOUSE_ID, ASN_ID, {
        operationKey: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        expectedReceiptVersion: 0,
        scannedBinCode: 'QR-BIN-A-01-02',
      }),
    ).rejects.toMatchObject({
      code: 'INBOUND.MOBILE_INVALID_INPUT',
      category: 'VALIDATION',
    });
  });

  it('rejects a stale version while a pending task exists', async () => {
    const adapter = adapterWith(2, 'OPEN');

    await expect(
      adapter.confirmPutaway(principal, WAREHOUSE_ID, ASN_ID, {
        operationKey: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        expectedReceiptVersion: 1,
        scannedBinCode: 'QR-BIN-A-01-02',
      }),
    ).rejects.toMatchObject({
      code: 'INBOUND.VERSION_CONFLICT',
      category: 'CONFLICT',
    });
  });

  it('rejects putaway before any bin override when labels are unverified at the scanned shelf', async () => {
    const labelsRequired = new Error(
      'Manager must verify labels for the scanned shelf',
    );
    const assertLabelsVerified = jest.fn().mockRejectedValue(labelsRequired);
    const overrideMobileDestination = jest.fn();
    const adapter = adapterWith(2, 'OPEN', {
      taskBinId: '00000420-0000-4000-8000-000000000003',
      assertLabelsVerified,
      overrideMobileDestination,
    });

    await expect(
      adapter.confirmPutaway(principal, WAREHOUSE_ID, ASN_ID, {
        operationKey: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        expectedReceiptVersion: 2,
        scannedBinCode: 'QR-BIN-A-01-02',
      }),
    ).rejects.toBe(labelsRequired);
    expect(assertLabelsVerified).toHaveBeenCalledWith(
      [TASK_ID],
      BIN_ID,
      expect.objectContaining({
        platformUserId: STAFF_ID,
        warehouseId: WAREHOUSE_ID,
        action: 'inventory.update',
      }),
    );
    expect(overrideMobileDestination).not.toHaveBeenCalled();
  });

  it('uses the Staff destination operation when the scanned bin differs', async () => {
    const denied = new Error('Fixture destination unavailable');
    const overrideMobileDestination = jest.fn().mockRejectedValue(denied);
    const adapter = adapterWith(2, 'OPEN', {
      taskBinId: '00000420-0000-4000-8000-000000000003',
      overrideMobileDestination,
    });

    await expect(
      adapter.confirmPutaway(principal, WAREHOUSE_ID, ASN_ID, {
        operationKey: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        expectedReceiptVersion: 2,
        scannedBinCode: 'QR-BIN-A-01-02',
      }),
    ).rejects.toBe(denied);
    expect(overrideMobileDestination).toHaveBeenCalledWith(
      TASK_ID,
      expect.objectContaining({ expectedVersion: 1, toBinId: BIN_ID }),
      expect.objectContaining({
        actorScope: 'PLATFORM',
        platformUserId: STAFF_ID,
        warehouseId: WAREHOUSE_ID,
        action: 'putaway.update',
      }),
    );
  });
});

describe('MobileInboundServiceAdapter.preparePutaway', () => {
  it('returns WAITING after requesting only the eligible record with persisted IDs', async () => {
    const planRequest = jest.fn().mockResolvedValue('PLANNING');
    const adapter = adapterWith(5, 'MISSING', {
      waitingReason: 'PLANNING',
      planRequest,
    });
    await expect(
      adapter.preparePutaway(principal, WAREHOUSE_ID, ASN_ID, false),
    ).resolves.toEqual({
      asnId: ASN_ID,
      receiptId: RECEIPT_ID,
      receiptVersion: 5,
      status: 'WAITING',
      reason: 'PLANNING',
    });
    expect(planRequest).toHaveBeenCalledWith(
      {
        receivingRecordId: RECORD_ID,
        tenantId: '00000100-0000-4000-8000-000000000001',
      },
      false,
    );
  });

  it.each(['STOCK_REQUIRED', 'CAPACITY_REQUIRED'] as const)(
    'blocks on %s without requesting a task',
    async (waitingReason) => {
      const planRequest = jest.fn();
      const adapter = adapterWith(5, 'MISSING', { waitingReason, planRequest });
      await expect(
        adapter.preparePutaway(principal, WAREHOUSE_ID, ASN_ID, false),
      ).resolves.toMatchObject({
        status: 'BLOCKED',
        reason: waitingReason,
      });
      expect(planRequest).not.toHaveBeenCalled();
    },
  );

  it('blocks when another staff member owns the recorded task', async () => {
    const planRequest = jest.fn();
    const adapter = adapterWith(8, 'ASSIGNED', {
      planRequest,
      assignedToPlatformUserId: 'another-staff',
    });
    await expect(
      adapter.preparePutaway(principal, WAREHOUSE_ID, ASN_ID, false),
    ).resolves.toMatchObject({
      status: 'BLOCKED',
      reason: 'TASK_ASSIGNED_TO_OTHER',
    });
    expect(planRequest).not.toHaveBeenCalled();
  });

  it('returns READY only for persisted tasks, and makes no further job', async () => {
    const planRequest = jest.fn();
    const adapter = adapterWith(8, 'OPEN', { planRequest });
    await expect(
      adapter.preparePutaway(principal, WAREHOUSE_ID, ASN_ID, false),
    ).resolves.toMatchObject({
      status: 'READY',
      reason: null,
      receiptVersion: 8,
    });
    expect(planRequest).not.toHaveBeenCalled();
  });
});
