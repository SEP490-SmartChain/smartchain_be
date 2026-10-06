import 'reflect-metadata';
import type { PrismaService } from '@smartchain/db';

import type {
  ApiKeyIssuedEventV1,
  ApiKeyRevokedEventV1,
} from '../domain/api-key-events';

import type { TenantStatusChangedEventV1 } from '../domain/tenant-status-events';
import type { WorkspaceUpdatedEventV1 } from '../domain/workspace-settings.types';
import type { AuditLogPort } from '../ports/audit-log.port';
import { TenantOutboxConsumerService } from './tenant-outbox-consumer.service';

describe('TenantOutboxConsumerService', () => {
  let service: TenantOutboxConsumerService;
  let mockTx: {
    $queryRaw: jest.Mock;
    outboxEvent: {
      update: jest.Mock;
    };
  };
  let mockPrisma: {
    $transaction: jest.Mock;
    withSystemJobContext: jest.Mock;
    $queryRaw: jest.Mock;
    outboxEvent: {
      findMany: jest.Mock;
      update: jest.Mock;
    };
  };
  let mockAuditLog: jest.Mocked<AuditLogPort>;

  beforeEach(() => {
    mockTx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      outboxEvent: {
        update: jest.fn().mockResolvedValue({}),
      },
    };

    mockPrisma = {
      $transaction: jest.fn(
        async (cb: (tx: typeof mockTx) => Promise<unknown>) => cb(mockTx),
      ),
      withSystemJobContext: jest.fn(
        async (
          _job: string,
          _action: string,
          cb: (tx: typeof mockTx) => Promise<unknown>,
        ) => cb(mockTx),
      ),
      $queryRaw: jest.fn().mockResolvedValue([]),
      outboxEvent: {
        findMany: jest.fn(),
        update: jest.fn(),
      },
    };

    mockAuditLog = {
      record: jest.fn().mockResolvedValue(undefined),
    };

    service = new TenantOutboxConsumerService(
      mockPrisma as unknown as PrismaService,
      mockAuditLog,
    );
  });

  it('processes pending tenant events with typed TenantStatusChangedEventV1 and marks them as PUBLISHED', async () => {
    const payload: TenantStatusChangedEventV1 = {
      version: '1.0',
      tenantId: 'tenant-1',
      beforeStatus: 'ACTIVE',
      afterStatus: 'SUSPENDED',
      actorUserId: 'admin-1',
      actorEmail: 'admin@tenant-1.vn',
      reason: 'PAYMENT_DEFAULT',
      internalNote: 'Non-payment notice 30 days',
      timestamp: '2026-09-14T00:00:00.000Z',
    };

    const claimedRow = {
      id: 'event-1',
      tenant_id: 'tenant-1',
      aggregate_type: 'tenant',
      aggregate_id: 'tenant-1',
      type: 'tenant.suspended',
      payload,
      attempts: 0,
    };

    mockTx.$queryRaw.mockImplementation(
      async (strings: TemplateStringsArray) => {
        if (strings[0]?.includes('set_config')) return [];
        return [claimedRow];
      },
    );

    const summary = await service.processPendingEvents(10);

    expect(summary).toEqual({
      processed: 1,
      succeeded: 1,
      failed: 0,
    });

    expect(mockAuditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: 'tenant-1',
        action: 'TENANT_SUSPENDED',
        userId: 'admin-1',
        entityType: 'tenant',
        entityId: 'tenant-1',
        before: { status: 'ACTIVE' },
        after: {
          status: 'SUSPENDED',
          reason: 'PAYMENT_DEFAULT',
          internalNote: 'Non-payment notice 30 days',
        },
        outboxEventId: 'event-1',
      }),
    );

    expect(mockTx.outboxEvent.update).toHaveBeenCalledWith({
      where: { id: 'event-1' },
      data: {
        status: 'PUBLISHED',
        publishedAt: expect.any(Date),
        lastError: null,
      },
    });
  });

  it('records workspace setting changes with before and after values', async () => {
    const payload: WorkspaceUpdatedEventV1 = {
      version: '1.0',
      tenantId: 'tenant-1',
      actorUserId: 'admin-1',
      before: { name: 'Old Workspace', logoKey: null },
      after: { name: 'New Workspace', logoKey: 'logo-key' },
      timestamp: '2026-09-22T00:00:00.000Z',
    };
    mockTx.$queryRaw.mockImplementation(
      async (strings: TemplateStringsArray) =>
        strings[0]?.includes('set_config')
          ? []
          : [
              {
                id: 'workspace-event-1',
                tenant_id: 'tenant-1',
                aggregate_type: 'tenant',
                aggregate_id: 'tenant-1',
                type: 'tenant.workspace_updated',
                payload,
                attempts: 0,
              },
            ],
    );

    await expect(service.processPendingEvents()).resolves.toEqual({
      processed: 1,
      succeeded: 1,
      failed: 0,
    });
    expect(mockAuditLog.record).toHaveBeenCalledWith({
      tenantId: 'tenant-1',
      userId: 'admin-1',
      entityType: 'tenant',
      entityId: 'tenant-1',
      action: 'WORKSPACE_SETTINGS_UPDATED',
      before: payload.before,
      after: payload.after,
      outboxEventId: 'workspace-event-1',
    });
  });

  function queueTenantEvent(id: string, type: string, payload: unknown): void {
    mockTx.$queryRaw.mockImplementation(
      async (strings: TemplateStringsArray) =>
        strings[0]?.includes('set_config')
          ? []
          : [
              {
                id,
                tenant_id: 'tenant-1',
                aggregate_type: 'tenant',
                aggregate_id: 'tenant-1',
                type,
                payload,
                attempts: 0,
              },
            ],
    );
  }

  it('records an issued API key without its secret', async () => {
    const payload: ApiKeyIssuedEventV1 = {
      version: '1.0',
      actorUserId: 'admin-1',
      apiKeyId: 'key-1',
      name: 'Odoo Production',
      keyPrefix: '0123456789abcdef',
      scopes: ['catalog:write'],
      expiresAt: '2026-10-24T03:00:00.000Z',
      issuedAt: '2026-09-24T03:00:00.000Z',
    };
    queueTenantEvent('key-event-1', 'tenant.api_key_issued', payload);

    await expect(service.processPendingEvents()).resolves.toEqual({
      processed: 1,
      succeeded: 1,
      failed: 0,
    });
    expect(mockAuditLog.record).toHaveBeenCalledWith({
      tenantId: 'tenant-1',
      userId: 'admin-1',
      entityType: 'api_key',
      entityId: 'key-1',
      action: 'IAM_API_KEY_ISSUED',
      before: {},
      after: {
        name: 'Odoo Production',
        keyPrefix: '0123456789abcdef',
        scopes: ['catalog:write'],
        expiresAt: '2026-10-24T03:00:00.000Z',
        issuedAt: '2026-09-24T03:00:00.000Z',
      },
      outboxEventId: 'key-event-1',
    });
  });

  it('records a revoked API key with its status change', async () => {
    const payload: ApiKeyRevokedEventV1 = {
      version: '1.0',
      actorUserId: 'admin-1',
      apiKeyId: 'key-1',
      name: 'Odoo Production',
      keyPrefix: '0123456789abcdef',
      revokedAt: '2026-09-25T00:00:00.000Z',
    };
    queueTenantEvent('key-event-2', 'tenant.api_key_revoked', payload);

    await service.processPendingEvents();

    expect(mockAuditLog.record).toHaveBeenCalledWith({
      tenantId: 'tenant-1',
      userId: 'admin-1',
      entityType: 'api_key',
      entityId: 'key-1',
      action: 'IAM_API_KEY_REVOKED',
      before: { status: 'ACTIVE' },
      after: {
        status: 'REVOKED',
        name: 'Odoo Production',
        keyPrefix: '0123456789abcdef',
        revokedAt: '2026-09-25T00:00:00.000Z',
      },
      outboxEventId: 'key-event-2',
    });
  });

  it('refuses to audit an API key event without a key id', async () => {
    queueTenantEvent('key-event-3', 'tenant.api_key_revoked', {
      version: '1.0',
      actorUserId: 'admin-1',
      name: 'Odoo Production',
      keyPrefix: '0123456789abcdef',
      revokedAt: '2026-09-25T00:00:00.000Z',
    });

    await expect(service.processPendingEvents()).resolves.toMatchObject({
      succeeded: 0,
      failed: 1,
    });
    expect(mockAuditLog.record).not.toHaveBeenCalled();
  });

  it('handles audit log failure by scheduling exponential retry', async () => {
    const payload: TenantStatusChangedEventV1 = {
      version: '1.0',
      tenantId: 'tenant-2',
      beforeStatus: 'SUSPENDED',
      afterStatus: 'ACTIVE',
      actorUserId: 'admin-1',
      actorEmail: 'admin@tenant-2.vn',
      restorationReason: 'Payment resolved in full',
      timestamp: '2026-09-14T00:00:00.000Z',
    };

    const claimedRow = {
      id: 'event-2',
      tenant_id: 'tenant-2',
      aggregate_type: 'tenant',
      aggregate_id: 'tenant-2',
      type: 'tenant.unsuspended',
      payload,
      attempts: 1,
    };

    mockTx.$queryRaw.mockImplementation(
      async (strings: TemplateStringsArray) => {
        if (strings[0]?.includes('set_config')) return [];
        return [claimedRow];
      },
    );
    mockAuditLog.record.mockRejectedValue(new Error('Mongo connection down'));

    const summary = await service.processPendingEvents(10);

    expect(summary).toEqual({
      processed: 1,
      succeeded: 0,
      failed: 1,
    });

    expect(mockTx.outboxEvent.update).toHaveBeenCalledWith({
      where: { id: 'event-2' },
      data: {
        attempts: 2,
        status: 'PENDING',
        lastError: 'Mongo connection down',
        availableAt: expect.any(Date),
      },
    });
  });

  it('marks event as FAILED when attempts reach limit', async () => {
    const payload: TenantStatusChangedEventV1 = {
      version: '1.0',
      tenantId: 'tenant-3',
      beforeStatus: 'ACTIVE',
      afterStatus: 'SUSPENDED',
      actorUserId: 'admin-1',
      actorEmail: 'admin@tenant-3.vn',
      reason: 'ADMIN_REQUEST',
      timestamp: '2026-09-14T00:00:00.000Z',
    };

    const claimedRow = {
      id: 'event-3',
      tenant_id: 'tenant-3',
      aggregate_type: 'tenant',
      aggregate_id: 'tenant-3',
      type: 'tenant.suspended',
      payload,
      attempts: 4,
    };

    mockTx.$queryRaw.mockImplementation(
      async (strings: TemplateStringsArray) => {
        if (strings[0]?.includes('set_config')) return [];
        return [claimedRow];
      },
    );
    mockAuditLog.record.mockRejectedValue(new Error('Persistent error'));

    const summary = await service.processPendingEvents(10);

    expect(summary.failed).toBe(1);
    expect(mockTx.outboxEvent.update).toHaveBeenCalledWith({
      where: { id: 'event-3' },
      data: {
        attempts: 5,
        status: 'FAILED',
        lastError: 'Persistent error',
        availableAt: expect.any(Date),
      },
    });
  });

  it('claims only the tenant event types it can audit so an older worker never fails newer events', async () => {
    await service.processPendingEvents(10);

    const claimCall = mockTx.$queryRaw.mock.calls.find(
      ([strings]: [TemplateStringsArray]) =>
        strings.join('?').includes('pending_candidates'),
    );
    expect(claimCall?.[0].join('?')).toMatch(/AND type = ANY\(\?\)/);
    expect([...(claimCall?.[1] ?? [])].sort()).toEqual([
      'tenant.api_key_issued',
      'tenant.api_key_revoked',
      'tenant.suspended',
      'tenant.unsuspended',
      'tenant.workspace_updated',
    ]);
  });

  it('manages polling lifecycle gracefully with bootstrap and shutdown hooks', () => {
    jest.useFakeTimers();
    try {
      const origEnv = process.env['NODE_ENV'];
      const origJestWorker = process.env['JEST_WORKER_ID'];
      delete process.env['JEST_WORKER_ID'];
      process.env['NODE_ENV'] = 'production';
      process.env['OUTBOX_POLL_INTERVAL_MS'] = '2000';

      const tickSpy = jest
        .spyOn(service, 'processPendingEvents')
        .mockResolvedValue({ processed: 0, succeeded: 0, failed: 0 });

      service.onApplicationBootstrap();
      jest.advanceTimersByTime(2000);
      expect(tickSpy).toHaveBeenCalled();

      service.onApplicationShutdown();
      tickSpy.mockClear();
      jest.advanceTimersByTime(4000);
      expect(tickSpy).not.toHaveBeenCalled();

      process.env['NODE_ENV'] = origEnv;
      if (origJestWorker) {
        process.env['JEST_WORKER_ID'] = origJestWorker;
      }
    } finally {
      jest.useRealTimers();
    }
  });
});
