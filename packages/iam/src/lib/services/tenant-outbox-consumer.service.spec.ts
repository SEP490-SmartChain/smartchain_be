import 'reflect-metadata';
import type { PrismaService } from '@smartchain/db';

import type { AuditLogPort } from '../ports/audit-log.port';
import { TenantOutboxConsumerService } from './tenant-outbox-consumer.service';

describe('TenantOutboxConsumerService', () => {
  let service: TenantOutboxConsumerService;
  let mockPrisma: {
    outboxEvent: {
      findMany: jest.Mock;
      update: jest.Mock;
    };
  };
  let mockAuditLog: jest.Mocked<AuditLogPort>;

  beforeEach(() => {
    mockPrisma = {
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

  it('processes pending tenant events and marks them as PUBLISHED', async () => {
    const event = {
      id: 'event-1',
      tenantId: 'tenant-1',
      aggregateType: 'tenant',
      aggregateId: 'tenant-1',
      type: 'tenant.suspended',
      payload: {
        actorUserId: 'admin-1',
        beforeStatus: 'ACTIVE',
        afterStatus: 'SUSPENDED',
        reason: 'PAYMENT_DEFAULT',
        internalNote: 'Non-payment notice 30 days',
      },
      status: 'PENDING',
      attempts: 0,
      availableAt: new Date(),
      createdAt: new Date(),
    };

    mockPrisma.outboxEvent.findMany.mockResolvedValue([event]);
    mockPrisma.outboxEvent.update.mockResolvedValue({});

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
      }),
    );

    expect(mockPrisma.outboxEvent.update).toHaveBeenCalledWith({
      where: { id: 'event-1' },
      data: {
        status: 'PUBLISHED',
        publishedAt: expect.any(Date),
        lastError: null,
      },
    });
  });

  it('handles audit log failure by scheduling exponential retry', async () => {
    const event = {
      id: 'event-2',
      tenantId: 'tenant-2',
      aggregateType: 'tenant',
      aggregateId: 'tenant-2',
      type: 'tenant.unsuspended',
      payload: {
        actorUserId: 'admin-1',
        beforeStatus: 'SUSPENDED',
        afterStatus: 'ACTIVE',
        restorationReason: 'Payment resolved in full',
      },
      status: 'PENDING',
      attempts: 1,
      availableAt: new Date(),
      createdAt: new Date(),
    };

    mockPrisma.outboxEvent.findMany.mockResolvedValue([event]);
    mockAuditLog.record.mockRejectedValue(new Error('Mongo connection down'));
    mockPrisma.outboxEvent.update.mockResolvedValue({});

    const summary = await service.processPendingEvents(10);

    expect(summary).toEqual({
      processed: 1,
      succeeded: 0,
      failed: 1,
    });

    expect(mockPrisma.outboxEvent.update).toHaveBeenCalledWith({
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
    const event = {
      id: 'event-3',
      tenantId: 'tenant-3',
      aggregateType: 'tenant',
      aggregateId: 'tenant-3',
      type: 'tenant.suspended',
      payload: {
        beforeStatus: 'ACTIVE',
        afterStatus: 'SUSPENDED',
        reason: 'ADMIN_REQUEST',
      },
      status: 'PENDING',
      attempts: 4,
      availableAt: new Date(),
      createdAt: new Date(),
    };

    mockPrisma.outboxEvent.findMany.mockResolvedValue([event]);
    mockAuditLog.record.mockRejectedValue(new Error('Persistent error'));
    mockPrisma.outboxEvent.update.mockResolvedValue({});

    const summary = await service.processPendingEvents(10);

    expect(summary.failed).toBe(1);
    expect(mockPrisma.outboxEvent.update).toHaveBeenCalledWith({
      where: { id: 'event-3' },
      data: {
        attempts: 5,
        status: 'FAILED',
        lastError: 'Persistent error',
        availableAt: expect.any(Date),
      },
    });
  });
});
