import type { Prisma } from '@prisma/client';

import { PrismaService } from '@orca/db';

import { PrismaStaffAccountRepository } from './prisma-staff-account.repository';

const tenantId = '00000000-0000-4000-8000-000000000001';
const actorUserId = '00000000-0000-4000-8000-000000000002';
const targetUserId = '00000000-0000-4000-8000-000000000003';
const roleId = '00000000-0000-4000-8000-000000000004';
const changedAt = new Date('2026-09-11T02:00:00.000Z');
const createdAt = new Date('2026-09-01T02:00:00.000Z');
const current: Prisma.UserGetPayload<{
  include: { roles: { include: { role: true } } };
}> = {
  id: targetUserId,
  tenantId,
  email: 'staff@example.test',
  passwordHash: 'not-returned-by-the-repository',
  googleSub: null,
  version: 1,
  fullName: 'Test Staff',
  phone: '0987654321',
  avatarUrl: 'https://cdn.example.test/staff.webp',
  status: 'ACTIVE',
  emailVerifiedAt: createdAt,
  lastLoginAt: createdAt,
  createdAt,
  updatedAt: createdAt,
  deletedAt: null,
  roles: [
    {
      userId: targetUserId,
      tenantId,
      roleId,
      createdAt,
      updatedAt: createdAt,
      role: {
        id: roleId,
        code: 'DISPATCHER',
        name: 'Dispatcher',
        description: null,
        createdAt,
        updatedAt: createdAt,
        deletedAt: null,
      },
    },
  ],
};

function harness() {
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([{ id: targetUserId }]),
    user: {
      findFirst: jest.fn().mockResolvedValue(current),
      findMany: jest.fn(),
      update: jest.fn().mockResolvedValue({ ...current, status: 'LOCKED' }),
    },
    platformUser: { findFirst: jest.fn(), update: jest.fn() },
    refreshToken: { updateMany: jest.fn().mockResolvedValue({ count: 2 }) },
    outboxEvent: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },
  };
  const withTenant = jest.fn(
    async (
      _tenantId: string,
      operation: (transaction: Prisma.TransactionClient) => Promise<unknown>,
    ) => operation(tx as unknown as Prisma.TransactionClient),
  );
  const withOrcaContext = jest.fn(
    async (
      _ctx: unknown,
      operation: (transaction: Prisma.TransactionClient) => Promise<unknown>,
    ) => operation(tx as unknown as Prisma.TransactionClient),
  );
  const db = { withTenant, withOrcaContext } as unknown as PrismaService;

  return {
    tx,
    withTenant,
    withOrcaContext,
    repository: new PrismaStaffAccountRepository(db),
  };
}

