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
        entityType: 'tenant',
        entityId: 'tenant-123',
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

    const errorSpy = jest.spyOn(
      (
        adapter as unknown as {
          logger: { error: (message: unknown) => void };
        }
      ).logger,
      'error',
    );

    await expect(
      adapter.record({
        tenantId: 'tenant-123',
        userId: 'user-456',
        entityType: 'tenant',
        entityId: 'tenant-123',
        action: 'TENANT_SUSPENDED',
        before: { status: 'ACTIVE' },
        after: { status: 'SUSPENDED', phone: '0901234567' },
      }),
    ).rejects.toMatchObject({
      code: 'PLATFORM.AUDIT_LOG_UNAVAILABLE',
    });

    expect(errorSpy).toHaveBeenCalledWith({
      event: 'AUDIT_LOG_PERSISTENCE_FAILED',
      reason: 'MONGODB_UNAVAILABLE',
      tenantId: 'tenant-123',
      userId: 'user-456',
      action: 'TENANT_SUSPENDED',
      entityType: 'tenant',
      entityId: 'tenant-123',
      outboxEventId: undefined,
    });
    expect(JSON.stringify(errorSpy.mock.calls)).not.toContain('0901234567');
  });

  it('persists the affected user as the audit entity', async () => {
    jest
      .spyOn(
        adapter as unknown as { ensureConnection: () => Promise<boolean> },
        'ensureConnection',
      )
      .mockResolvedValue(true);

    const mockSave = jest.fn().mockResolvedValue(undefined);
    const mockModel = jest.fn().mockImplementation(() => ({ save: mockSave }));
    (mongoose.models as Record<string, unknown>)['AuditLog'] = mockModel;

    await adapter.record({
      tenantId: 'tenant-123',
      userId: 'admin-456',
      entityType: 'user',
      entityId: 'staff-789',
      action: 'IAM_STAFF_PROFILE_UPDATED',
      before: { fullName: 'Old Name' },
      after: { fullName: 'New Name' },
      outboxEventId: 'outbox-profile-1',
    });

    expect(mockModel).toHaveBeenCalledWith(
      expect.objectContaining({
        entity_type: 'user',
        entity_id: 'staff-789',
        outbox_event_id: 'outbox-profile-1',
      }),
    );
    expect(mockSave).toHaveBeenCalledTimes(1);
  });
});
