import 'reflect-metadata';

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
  type SubmitMobileCountDto,
} from '@orca/inventory';
import { type PrismaService } from '@orca/db';
import { ApplicationError } from '@orca/shared';

import { MobileInboundServiceAdapter } from './mobile-inbound.service-adapter';

const WAREHOUSE_ID = '00000400-0000-4000-8000-000000000001';
const ASN_ID = '00000500-0000-4000-8000-000000000001';
const RECEIPT_ID = '00000520-0000-4000-8000-000000000001';
const STAFF_ID = '00000200-0000-4000-8000-000000000011';
const LINE_ID = '00000510-0000-4000-8000-000000000001';
const RECORD_ID = '00000560-0000-4000-8000-000000000001';
const SECOND_LINE_ID = '00000510-0000-4000-8000-000000000002';
const SECOND_RECORD_ID = '00000560-0000-4000-8000-000000000002';
const BIN_ID = '00000420-0000-4000-8000-000000000001';
const TASK_ID = '00000570-0000-4000-8000-000000000001';
const VIDEO_ID = '00000580-0000-4000-8000-000000000001';
const COUNT_ID = '00000590-0000-4000-8000-000000000001';
const LOT_CODE = 'LO-A';
type Workspace = Awaited<ReturnType<ReceiptCountService['get']>>;
type WorkspaceCount = NonNullable<Workspace['lines'][number]['count']>;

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

