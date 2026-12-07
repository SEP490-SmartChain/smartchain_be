import 'reflect-metadata';
import { Prisma } from '@prisma/client';

import type { OrcaDatabaseContext, PrismaService } from '@orca/db';
import {
  OperationsExceptionWorklistService,
  decodeWorklistCursor,
  encodeWorklistCursor,
  worklistFilterFingerprint,
} from './operations-exception-worklist.service';

const actorId = '00000000-0000-4000-8000-000000000001';
const warehouseId = '00000000-0000-4000-8000-000000000002';
const hashExceptionId = '11111111-2222-c333-e444-555555555555';

const actor: OrcaDatabaseContext = {
  actorScope: 'PLATFORM',
  platformUserId: actorId,
  action: 'exception.read',
};

function rawItemBuilder(overrides: Record<string, unknown> = {}) {
  return {
    id: hashExceptionId,
    source: 'SLA',
    hasOperationsDetail: true,
    type: 'DISPATCH',
    reasonCode: 'SLA.HANDOVER_OVERDUE',
    status: 'OPEN',
    priorityTier: 1,
    version: 1,
    reference: 'DH-1042 / 2',
    aggregateType: 'fulfillment_order',
    aggregateId: '00000000-0000-4000-8000-000000000010',
    orderCode: 'DH-1042',
    parcelNo: 2,
    fulfillmentOrderId: '00000000-0000-4000-8000-000000000010',
    fulfillmentStatus: 'PACKED',
    trackingNumber: 'TRACK-1042',
    warehouseId,
    warehouseCode: 'WH-HN',
    warehouseName: 'Kho Hà Nội',
    sellerId: '00000000-0000-4000-8000-000000000099',
    sellerName: 'Seller A',
    sourceStatus: 'PACKED',
    ownership: 'UNASSIGNED',
    isAssigned: false,
    isAssignedToMe: false,
    hasAddressErrorEvidence: false,
    isLabelRetryScheduled: false,
    readyAt: '2026-12-02T03:00:00.000Z',
    deadline: '2026-12-02T07:00:00.000Z',
    lastProgressAt: null,
    stallHours: null,
    resolution: null,
    createdAt: '2026-12-02T07:05:00.000Z',
    updatedAt: '2026-12-02T07:05:00.000Z',
    actions: {
      primaryKind: 'OPEN_WORKFLOW_STEP',
      workflowStep: 'HANDOVER',
      canCorrectAddress: false,
      canClaimSla: false,
      canRetryLabel: false,
      canManageOperations: false,
    },
    _cursorPrimaryTsUs: '2026-12-02T07:00:00.123456Z',
    _cursorCreatedAtUs: '2026-12-02T07:05:00.654321Z',
    _cursorUpdatedAtUs: '2026-12-02T07:05:00.654321Z',
    ...overrides,
  };
}

function createFixture(payload: Record<string, unknown> = {}) {
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([
      {
        data: {
          items: [rawItemBuilder()],
          hasNext: false,
          counts: { all: 1, mine: 0, unassigned: 1 },
          warehouses: [{ id: warehouseId, code: 'WH-HN', name: 'Kho Hà Nội' }],
          collection: {
            status: 'AVAILABLE',
            queuesScanned: 3,
            checkedAt: '2026-12-02T07:05:00+00:00',
            lastSuccessAt: '2026-12-02T07:05:00+00:00',
          },
          focusedItem: null,
          ...payload,
        },
      },
    ]),
  };
  const db = {
    withOrcaActor: jest.fn(
      async (
        _context: OrcaDatabaseContext,
        work: (tx: Prisma.TransactionClient) => Promise<unknown>,
      ) => work(tx as unknown as Prisma.TransactionClient),
    ),
  };
  return {
    tx,
    db,
    service: new OperationsExceptionWorklistService(
      db as unknown as PrismaService,
    ),
  };
}

