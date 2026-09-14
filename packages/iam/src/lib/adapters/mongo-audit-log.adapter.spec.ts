import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import mongoose from 'mongoose';

import { MongoAuditLogAdapter } from './mongo-audit-log.adapter';

describe('MongoAuditLogAdapter', () => {
  let adapter: MongoAuditLogAdapter;
  let mockConfig: ConfigService;

  beforeEach(() => {
    mockConfig = new ConfigService({
      MONGO_URL: 'mongodb://localhost:27017/test_audit',
    });
    adapter = new MongoAuditLogAdapter(mockConfig);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('treats duplicate key error (code 11000) on outbox_event_id as idempotent success', async () => {
    jest
      .spyOn(
        adapter as unknown as { ensureConnection: () => Promise<boolean> },
        'ensureConnection',
      )
      .mockResolvedValue(true);

    const duplicateError = Object.assign(
      new Error('E11000 duplicate key error'),
      {
        code: 11000,
        name: 'MongoServerError',
      },
    );

    const mockSave = jest.fn().mockRejectedValue(duplicateError);
    const mockModel = jest.fn().mockImplementation(() => ({
      save: mockSave,
    }));

    (mongoose.models as Record<string, unknown>)['AuditLog'] = mockModel;

    await expect(
      adapter.record({
        tenantId: 'tenant-123',
        userId: 'user-456',
        action: 'TENANT_SUSPENDED',
        before: { status: 'ACTIVE' },
        after: { status: 'SUSPENDED' },
        outboxEventId: 'outbox-dup-1',
      }),
    ).resolves.toBeUndefined();

    expect(mockSave).toHaveBeenCalledTimes(1);
  });

  it('throws PLATFORM.AUDIT_LOG_UNAVAILABLE when Mongo is not connected', async () => {
    jest
      .spyOn(
        adapter as unknown as { ensureConnection: () => Promise<boolean> },
        'ensureConnection',
      )
      .mockResolvedValue(false);

    await expect(
      adapter.record({
        tenantId: 'tenant-123',
        userId: 'user-456',
        action: 'TENANT_SUSPENDED',
        before: { status: 'ACTIVE' },
        after: { status: 'SUSPENDED' },
      }),
    ).rejects.toMatchObject({
      code: 'PLATFORM.AUDIT_LOG_UNAVAILABLE',
    });
  });
});
