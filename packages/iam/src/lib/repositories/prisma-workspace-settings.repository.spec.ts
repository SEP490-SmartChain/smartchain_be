import 'reflect-metadata';
import type { PrismaService } from '@smartchain/db';

import { PrismaWorkspaceSettingsRepository } from './prisma-workspace-settings.repository';

const tenantId = '00000000-0000-4000-8000-000000000001';
const updatedAt = new Date('2026-09-22T00:00:00.000Z');

function harness() {
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([{ id: tenantId }]),
    tenant: {
      findFirst: jest.fn().mockResolvedValue({
        id: tenantId,
        name: 'Old Workspace',
        updatedAt: new Date('2026-09-21T00:00:00.000Z'),
      }),
      update: jest.fn().mockResolvedValue({}),
    },
    tenantSetting: {
      findFirst: jest.fn().mockResolvedValue({ value: 'old-logo-key' }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      upsert: jest.fn().mockResolvedValue({}),
    },
    outboxEvent: {
      createMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const prisma = {
    withTenant: jest.fn(
      async (_tenantId: string, callback: (client: typeof tx) => unknown) =>
        callback(tx),
    ),
    withOrcaContext: jest.fn(
      async (_ctx: unknown, callback: (client: typeof tx) => unknown) =>
        callback(tx),
    ),
  };
  return {
    tx,
    repository: new PrismaWorkspaceSettingsRepository(
      prisma as unknown as PrismaService,
    ),
  };
}

describe('PrismaWorkspaceSettingsRepository', () => {
  it('updates tenant identity and writes the audit outbox event atomically', async () => {
    const h = harness();
    const logoKey = `tenants/${tenantId}/workspace/logo/new-logo.webp`;

    await expect(
      h.repository.update({
        tenantId,
        actorUserId: 'admin-1',
        name: 'New Workspace',
        logoKey,
        updatedAt,
      }),
    ).resolves.toEqual({
      tenantId,
      name: 'New Workspace',
      logoKey,
      updatedAt,
    });

    expect(h.tx.tenant.update).toHaveBeenCalledWith({
      where: { id: tenantId },
      data: { name: 'New Workspace', updatedAt },
    });
    expect(h.tx.tenantSetting.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ value: logoKey }),
        update: expect.objectContaining({ value: logoKey, deletedAt: null }),
      }),
    );
    expect(h.tx.outboxEvent.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          tenantId,
          aggregateType: 'tenant',
          type: 'tenant.workspace_updated',
          status: 'PENDING',
          payload: expect.objectContaining({
            version: '1.0',
            actorUserId: 'admin-1',
            before: { name: 'Old Workspace', logoKey: 'old-logo-key' },
            after: { name: 'New Workspace', logoKey },
          }),
        }),
      ],
    });
  });

  it('does not create an audit event for a no-op update', async () => {
    const h = harness();

    await h.repository.update({
      tenantId,
      actorUserId: 'admin-1',
      updatedAt,
    });

    expect(h.tx.tenant.update).not.toHaveBeenCalled();
    expect(h.tx.outboxEvent.createMany).not.toHaveBeenCalled();
  });
});