describe('PrismaStaffAccountRepository.changeStatus', () => {
  it('locks the user, revokes all active sessions and writes an audit outbox event atomically', async () => {
    const h = harness();

    await expect(
      h.repository.changeStatus({
        tenantId,
        actorUserId,
        targetUserId,
        status: 'LOCKED',
        changedAt,
      }),
    ).resolves.toMatchObject({
      userId: targetUserId,
      phone: current.phone,
      avatarUrl: current.avatarUrl,
      status: 'LOCKED',
    });

    expect(h.withOrcaContext).toHaveBeenCalledWith(
      expect.objectContaining({
        actorScope: 'TENANT',
        sellerUserId: actorUserId,
        tenantId,
        action: 'staff.update',
      }),
      expect.any(Function),
    );
    expect(h.tx.user.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: targetUserId, tenantId, deletedAt: null },
      }),
    );
    expect(h.tx.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: targetUserId },
        data: { status: 'LOCKED' },
      }),
    );
    expect(h.tx.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { tenantId, userId: targetUserId, revokedAt: null },
      data: { revokedAt: changedAt },
    });
    expect(h.tx.outboxEvent.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          tenantId,
          aggregateType: 'user',
          aggregateId: targetUserId,
          type: 'user.account_locked',
          payload: {
            actorUserId,
            beforeStatus: 'ACTIVE',
            afterStatus: 'LOCKED',
            changedAt: changedAt.toISOString(),
          },
        }),
      ],
    });
  });

  it('drops an ORCA/PLATFORM role code from a tenant staff record', async () => {
    const h = harness();
    const withOrcaRole = {
      ...current,
      status: 'LOCKED' as const,
      roles: [
        ...current.roles,
        {
          userId: targetUserId,
          tenantId,
          roleId: '00000000-0000-4000-8000-000000000006',
          createdAt,
          updatedAt: createdAt,
          role: {
            id: '00000000-0000-4000-8000-000000000006',
            code: 'ORCA_ADMIN',
            name: 'ORCA Admin',
            description: null,
            createdAt,
            updatedAt: createdAt,
            deletedAt: null,
          },
        },
      ],
    };
    h.tx.user.findFirst.mockResolvedValue(withOrcaRole);
    h.tx.user.update.mockResolvedValue(withOrcaRole);

    const result = await h.repository.changeStatus({
      tenantId,
      actorUserId,
      targetUserId,
      status: 'LOCKED',
      changedAt,
    });

    expect(result?.roles).toEqual(['DISPATCHER']);
  });

  it('unlocks the user without revoking sessions and records the status transition', async () => {
    const h = harness();
    h.tx.user.findFirst.mockResolvedValue({ ...current, status: 'LOCKED' });
    h.tx.user.update.mockResolvedValue({ ...current, status: 'ACTIVE' });

    await h.repository.changeStatus({
      tenantId,
      actorUserId,
      targetUserId,
      status: 'ACTIVE',
      changedAt,
    });

    expect(h.tx.refreshToken.updateMany).not.toHaveBeenCalled();
    expect(h.tx.outboxEvent.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ type: 'user.account_unlocked' })],
    });
  });

  it('returns null without side effects when RLS cannot find the target user', async () => {
    const h = harness();
    h.tx.user.findFirst.mockResolvedValue(null);

    await expect(
      h.repository.changeStatus({
        tenantId,
        actorUserId,
        targetUserId,
        status: 'LOCKED',
        changedAt,
      }),
    ).resolves.toBeNull();

    expect(h.tx.user.update).not.toHaveBeenCalled();
    expect(h.tx.refreshToken.updateMany).not.toHaveBeenCalled();
    expect(h.tx.outboxEvent.createMany).not.toHaveBeenCalled();
  });

  describe('updateProfile', () => {
    it('persists a platform avatar with an atomic platform audit event and returns no credentials', async () => {
      const h = harness();
      const avatarUrl = `platform/users/${actorUserId}/avatars/avatar.webp`;
      const platform = {
        ...current,
        id: actorUserId,
        avatarUrl: null,
        roleGrants: [{ role: { code: 'WAREHOUSE_MANAGER' } }],
      };
      h.tx.platformUser.findFirst.mockResolvedValue(platform);
      h.tx.platformUser.update.mockResolvedValue({ ...platform, avatarUrl });

      const result = await h.repository.updateProfile({
        tenantId: null,
        actorUserId,
        targetUserId: actorUserId,
        avatarUrl,
        updatedAt: changedAt,
      });

      expect(result).toMatchObject({
        userId: actorUserId,
        avatarUrl,
        roles: ['WAREHOUSE_MANAGER'],
      });
      expect(result).not.toHaveProperty('passwordHash');
      expect(h.withOrcaContext).toHaveBeenCalledWith(
        {
          actorScope: 'PLATFORM',
          platformUserId: actorUserId,
          action: 'profile.update',
        },
        expect.any(Function),
      );
      expect(h.tx.user.update).not.toHaveBeenCalled();
      expect(h.tx.outboxEvent.createMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({
            ownerScope: 'PLATFORM',
            tenantId: null,
            aggregateType: 'platform_user',
            aggregateId: actorUserId,
            type: 'platform_user.profile_updated',
          }),
        ],
      });
    });

    it('rejects attempts to update another platform user before opening a transaction', async () => {
      const h = harness();
      await expect(
        h.repository.updateProfile({
          tenantId: null,
          actorUserId,
          targetUserId,
          fullName: 'Other User',
          updatedAt: changedAt,
        }),
      ).rejects.toMatchObject({ code: 'AUTH.FORBIDDEN' });
      expect(h.withOrcaContext).not.toHaveBeenCalled();
    });

    it('updates fullName, phone, and avatarUrl and emits profile_updated event', async () => {
      const h = harness();
      h.tx.user.findFirst.mockResolvedValue(current);
      const updatedUser = {
        ...current,
        fullName: 'New Name',
        phone: '0912345678',
        avatarUrl: 'https://cdn.example.test/new.png',
      };
      h.tx.user.update.mockResolvedValue(updatedUser);

      const result = await h.repository.updateProfile({
        tenantId,
        actorUserId,
        targetUserId,
        fullName: 'New Name',
        phone: '0912345678',
        avatarUrl: 'https://cdn.example.test/new.png',
        updatedAt: changedAt,
      });

      expect(result).toMatchObject({
        userId: targetUserId,
        fullName: 'New Name',
        phone: '0912345678',
        avatarUrl: 'https://cdn.example.test/new.png',
      });
      expect(h.tx.$queryRaw).toHaveBeenCalledTimes(1);
      expect(h.tx.user.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: targetUserId },
          data: {
            fullName: 'New Name',
            phone: '0912345678',
            avatarUrl: 'https://cdn.example.test/new.png',
          },
        }),
      );
      expect(h.tx.outboxEvent.createMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({
            tenantId,
            aggregateType: 'user',
            aggregateId: targetUserId,
            type: 'user.profile_updated',
            payload: {
              version: '1.0',
              actorUserId,
              targetUserId,
              before: {
                fullName: current.fullName,
                phone: current.phone,
                avatarUrl: current.avatarUrl,
              },
              after: {
                fullName: 'New Name',
                phone: '0912345678',
                avatarUrl: 'https://cdn.example.test/new.png',
              },
              updatedAt: changedAt.toISOString(),
            },
          }),
        ],
      });
    });

    it('runs under staff.update when the actor edits another user profile', async () => {
      const h = harness();

      await h.repository.updateProfile({
        tenantId,
        actorUserId,
        targetUserId,
        fullName: 'Edited By Owner',
        updatedAt: changedAt,
      });

      expect(h.withOrcaContext).toHaveBeenCalledWith(
        expect.objectContaining({
          actorScope: 'TENANT',
          sellerUserId: actorUserId,
          tenantId,
          action: 'staff.update',
        }),
        expect.any(Function),
      );
    });

    it('runs under profile.update, not staff.update, when the actor edits their own profile', async () => {
      const h = harness();

      await h.repository.updateProfile({
        tenantId,
        actorUserId: targetUserId,
        targetUserId,
        fullName: 'Edited By Self',
        updatedAt: changedAt,
      });

      expect(h.withOrcaContext).toHaveBeenCalledWith(
        expect.objectContaining({
          actorScope: 'TENANT',
          sellerUserId: targetUserId,
          tenantId,
          action: 'profile.update',
        }),
        expect.any(Function),
      );
      expect(h.withOrcaContext).not.toHaveBeenCalledWith(
        expect.objectContaining({ action: 'staff.update' }),
        expect.any(Function),
      );
    });

    it('returns current staff account without updating when no attributes changed', async () => {
      const h = harness();
      h.tx.user.findFirst.mockResolvedValue(current);

      const result = await h.repository.updateProfile({
        tenantId,
        actorUserId,
        targetUserId,
        fullName: current.fullName,
        phone: current.phone,
        avatarUrl: current.avatarUrl,
        updatedAt: changedAt,
      });

      expect(result).toMatchObject({
        userId: targetUserId,
        fullName: current.fullName,
      });
      expect(h.tx.user.update).not.toHaveBeenCalled();
      expect(h.tx.outboxEvent.createMany).not.toHaveBeenCalled();
    });

    it('returns null without reading or writing when the target row cannot be locked', async () => {
      const h = harness();
      h.tx.$queryRaw.mockResolvedValue([]);

      await expect(
        h.repository.updateProfile({
          tenantId,
          actorUserId,
          targetUserId,
          fullName: 'New Name',
          updatedAt: changedAt,
        }),
      ).resolves.toBeNull();

      expect(h.tx.user.findFirst).not.toHaveBeenCalled();
      expect(h.tx.user.update).not.toHaveBeenCalled();
      expect(h.tx.outboxEvent.createMany).not.toHaveBeenCalled();
    });
  });
});
