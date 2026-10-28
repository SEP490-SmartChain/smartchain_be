import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { SellerNotification, Prisma } from '@prisma/client';

import { PrismaService, type OrcaDatabaseContext } from '@orca/db';
import {
  type SellerNotificationCandidate,
  type SellerNotificationSource,
  isOutboundEventV1,
} from '@orca/shared';

import { SellerNotificationService } from './seller-notification.service';

const now = new Date('2026-11-03T00:00:00.000Z');
const candidate = (): SellerNotificationCandidate => ({
  topic: 'payout.sent',
  resourceId: randomUUID(),
  sourceVersion: '1',
  occurredAt: '2026-11-02T00:00:00.000Z',
  notBefore: '2026-11-02T00:00:00.000Z',
  expiresAt: '2026-11-03T17:00:00.000Z',
});
function fixture() {
  const context: OrcaDatabaseContext = {
    actorScope: 'TENANT',
    tenantId: randomUUID(),
    sellerUserId: randomUUID(),
    action: 'seller_notification.update',
  };
  const payload = candidate();
  let row: SellerNotification | null = {
    id: randomUUID(),
    tenantId: context.tenantId,
    dedupKey: `${payload.topic}:${payload.resourceId}:1`,
    family: 'BILLING',
    payload: { ...payload },
    status: 'PENDING',
    claimRef: null,
    claimedByUserId: null,
    recipient: null,
    claimedAt: null,
    completedAt: null,
    createdAt: new Date('2026-11-02T01:00:00Z'),
    updatedAt: now,
  };
  const source: SellerNotificationSource = {
    family: 'BILLING',
    discover: jest.fn().mockResolvedValue([payload]),
    current: jest.fn().mockResolvedValue(true),
  };
  const tx = {
    $queryRaw: jest.fn(async (parts: TemplateStringsArray) =>
      parts.join('').includes('orca_seller_notification_owner')
        ? [{ allowed: true }]
        : row
          ? [row]
          : [],
    ),
    $executeRaw: jest.fn().mockResolvedValue(0),
    sellerNotification: {
      findFirst: jest.fn(async () => row),
      findUnique: jest.fn().mockResolvedValue(null),
      findMany: jest.fn(async () => (row ? [row] : [])),
      create: jest.fn(async () => row),
      update: jest.fn(
        async ({ data }: { data: Partial<SellerNotification> }) => {
          if (!row) throw new Error('Missing fixture row');
          row = { ...row, ...data };
          return row;
        },
      ),
    },
    user: {
      findFirst: jest
        .fn()
        .mockResolvedValue({ email: 'synthetic-owner@example.test' }),
    },
    outboxEvent: {
      createMany: jest.fn(async (_input: Prisma.OutboxEventCreateManyArgs) => ({
        count: 1,
      })),
    },
  };
  const db = {
    withOrcaActor: jest.fn(
      async <T>(
        _ctx: OrcaDatabaseContext,
        run: (value: Prisma.TransactionClient) => Promise<T>,
      ) => run(tx as unknown as Prisma.TransactionClient),
    ),
  };
  const service = new SellerNotificationService(
    db as unknown as PrismaService,
    [source],
    'https://portal.example.test',
    () => now,
  );
  return {
    service,
    context,
    payload,
    source,
    tx,
    db,
    claimRef: randomUUID(),
    get row() {
      return row;
    },
    get requiredRow() {
      if (!row) throw new Error('Missing fixture row');
      return row;
    },
    set row(value: SellerNotification | null) {
      row = value;
    },
  };
}
describe('SellerNotificationService', () => {
  it('rejects a platform identity without entering persistence', async () => {
    const f = fixture();

    await expect(
      f.service.pending(
        {
          actorScope: 'PLATFORM',
          platformUserId: randomUUID(),
          action: 'seller_notification.read',
        },
        'BILLING',
      ),
    ).rejects.toMatchObject({
      code: 'SELLER_NOTIFICATION.FORBIDDEN',
      category: 'AUTHORIZATION',
    });

    expect(f.db.withOrcaActor).not.toHaveBeenCalled();
  });
  it('rejects a revoked Owner before reading delivery or recipient data', async () => {
    const f = fixture();
    f.tx.$queryRaw.mockResolvedValueOnce([{ allowed: false }]);

    await expect(
      f.service.claim(f.requiredRow.id, f.claimRef, f.context),
    ).rejects.toMatchObject({ code: 'SELLER_NOTIFICATION.FORBIDDEN' });

    expect(f.tx.sellerNotification.findFirst).not.toHaveBeenCalled();
    expect(f.tx.user.findFirst).not.toHaveBeenCalled();
  });
  it('captures a closed source and matching outbox event without modifying business records', async () => {
    const f = fixture();

    await expect(
      f.service.refresh(
        { ...f.context, action: 'seller_notification.create' },
        'BILLING',
      ),
    ).resolves.toEqual({ captured: 1, hasMore: false });

    const saved = f.tx.outboxEvent.createMany.mock.calls[0]?.[0] as unknown as {
      data: Array<{ payload: unknown }>;
    };
    expect(isOutboundEventV1(saved.data[0]?.payload)).toBe(true);
    expect(f.tx.sellerNotification.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: f.context.tenantId,
        dedupKey: `payout.sent:${f.payload.resourceId}:1`,
      }),
    });
  });
  it('returns an existing intent on discovery replay without another event', async () => {
    const f = fixture();
    f.tx.sellerNotification.findUnique.mockResolvedValue(f.row as never);

    await expect(
      f.service.refresh(
        { ...f.context, action: 'seller_notification.create' },
        'BILLING',
      ),
    ).resolves.toMatchObject({ captured: 0 });

    expect(f.tx.sellerNotification.create).not.toHaveBeenCalled();
    expect(f.tx.outboxEvent.createMany).not.toHaveBeenCalled();
  });
  it('rejects a changed payload under the same business episode without another event', async () => {
    const f = fixture();
    f.tx.sellerNotification.findUnique.mockResolvedValue({
      ...f.requiredRow,
      payload: { ...f.payload, notBefore: '2026-11-02T03:00:00.000Z' },
    } as never);
    await expect(
      f.service.refresh(
        { ...f.context, action: 'seller_notification.create' },
        'BILLING',
      ),
    ).rejects.toMatchObject({
      code: 'SELLER_NOTIFICATION.SOURCE_CONFLICT',
      category: 'CONFLICT',
    });
    expect(f.tx.outboxEvent.createMany).not.toHaveBeenCalled();
  });
  it('rejects an expanded source projection before persisting it', async () => {
    const f = fixture();
    jest.mocked(f.source.discover).mockResolvedValue([
      {
        ...f.payload,
        recipient: 'injected@example.test',
      } as SellerNotificationCandidate,
    ]);

    await expect(
      f.service.refresh(
        { ...f.context, action: 'seller_notification.create' },
        'BILLING',
      ),
    ).rejects.toMatchObject({ code: 'SELLER_NOTIFICATION.INVALID_SOURCE' });

    expect(f.tx.sellerNotification.create).not.toHaveBeenCalled();
  });
  it('returns bounded own-seller links without exposing the saved recipient', async () => {
    const f = fixture();
    f.row = {
      ...f.requiredRow,
      status: 'CLAIMED',
      recipient: 'private@example.test',
    };

    const result = await f.service.pending(
      { ...f.context, action: 'seller_notification.read' },
      'BILLING',
    );

    expect(result.items[0]).toMatchObject({
      link: `https://portal.example.test/statements?statementId=${f.payload.resourceId}`,
      pdfPath: `/api/v1/billing/statements/${f.payload.resourceId}/pdf`,
    });
    expect(JSON.stringify(result)).not.toContain('private@example.test');
    expect(f.tx.sellerNotification.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          tenantId: f.context.tenantId,
          family: 'BILLING',
          status: 'PENDING',
        },
        take: 100,
      }),
    );
  });
  it('returns NOT_FOUND within the current seller scope', async () => {
    const f = fixture();
    f.row = null;

    await expect(f.service.get(randomUUID(), f.context)).rejects.toMatchObject({
      code: 'SELLER_NOTIFICATION.NOT_FOUND',
    });
  });
  it('authorizes exactly the first claim and freezes the authenticated recipient', async () => {
    const f = fixture();

    const first = await f.service.claim(
      f.requiredRow.id,
      f.claimRef,
      f.context,
    );
    const replay = await f.service.claim(
      f.requiredRow.id,
      f.claimRef,
      f.context,
    );

    expect(first).toMatchObject({
      shouldSend: true,
      recipient: 'synthetic-owner@example.test',
      claimRef: f.claimRef,
      status: 'CLAIMED',
    });
    expect(replay).toMatchObject({ shouldSend: false, recipient: null });
    expect(f.tx.sellerNotification.update).toHaveBeenCalledTimes(1);
  });
  it('rejects another claim reference without overwriting a delivery', async () => {
    const f = fixture();
    await f.service.claim(f.requiredRow.id, f.claimRef, f.context);

    await expect(
      f.service.claim(f.requiredRow.id, randomUUID(), f.context),
    ).rejects.toMatchObject({ code: 'SELLER_NOTIFICATION.CLAIM_CONFLICT' });

    expect(f.tx.sellerNotification.update).toHaveBeenCalledTimes(1);
  });
  it('suppresses a settled or reviewed source before claiming or looking up an email', async () => {
    const f = fixture();
    jest.mocked(f.source.current).mockResolvedValue(false);

    await expect(
      f.service.claim(f.requiredRow.id, f.claimRef, f.context),
    ).resolves.toMatchObject({ status: 'SUPPRESSED', shouldSend: false });

    expect(f.tx.user.findFirst).not.toHaveBeenCalled();
    await expect(
      f.service.claim(f.requiredRow.id, randomUUID(), f.context),
    ).resolves.toMatchObject({ shouldSend: false });
  });
  it('suppresses exactly at the review expiry even if the source read was current', async () => {
    const f = fixture();
    f.row = {
      ...f.requiredRow,
      payload: { ...f.payload, expiresAt: now.toISOString() },
    };

    await expect(
      f.service.claim(f.requiredRow.id, f.claimRef, f.context),
    ).resolves.toMatchObject({ status: 'SUPPRESSED', shouldSend: false });

    expect(f.tx.user.findFirst).not.toHaveBeenCalled();
  });
  it('fails safely without claiming when the live Owner has no usable email', async () => {
    const f = fixture();
    f.tx.user.findFirst.mockResolvedValue({ email: 'invalid' });

    await expect(
      f.service.claim(f.requiredRow.id, f.claimRef, f.context),
    ).rejects.toMatchObject({ code: 'SELLER_NOTIFICATION.FORBIDDEN' });

    expect(f.tx.sellerNotification.update).not.toHaveBeenCalled();
  });
  it.each(['DELIVERED', 'FAILED', 'UNKNOWN'] as const)(
    'persists %s idempotently without authorizing another provider send',
    async (status) => {
      const f = fixture();
      await f.service.claim(f.requiredRow.id, f.claimRef, f.context);

      const result = await f.service.outcome(
        f.requiredRow.id,
        f.claimRef,
        status,
        f.context,
      );
      await expect(
        f.service.outcome(f.requiredRow.id, f.claimRef, status, f.context),
      ).resolves.toEqual(result);
      await expect(
        f.service.claim(f.requiredRow.id, f.claimRef, f.context),
      ).resolves.toMatchObject({ shouldSend: false, recipient: null });

      expect(f.tx.sellerNotification.update).toHaveBeenCalledTimes(2);
    },
  );
  it('rejects an outcome from a different claim without persisting it', async () => {
    const f = fixture();
    await f.service.claim(f.requiredRow.id, f.claimRef, f.context);

    await expect(
      f.service.outcome(f.requiredRow.id, randomUUID(), 'DELIVERED', f.context),
    ).rejects.toMatchObject({ code: 'SELLER_NOTIFICATION.CLAIM_CONFLICT' });

    expect(f.tx.sellerNotification.update).toHaveBeenCalledTimes(1);
  });
  it('does not convert UNKNOWN to delivered or reset it to pending', async () => {
    const f = fixture();
    await f.service.claim(f.requiredRow.id, f.claimRef, f.context);
    await f.service.outcome(f.requiredRow.id, f.claimRef, 'UNKNOWN', f.context);

    await expect(
      f.service.outcome(f.requiredRow.id, f.claimRef, 'DELIVERED', f.context),
    ).rejects.toMatchObject({ code: 'SELLER_NOTIFICATION.CLAIM_CONFLICT' });

    expect(f.row?.status).toBe('UNKNOWN');
  });
});
