import 'reflect-metadata';
import type { PrismaService } from '@orca/db';

import type { UserProfileUpdatedEventV1 } from '../domain/staff-account-events';
import type { AuditLogPort } from '../ports/audit-log.port';
import type { StaffInvitationQueuePort } from '../ports/staff-invitation-queue.port';
import { UserOutboxConsumerService } from './user-outbox-consumer.service';

describe('UserOutboxConsumerService profile updates', () => {
  const payload: UserProfileUpdatedEventV1 = {
    version: '1.0',
    actorUserId: 'actor-1',
    targetUserId: 'user-1',
    before: {
      fullName: 'Old Name',
      phone: null,
      avatarUrl: null,
    },
    after: {
      fullName: 'New Name',
      phone: '0901234567',
      avatarUrl: 'tenants/tenant-1/users/user-1/avatars/avatar.webp',
    },
    updatedAt: '2026-09-21T12:00:00.000Z',
  };

  const claimedRow = {
    id: 'profile-event-1',
    tenant_id: 'tenant-1',
    aggregate_type: 'user',
    aggregate_id: 'user-1',
    type: 'user.profile_updated',
    payload,
    attempts: 0,
  };

  function harness(
    row: {
      id: string;
      tenant_id: string | null;
      aggregate_type: string;
      aggregate_id: string;
      type: string;
      payload: unknown;
      attempts: number;
    } = claimedRow,
  ) {
    const tx = {
      $queryRaw: jest.fn(async (strings: TemplateStringsArray) =>
        strings[0]?.includes('pending_candidates') ? [row] : [],
      ),
      outboxEvent: {
        update: jest.fn().mockResolvedValue({}),
      },
    };
    const prisma = {
      $transaction: jest.fn(
        async (callback: (client: typeof tx) => Promise<unknown>) =>
          callback(tx),
      ),
      withSystemJobContext: jest.fn(
        async (
          _job: string,
          _action: string,
          callback: (client: typeof tx) => Promise<unknown>,
        ) => callback(tx),
      ),
    };
    const invitationQueue: jest.Mocked<StaffInvitationQueuePort> = {
      enqueue: jest.fn().mockResolvedValue(undefined),
    };
    const auditLog: jest.Mocked<AuditLogPort> = {
      record: jest.fn().mockResolvedValue(undefined),
    };
    const service = new UserOutboxConsumerService(
      prisma as unknown as PrismaService,
      invitationQueue,
      auditLog,
    );
    return { service, tx, invitationQueue, auditLog };
  }

  it('records tariff snapshots without changing charges or enqueueing mail', async () => {
    const h = harness({
      ...claimedRow,
      tenant_id: null,
      aggregate_type: 'tariff',
      type: 'tariff.audit',
      aggregate_id: 'tariff-1',
      payload: {
        version: 1,
        actorId: 'admin-1',
        tariffId: 'tariff-1',
        revision: 2,
        action: 'purchase.published',
        before: { basePriceVnd: '19000' },
        after: { basePriceVnd: '19000', status: 'PUBLISHED' },
      },
    });
    expect(await h.service.processPendingEvents()).toEqual({
      processed: 1,
      succeeded: 1,
      failed: 0,
    });
    expect(h.auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        ownerScope: 'PLATFORM',
        tenantId: null,
        entityType: 'tariff',
        action: 'TARIFF_CHANGED',
        before: { basePriceVnd: '19000' },
        after: { basePriceVnd: '19000', status: 'PUBLISHED' },
        outboxEventId: claimedRow.id,
      }),
    );
    expect(h.invitationQueue.enqueue).not.toHaveBeenCalled();
  });

  it('audits a platform profile with platform ownership and no seller', async () => {
    const h = harness({
      ...claimedRow,
      tenant_id: null,
      aggregate_type: 'platform_user',
      type: 'platform_user.profile_updated',
      payload: { ...payload, actorUserId: payload.targetUserId },
    });
    expect(await h.service.processPendingEvents()).toMatchObject({
      succeeded: 1,
      failed: 0,
    });
    expect(h.auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        ownerScope: 'PLATFORM',
        tenantId: null,
        entityType: 'platform_user',
        entityId: payload.targetUserId,
        action: 'IAM_STAFF_PROFILE_UPDATED',
      }),
    );
    expect(h.invitationQueue.enqueue).not.toHaveBeenCalled();
  });
  it('writes an immutable audit entry and publishes the outbox event', async () => {
    const h = harness();

    await expect(h.service.processPendingEvents(10)).resolves.toEqual({
      processed: 1,
      succeeded: 1,
      failed: 0,
    });
    expect(h.auditLog.record).toHaveBeenCalledWith({
      tenantId: 'tenant-1',
      userId: 'actor-1',
      entityType: 'user',
      entityId: 'user-1',
      action: 'IAM_STAFF_PROFILE_UPDATED',
      before: { targetUserId: 'user-1', ...payload.before },
      after: {
        targetUserId: 'user-1',
        ...payload.after,
        updatedAt: payload.updatedAt,
      },
      outboxEventId: 'profile-event-1',
    });
    expect(h.invitationQueue.enqueue).not.toHaveBeenCalled();
    expect(h.tx.outboxEvent.update).toHaveBeenCalledWith({
      where: { id: 'profile-event-1' },
      data: {
        status: 'PUBLISHED',
        publishedAt: expect.any(Date),
        lastError: null,
      },
    });
  });

  it('passes the stable outbox ID on duplicate delivery for adapter deduplication', async () => {
    const h = harness();

    await h.service.processPendingEvents(10);
    await h.service.processPendingEvents(10);

    expect(h.auditLog.record).toHaveBeenCalledTimes(2);
    expect(h.auditLog.record).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ outboxEventId: 'profile-event-1' }),
    );
  });

  it('retries a transient audit failure and exhausts at five attempts', async () => {
    const retry = harness({ ...claimedRow, attempts: 1 });
    retry.auditLog.record.mockRejectedValue(new Error('Mongo unavailable'));

    await expect(retry.service.processPendingEvents(10)).resolves.toEqual({
      processed: 1,
      succeeded: 0,
      failed: 1,
    });
    expect(retry.tx.outboxEvent.update).toHaveBeenCalledWith({
      where: { id: 'profile-event-1' },
      data: {
        attempts: 2,
        status: 'PENDING',
        lastError: 'Mongo unavailable',
        availableAt: expect.any(Date),
      },
    });

    const exhausted = harness({ ...claimedRow, attempts: 4 });
    exhausted.auditLog.record.mockRejectedValue(new Error('Still unavailable'));
    await exhausted.service.processPendingEvents(10);
    expect(exhausted.tx.outboxEvent.update).toHaveBeenCalledWith({
      where: { id: 'profile-event-1' },
      data: {
        attempts: 5,
        status: 'FAILED',
        lastError: 'Still unavailable',
        availableAt: expect.any(Date),
      },
    });
  });

  it('fails an invalid profile event immediately without retrying', async () => {
    const h = harness({
      ...claimedRow,
      payload: {
        ...payload,
        before: { ...payload.before, phone: 123 },
      } as unknown as UserProfileUpdatedEventV1,
    });

    await expect(h.service.processPendingEvents(10)).resolves.toEqual({
      processed: 1,
      succeeded: 0,
      failed: 1,
    });
    expect(h.auditLog.record).not.toHaveBeenCalled();
    expect(h.tx.outboxEvent.update).toHaveBeenCalledWith({
      where: { id: 'profile-event-1' },
      data: {
        attempts: 1,
        status: 'FAILED',
        lastError: 'Invalid user.profile_updated event payload',
        availableAt: expect.any(Date),
      },
    });
  });
  it('records platform assignment audit without a fake seller', async () => {
    const warehouseId = '00000000-0000-4000-8000-000000000001';
    const h = harness({
      ...claimedRow,
      tenant_id: null,
      aggregate_type: 'platform_user',
      aggregate_id: 'platform-1',
      type: 'platform_user.warehouses_assigned',
      payload: {
        version: 1,
        actorUserId: 'admin-1',
        targetUserId: 'platform-1',
        before: { warehouseIds: [] },
        after: { warehouseIds: [warehouseId] },
        updatedAt: payload.updatedAt,
      },
    });
    await expect(h.service.processPendingEvents()).resolves.toEqual({
      processed: 1,
      succeeded: 1,
      failed: 0,
    });
    expect(h.auditLog.record).toHaveBeenCalledWith({
      tenantId: null,
      ownerScope: 'PLATFORM',
      userId: 'admin-1',
      entityType: 'platform_user',
      entityId: 'platform-1',
      action: 'IAM_STAFF_WAREHOUSES_ASSIGNED',
      before: { warehouseIds: [] },
      after: { warehouseIds: [warehouseId], updatedAt: payload.updatedAt },
      outboxEventId: claimedRow.id,
    });
    expect(h.invitationQueue.enqueue).not.toHaveBeenCalled();
  });
  it('replays invitations with the same colon-free BullMQ ID and IDs-only payload', async () => {
    const h = harness({
      ...claimedRow,
      type: 'user.staff_invited',
      payload: {
        actorUserId: 'actor-1',
        userId: 'user-1',
        createdAt: payload.updatedAt,
      },
    });
    h.invitationQueue.enqueue.mockImplementation(async (job) => {
      if (job.jobId.includes(':'))
        throw new Error('Custom Id cannot contain :');
    });
    for (let replay = 0; replay < 2; replay++) {
      expect(await h.service.processPendingEvents()).toEqual({
        processed: 1,
        succeeded: 1,
        failed: 0,
      });
    }
    expect(h.invitationQueue.enqueue).toHaveBeenCalledTimes(2);
    expect(h.invitationQueue.enqueue.mock.calls.map(([job]) => job)).toEqual([
      {
        version: 1,
        jobId: 'invitation-user-1',
        tenantId: 'tenant-1',
        userId: 'user-1',
      },
      {
        version: 1,
        jobId: 'invitation-user-1',
        tenantId: 'tenant-1',
        userId: 'user-1',
      },
    ]);
    expect(h.auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'IAM_STAFF_INVITED',
        outboxEventId: claimedRow.id,
      }),
    );
  });

  it('audits and publishes Google OAuth user lifecycle events', async () => {
    for (const [type, expectedAction] of [
      ['user.google_linked', 'IAM_GOOGLE_LINKED'],
      ['user.invitation_accepted_via_google', 'IAM_GOOGLE_INVITATION_ACCEPTED'],
      ['user.google_business_registered', 'IAM_GOOGLE_BUSINESS_REGISTERED'],
    ] as const) {
      const h = harness({
        ...claimedRow,
        type,
        payload: {
          userId: 'user-1',
          tenantId: 'tenant-1',
          via: 'google',
        },
      });
      await expect(h.service.processPendingEvents()).resolves.toEqual({
        processed: 1,
        succeeded: 1,
        failed: 0,
      });
      expect(h.auditLog.record).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: 'tenant-1',
          entityType: 'user',
          entityId: 'user-1',
          action: expectedAction,
          outboxEventId: claimedRow.id,
        }),
      );
      expect(h.tx.outboxEvent.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: 'PUBLISHED' }),
        }),
      );
    }
  });
});