function submitCountFixture(
  options: {
    declaredLotCode?: string | null;
    trackLot?: boolean;
    trackExpiry?: boolean;
    manufactureRequired?: boolean;
    verifiedVideo?: boolean;
    quarantinedQty?: number;
    lotStatus?: WorkspaceCount['lots'][number]['lotStatus'];
    untrackedLineStatus?: WorkspaceCount['lots'][number]['lotStatus'];
    nextRoundAfterCount?: boolean;
  } = {},
) {
  const tracked = options.trackLot ?? true;
  const lines = [
    { id: LINE_ID, trackLot: tracked, recordId: RECORD_ID },
    ...(options.untrackedLineStatus
      ? [{ id: SECOND_LINE_ID, trackLot: false, recordId: SECOND_RECORD_ID }]
      : []),
  ];
  const asn = {
    id: ASN_ID,
    tenantId: '00000100-0000-4000-8000-000000000001',
    warehouseId: WAREHOUSE_ID,
    lines: [
      {
        id: LINE_ID,
        declaredLotCode:
          options.declaredLotCode === undefined
            ? LOT_CODE
            : options.declaredLotCode,
      },
    ],
  };
  type CountOptions = Parameters<ReceiptCountService['record']>[1];
  const savedCounts = new Map<string, WorkspaceCount>();
  const savedIntents = new Map<string, string>();
  let currentRound = 1;
  let status: Workspace['status'] = 'RECEIVING';
  let version = 2;
  const reviewedAt = new Date('2026-11-29T10:00:00.000Z');
  let review: {
    receiptId: string;
    receivingRound: number;
    reviewedAt: Date;
    reviewedByPlatformUserId: string;
    decision: string;
    reason: string;
  } | null = null;
  const posted = new Set<string>();

  const getWorkspace = jest.fn(() => ({
    receiptId: RECEIPT_ID,
    version,
    receivingRound: currentRound,
    status,
    lines: lines.map((line) => ({
      id: line.id,
      sku: 'SKU',
      productName: 'Product',
      declaredQty: 50,
      trackLot: line.trackLot,
      trackExpiry: options.trackExpiry ?? false,
      manufactureRequired: options.manufactureRequired ?? false,
      count: savedCounts.get(line.id) ?? null,
    })),
  }));
  const record = jest.fn(async (_asnId: string, input: CountOptions) => {
    const line = lines.find(({ id }) => id === input.inboundLineId);
    if (!line) throw new Error('Unexpected fixture count line');
    const intent = JSON.stringify([
      input.operationKey,
      input.inboundLineId,
      input.receivedQty,
      input.lots,
    ]);
    const prior = savedCounts.get(line.id);
    if (prior) {
      if (intent !== savedIntents.get(line.id))
        throw new ApplicationError({
          category: 'CONFLICT',
          code: 'INBOUND.COUNT_KEY_CONFLICT',
          message: 'Count intent changed',
        });
      return prior;
    }
    version++;
    savedIntents.set(line.id, intent);
    const physicalLots =
      line.trackLot || input.receivedQty === 0
        ? input.lots
        : [{ receivedQty: input.receivedQty }];
    const savedCount: WorkspaceCount = {
      id: line.id === LINE_ID ? COUNT_ID : 'second-count',
      receiptId: RECEIPT_ID,
      inboundLineId: line.id,
      receivedQty: input.receivedQty,
      receiptVersion: version,
      countedAt: reviewedAt,
      lots: physicalLots.map((lot, idx) => ({
        recordId: idx === 0 ? line.recordId : `${line.recordId}-${idx}`,
        lotId: idx === 0 ? 'lot-id' : `lot-id-${idx}`,
        lotCode: lot.lotCode?.trim() || 'RCV-created',
        lotCodeSource: lot.lotCode?.trim() ? 'PACKAGING' : 'RECEIVING',
        receivedQty: lot.receivedQty,
        quarantinedQty: options.quarantinedQty ?? 0,
        qcState: 'PENDING',
        manufacturedOn: null,
        expiresOn: null,
        lotStatus:
          (line.id === LINE_ID
            ? options.lotStatus
            : options.untrackedLineStatus) ?? 'SELLABLE',
      })),
    };
    savedCounts.set(line.id, savedCount);
    if (options.nextRoundAfterCount) currentRound++;
    return savedCount;
  });
  const inspections = new Set<string>();
  const propose = jest.fn(
    async (
      ...[, , command]: Parameters<ReceiptInspectionService['propose']>
    ) => {
      if (inspections.has(command.operationKey)) return;
      inspections.add(command.operationKey);
      version++;
    },
  );
  async function approve(
    ...[, command]: Parameters<ReceiptReviewService['decide']>
  ) {
    if (review) return;
    version++;
    status = 'APPROVED';
    review = {
      receiptId: RECEIPT_ID,
      receivingRound: currentRound,
      reviewedAt,
      reviewedByPlatformUserId: STAFF_ID,
      decision: command.decision,
      reason: command.reason,
    };
  }
  const decide = jest.fn(approve);
  const finalize = jest.fn(approve);
  const post = jest.fn(
    async (...[, recordId]: Parameters<ReceiptStockService['post']>) => {
      posted.add(recordId);
    },
  );
  const findVideo = jest
    .fn()
    .mockResolvedValue(
      (options.verifiedVideo ?? true) ? { id: VIDEO_ID } : null,
    );
  const findReview = jest.fn(() => review);
  const countOwned = jest.fn(() => savedCounts.size);
  const reviewState = jest.fn().mockResolvedValue({
    ready: true,
    canApprove: true,
    inspectionIds: ['inspection-id'],
    discrepancyIds: [],
  });
  const reportDiscrepancy = jest.fn(async () => {
    version++;
    return { id: 'discrepancy-id' };
  });
  const tx = {
    receiptReview: { findFirst: findReview },
    receiptEvidence: { findFirst: findVideo },
    receiptCount: { count: countOwned },
    tenant: {
      findUnique: jest.fn().mockResolvedValue({ name: 'Seller Test' }),
    },
    outboxEvent: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },
  };
  const adapter = new MobileInboundServiceAdapter(
    { get: jest.fn().mockResolvedValue(asn) } as unknown as AsnService,
    {} as AsnArrivalService,
    { get: getWorkspace, record } as unknown as ReceiptCountService,
    { propose } as unknown as ReceiptInspectionService,
    { report: reportDiscrepancy } as unknown as ReceiptDiscrepancyService,
    {
      get: reviewState,
      decide,
      finalize,
    } as unknown as ReceiptReviewService,
    {
      get: jest.fn((_asnId: string, recordId: string) => ({
        canPost: !posted.has(recordId),
        acceptedQty: 50,
        quarantinedQty: 0,
        receiptVersion: version,
        bins: [{ id: BIN_ID, zoneType: 'RECEIVING', primaryBlocker: null }],
      })),
      post,
    } as unknown as ReceiptStockService,
    {} as PutawayPlanningQueue,
    {} as PutawayConfirmationService,
    {} as PutawayBinOverrideService,
    {} as ReceiptEvidenceService,
    {
      withOrcaActor: jest.fn(
        async (_context: unknown, action: (db: typeof tx) => unknown) =>
          action(tx),
      ),
    } as unknown as PrismaService,
  );

  const input: SubmitMobileCountDto = {
    operationKey: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    expectedReceiptVersion: 2,
    videoEvidenceId: VIDEO_ID,
    outcome: 'MATCHED',
    lines: lines.map((line) => ({
      inboundLineId: line.id,
      actualReceivedQty: 50,
      lots: line.trackLot ? [{ lotCode: LOT_CODE, receivedQty: 50 }] : [],
    })),
  };
  return {
    input,
    record,
    propose,
    decide,
    finalize,
    post,
    findVideo,
    findReview,
    countOwned,
    reviewState,
    submit: (payload = input) =>
      adapter.submitCount(principal, WAREHOUSE_ID, ASN_ID, payload),
    persistedReview: () => review,
  };
}