describe('OperationsExceptionWorklistService', () => {
  it('defaults to state=ACTIVE, ownership=ALL, limit=50 and strips internal cursor keys', async () => {
    const { tx, service } = createFixture({
      focusedItem: rawItemBuilder({
        id: '22222222-3333-c444-a555-666666666666',
      }),
    });

    const result = await service.list(actor);

    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    const callValues = tx.$queryRaw.mock.calls[0].slice(1);
    expect(callValues[0]).toBe('ACTIVE');
    expect(callValues[1]).toBe('ALL');
    expect(callValues[7]).toBe(50);
    expect(result.nextCursor).toBeNull();
    expect(result.counts).toEqual({ all: 1, mine: 0, unassigned: 1 });
    expect(result.collection).toEqual({
      status: 'AVAILABLE',
      queuesScanned: 3,
      checkedAt: '2026-12-02T07:05:00.000Z',
      lastSuccessAt: '2026-12-02T07:05:00.000Z',
    });
    expect(result.items[0]).not.toHaveProperty('_cursorPrimaryTsUs');
    expect(result.items[0]).not.toHaveProperty('_cursorCreatedAtUs');
    expect(result.items[0]).not.toHaveProperty('_cursorUpdatedAtUs');
    expect(result.focusedItem).not.toHaveProperty('_cursorPrimaryTsUs');
  });

  it('returns scoped items and counts when the database has no collection status', async () => {
    const { service } = createFixture({ collection: null });

    const result = await service.list(actor);

    expect(result.items.map((item) => item.id)).toEqual([hashExceptionId]);
    expect(result.counts).toEqual({ all: 1, mine: 0, unassigned: 1 });
    expect(result.collection).toEqual({
      status: 'NOT_READY',
      queuesScanned: 0,
      checkedAt: null,
      lastSuccessAt: null,
    });
  });

  it('rejects malformed collection metadata', async () => {
    const { service } = createFixture({ collection: [] });

    await expect(service.list(actor)).rejects.toMatchObject({
      code: 'OPERATIONS.WORKLIST_INVALID_PROJECTION',
    });
  });

  it('encodes microsecond-precision nextCursor when hasNext is true and decodes it with matching filters', async () => {
    const { tx, service } = createFixture({ hasNext: true });
    const firstPage = await service.list(actor, {
      warehouseId,
      source: 'SLA',
      reason: 'SLA.HANDOVER_OVERDUE',
      limit: 10,
    });

    expect(firstPage.nextCursor).toEqual(expect.any(String));
    const cursor = firstPage.nextCursor as string;
    const fingerprint = worklistFilterFingerprint({
      state: 'ACTIVE',
      ownership: 'ALL',
      warehouseId,
      source: 'SLA',
      type: null,
      reason: 'SLA.HANDOVER_OVERDUE',
    });
    expect(decodeWorklistCursor(cursor, fingerprint, 'PRIORITY')).toEqual({
      v: 1,
      f: fingerprint,
      m: 'PRIORITY',
      tier: 1,
      primaryTs: '2026-12-02T07:00:00.123456Z',
      createdAt: '2026-12-02T07:05:00.654321Z',
      updatedAt: '2026-12-02T07:05:00.654321Z',
      id: hashExceptionId,
    });

    await service.list(actor, {
      warehouseId,
      source: 'SLA',
      reason: 'SLA.HANDOVER_OVERDUE',
      limit: 10,
      cursor,
    });

    const secondCallValues = tx.$queryRaw.mock.calls[1].slice(1);
    expect(secondCallValues[8]).toBe('PRIORITY');
    expect(secondCallValues[9]).toBe(1);
    expect(secondCallValues[10]).toBe('2026-12-02T07:00:00.123456Z');
    expect(secondCallValues[11]).toBe('2026-12-02T07:05:00.654321Z');
    expect(secondCallValues[13]).toBe(hashExceptionId);
  });

  it('encodes and decodes RESOLVED cursors using updatedAt + id', async () => {
    const { service } = createFixture({
      hasNext: true,
      items: [
        rawItemBuilder({
          status: 'RESOLVED',
          priorityTier: 4,
          actions: {
            primaryKind: 'VIEW_DETAIL',
            workflowStep: null,
            canCorrectAddress: false,
            canClaimSla: false,
            canRetryLabel: false,
            canManageOperations: false,
          },
        }),
      ],
    });

    const page = await service.list(actor, { state: 'RESOLVED', limit: 5 });
    const fingerprint = worklistFilterFingerprint({
      state: 'RESOLVED',
      ownership: 'ALL',
      warehouseId: null,
      source: null,
      type: null,
      reason: null,
    });
    expect(
      decodeWorklistCursor(page.nextCursor as string, fingerprint, 'RESOLVED'),
    ).toEqual({
      v: 1,
      f: fingerprint,
      m: 'RESOLVED',
      tier: null,
      primaryTs: null,
      createdAt: null,
      updatedAt: '2026-12-02T07:05:00.654321Z',
      id: hashExceptionId,
    });
  });

  it('rejects a cursor when filters or mode change or when malformed', async () => {
    const { service, db } = createFixture();
    const cursor = encodeWorklistCursor({
      v: 1,
      f: worklistFilterFingerprint({
        state: 'ACTIVE',
        ownership: 'ALL',
        warehouseId: null,
        source: null,
        type: null,
        reason: null,
      }),
      m: 'PRIORITY',
      tier: 1,
      primaryTs: '2026-12-02T07:00:00.000000Z',
      createdAt: '2026-12-02T07:05:00.000000Z',
      updatedAt: '2026-12-02T07:05:00.000000Z',
      id: hashExceptionId,
    });

    await expect(
      service.list(actor, { ownership: 'MINE', cursor }),
    ).rejects.toMatchObject({ code: 'OPERATIONS.INVALID_CURSOR' });
    await expect(
      service.list(actor, { state: 'RESOLVED', cursor }),
    ).rejects.toMatchObject({ code: 'OPERATIONS.INVALID_CURSOR' });
    await expect(
      service.list(actor, { cursor: 'not-valid-cursor' }),
    ).rejects.toMatchObject({ code: 'OPERATIONS.INVALID_CURSOR' });
    expect(db.withOrcaActor).not.toHaveBeenCalled();
  });

  it('rejects incompatible source/type/reason filter combinations before hitting DB', async () => {
    const { service, db } = createFixture();

    await expect(
      service.list(actor, { source: 'SLA', type: 'ORDER' }),
    ).rejects.toMatchObject({ code: 'OPERATIONS.INVALID_WORKLIST_FILTER' });
    await expect(
      service.list(actor, {
        source: 'OPERATIONS',
        reason: 'SLA.HANDOVER_OVERDUE',
      }),
    ).rejects.toMatchObject({ code: 'OPERATIONS.INVALID_WORKLIST_FILTER' });
    await expect(
      service.list(actor, { type: 'ORDER', reason: 'SLA.TRACKING_STALLED' }),
    ).rejects.toMatchObject({ code: 'OPERATIONS.INVALID_WORKLIST_FILTER' });
    expect(db.withOrcaActor).not.toHaveBeenCalled();
  });

  it('rejects non-PLATFORM scope or non-exception.read actions', async () => {
    const { service, db } = createFixture();

    await expect(
      service.list({
        actorScope: 'TENANT',
        sellerUserId: actorId,
        tenantId: actorId,
        action: 'exception.read',
      }),
    ).rejects.toMatchObject({ code: 'OPERATIONS.FORBIDDEN' });

    await expect(
      service.list({ ...actor, action: 'shipment.read' }),
    ).rejects.toMatchObject({ code: 'OPERATIONS.FORBIDDEN' });
    expect(db.withOrcaActor).not.toHaveBeenCalled();
  });

  it('maps PostgreSQL SQLSTATE 42501 and 22023 without leaking SQL details', async () => {
    const { db, service } = createFixture();
    db.withOrcaActor.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('sqlstate 42501', {
        code: 'P2010',
        clientVersion: '6.12.0',
        meta: { code: '42501', message: 'Sensitive SQL context' },
      }),
    );

    await expect(service.list(actor)).rejects.toMatchObject({
      category: 'AUTHORIZATION',
      code: 'OPERATIONS.FORBIDDEN',
    });

    db.withOrcaActor.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('sqlstate 22023', {
        code: 'P2010',
        clientVersion: '6.12.0',
        meta: { code: '22023', message: 'Invalid parameter' },
      }),
    );

    await expect(service.list(actor)).rejects.toMatchObject({
      category: 'VALIDATION',
      code: 'OPERATIONS.INVALID_WORKLIST_FILTER',
    });
  });
});