describe('MobileInboundServiceAdapter.submitCount', () => {
  it('finalizes the 50 counted units under Staff when the physical lot matches the declared lot', async () => {
    const fixture = submitCountFixture({ declaredLotCode: ` ${LOT_CODE} ` });

    const result = await fixture.submit();

    expect(result.requiresWarehouseReview).not.toBe(true);
    expect(result.lines).toMatchObject([
      { receivedQty: 50, varianceQty: 0, receivingRecordId: RECORD_ID },
    ]);
    expect(fixture.propose).toHaveBeenCalledWith(
      ASN_ID,
      RECORD_ID,
      expect.objectContaining({ acceptedQty: 50, quarantinedQty: 0 }),
      expect.objectContaining({ warehouseId: WAREHOUSE_ID }),
    );
    expect(fixture.finalize).toHaveBeenCalledWith(
      ASN_ID,
      expect.objectContaining({ decision: 'APPROVE' }),
      expect.objectContaining({
        warehouseId: WAREHOUSE_ID,
        action: 'asn_review.update',
      }),
    );
    expect(fixture.post).toHaveBeenCalledTimes(1);
    expect(fixture.findVideo).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          receiptId: RECEIPT_ID,
          receivingRound: 1,
          contentType: { in: ['video/mp4', 'video/webm'] },
        }),
      }),
    );
  });

  it('finalizes under Staff when no lot code was declared and ORCA generates one eligible lot', async () => {
    const fixture = submitCountFixture({ declaredLotCode: null });

    const result = await fixture.submit({
      ...fixture.input,
      lines: [
        {
          inboundLineId: LINE_ID,
          actualReceivedQty: 50,
          lots: [{ receivedQty: 50 }],
        },
      ],
    });

    expect(result.requiresWarehouseReview).not.toBe(true);
    expect(fixture.propose).toHaveBeenCalledTimes(1);
    expect(fixture.finalize).toHaveBeenCalledWith(
      ASN_ID,
      expect.objectContaining({ decision: 'APPROVE' }),
      expect.objectContaining({
        warehouseId: WAREHOUSE_ID,
        action: 'asn_review.update',
      }),
    );
    expect(fixture.post).toHaveBeenCalledTimes(1);
  });

  it('finalizes under Staff when no lot code was declared and Staff scans one packaging lot', async () => {
    const fixture = submitCountFixture({ declaredLotCode: null });

    const result = await fixture.submit();

    expect(result.requiresWarehouseReview).not.toBe(true);
    expect(fixture.finalize).toHaveBeenCalledTimes(1);
    expect(fixture.post).toHaveBeenCalledTimes(1);
  });

  it.each([
    { declaredLotCode: 'LO-OTHER' },
    { trackExpiry: true },
    { manufactureRequired: true },
  ] as const)(
    'finalizes under Staff directly to putaway for eligible sellable tracked receipt %j',
    async (options) => {
      const fixture = submitCountFixture(options);

      await expect(fixture.submit()).resolves.not.toMatchObject({
        requiresWarehouseReview: true,
      });
      expect(fixture.propose).toHaveBeenCalledTimes(1);
      expect(fixture.finalize).toHaveBeenCalledTimes(1);
      expect(fixture.post).toHaveBeenCalledTimes(1);
    },
  );

  it.each([{ quarantinedQty: 50 }, { lotStatus: 'RECALLED' }] as const)(
    'keeps warehouse review when a tracked lot is quarantined or blocked %j',
    async (options) => {
      const fixture = submitCountFixture(options);

      await expect(fixture.submit()).resolves.toMatchObject({
        receiptStatus: 'COUNTED',
        requiresWarehouseReview: true,
      });
      expect(fixture.record).toHaveBeenCalledTimes(1);
      expect(fixture.propose).not.toHaveBeenCalled();
      expect(fixture.finalize).not.toHaveBeenCalled();
      expect(fixture.post).not.toHaveBeenCalled();
    },
  );

  it.each([
    { actualReceivedQty: 50, lots: [{ receivedQty: 50 }] },
    {
      actualReceivedQty: 50,
      lots: [
        { lotCode: LOT_CODE, receivedQty: 30 },
        { lotCode: 'LO-B', receivedQty: 20 },
      ],
    },
    {
      actualReceivedQty: 48,
      lots: [{ lotCode: LOT_CODE, receivedQty: 48 }],
    },
  ])(
    'finalizes directly to putaway for generated, split, or discrepancy sellable count %j',
    async (line) => {
      const fixture = submitCountFixture();
      const shortage = line.actualReceivedQty < 50;

      await expect(
        fixture.submit({
          ...fixture.input,
          outcome: shortage ? 'DISCREPANCY' : 'MATCHED',
          ...(shortage ? { discrepancyNote: 'Thiếu 2 gói' } : {}),
          lines: [{ inboundLineId: LINE_ID, ...line }],
        }),
      ).resolves.not.toMatchObject({ requiresWarehouseReview: true });
      expect(fixture.propose).toHaveBeenCalledTimes(line.lots.length);
      expect(fixture.finalize).toHaveBeenCalledTimes(1);
      expect(fixture.post).toHaveBeenCalledTimes(line.lots.length);
    },
  );

  it('keeps the previous self-review behavior for a receipt without lot tracking', async () => {
    const fixture = submitCountFixture({ trackLot: false });

    await expect(fixture.submit()).resolves.not.toMatchObject({
      requiresWarehouseReview: true,
    });
    expect(fixture.decide).toHaveBeenCalledTimes(1);
    expect(fixture.finalize).not.toHaveBeenCalled();
    expect(fixture.post).toHaveBeenCalledTimes(1);
  });

  it('finalizes both lines of a mixed receipt when all persisted lots are eligible', async () => {
    const fixture = submitCountFixture({ untrackedLineStatus: 'SELLABLE' });

    const result = await fixture.submit();

    expect(result.lines).toHaveLength(2);
    expect(result.requiresWarehouseReview).not.toBe(true);
    expect(fixture.finalize).toHaveBeenCalledTimes(1);
    expect(fixture.post.mock.calls.map(([, recordId]) => recordId)).toEqual([
      RECORD_ID,
      SECOND_RECORD_ID,
    ]);
  });

  it('keeps mixed receipt review if a regular line has a blocked lot', async () => {
    const fixture = submitCountFixture({ untrackedLineStatus: 'RECALLED' });

    await expect(fixture.submit()).resolves.toMatchObject({
      requiresWarehouseReview: true,
    });
    expect(fixture.finalize).not.toHaveBeenCalled();
    expect(fixture.post).not.toHaveBeenCalled();
  });

  it('reuses count and QC operation keys after an interruption before finalization', async () => {
    const fixture = submitCountFixture();
    const interruption = new Error('review readiness interrupted');
    fixture.reviewState.mockRejectedValueOnce(interruption);

    await expect(fixture.submit()).rejects.toBe(interruption);
    await expect(fixture.submit()).resolves.not.toMatchObject({
      requiresWarehouseReview: true,
    });

    expect(fixture.record).toHaveBeenCalledTimes(2);
    expect(fixture.propose).toHaveBeenCalledTimes(2);
    expect(fixture.record.mock.calls[1]?.[1].operationKey).toBe(
      fixture.record.mock.calls[0]?.[1].operationKey,
    );
    expect(fixture.propose.mock.calls[1]?.[2].operationKey).toBe(
      fixture.propose.mock.calls[0]?.[2].operationKey,
    );
    expect(fixture.finalize).toHaveBeenCalledTimes(1);
    expect(fixture.post).toHaveBeenCalledTimes(1);
  });

  it('uses one deterministic key per effect for overlapping submissions', async () => {
    const fixture = submitCountFixture();

    const results = await Promise.all([fixture.submit(), fixture.submit()]);

    expect(results.every((result) => !result.requiresWarehouseReview)).toBe(
      true,
    );
    expect(
      new Set(fixture.record.mock.calls.map(([, input]) => input.operationKey))
        .size,
    ).toBe(1);
    expect(
      new Set(
        fixture.propose.mock.calls.map(([, , input]) => input.operationKey),
      ).size,
    ).toBe(1);
    expect(
      new Set(
        fixture.finalize.mock.calls.map(([, input]) => input.operationKey),
      ).size,
    ).toBe(1);
    expect(
      new Set(fixture.post.mock.calls.map(([, , input]) => input.operationKey))
        .size,
    ).toBe(1);
  });

  it('rejects an unverified video without recording a count', async () => {
    const fixture = submitCountFixture({ verifiedVideo: false });

    await expect(fixture.submit()).rejects.toMatchObject({
      code: 'INBOUND.VIDEO_EVIDENCE_NOT_VERIFIED',
    });
    expect(fixture.record).not.toHaveBeenCalled();
  });

  it('does not automatically approve a count after the receiving round changes', async () => {
    const fixture = submitCountFixture({ nextRoundAfterCount: true });

    await expect(fixture.submit()).rejects.toMatchObject({
      code: 'INBOUND.VERSION_CONFLICT',
    });
    expect(fixture.finalize).not.toHaveBeenCalled();
    expect(fixture.post).not.toHaveBeenCalled();
  });

  it('does not continue work on a count recorded by another staff member', async () => {
    const fixture = submitCountFixture({ quarantinedQty: 50 });
    await expect(fixture.submit()).resolves.toMatchObject({
      requiresWarehouseReview: true,
    });
    fixture.countOwned.mockReturnValueOnce(0);

    await expect(fixture.submit()).rejects.toMatchObject({
      code: 'INBOUND.MOBILE_STATE_CONFLICT',
    });
    expect(fixture.record).toHaveBeenCalledTimes(1);
    expect(fixture.finalize).not.toHaveBeenCalled();
  });

  it('retries missing stock recognition after approval and skips stock already posted', async () => {
    const fixture = submitCountFixture();
    const interruption = new Error('stock write interrupted');
    fixture.post.mockRejectedValueOnce(interruption);

    await expect(fixture.submit()).rejects.toBe(interruption);
    const recovered = await fixture.submit();
    await expect(fixture.submit()).resolves.toEqual(recovered);

    expect(fixture.propose).toHaveBeenCalledTimes(1);
    expect(fixture.finalize).toHaveBeenCalledTimes(1);
    expect(fixture.post).toHaveBeenCalledTimes(2);
    expect(fixture.post.mock.calls[1]).toEqual(fixture.post.mock.calls[0]);
  });

  it('rejects a replay with a different lot before stock recognition', async () => {
    const fixture = submitCountFixture();
    fixture.post.mockRejectedValueOnce(new Error('stock write interrupted'));
    await expect(fixture.submit()).rejects.toThrow('stock write interrupted');

    await expect(
      fixture.submit({
        ...fixture.input,
        lines: [
          {
            inboundLineId: LINE_ID,
            actualReceivedQty: 50,
            lots: [{ lotCode: 'LO-OTHER', receivedQty: 50 }],
          },
        ],
      }),
    ).rejects.toMatchObject({ code: 'INBOUND.COUNT_KEY_CONFLICT' });
    expect(fixture.post).toHaveBeenCalledTimes(1);
  });

  it.each([
    { receiptId: 'other-receipt' },
    { receivingRound: 0 },
    { reviewedByPlatformUserId: 'other-staff' },
  ])(
    'rejects operation key reuse outside the original receipt scope %j',
    async (foreign) => {
      const fixture = submitCountFixture();
      fixture.post.mockRejectedValueOnce(new Error('stock write interrupted'));
      await expect(fixture.submit()).rejects.toThrow('stock write interrupted');
      const prior = fixture.persistedReview();
      if (!prior) throw new Error('Expected the prior approval');
      fixture.findReview.mockReturnValueOnce({
        ...prior,
        ...foreign,
      });

      await expect(fixture.submit()).rejects.toMatchObject({
        code: 'INBOUND.MOBILE_STATE_CONFLICT',
      });
      expect(fixture.record).toHaveBeenCalledTimes(1);
      expect(fixture.post).toHaveBeenCalledTimes(1);
    },
  );
});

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
