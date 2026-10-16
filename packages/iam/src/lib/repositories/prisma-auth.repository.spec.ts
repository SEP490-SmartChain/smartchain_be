import { randomUUID } from 'node:crypto';

import type { PrismaService } from '@orca/db';

import type { AuthOwner, AuthSession } from '../domain/auth.types';
import { PrismaAuthRepository } from './prisma-auth.repository';

type RoleGrantFixture = {
  readonly role: {
    readonly code: string;
    readonly permissions: readonly {
      readonly permission: { readonly code: string };
    }[];
  };
};

type TransactionMock = {
  platformUser: { findFirst: jest.Mock };
  user: { findFirst: jest.Mock; updateMany: jest.Mock };
  refreshToken: {
    create: jest.Mock;
    findFirst: jest.Mock;
    updateMany: jest.Mock;
  };
};

function platformUserFixture(
  roleGrants: readonly RoleGrantFixture[],
  status = 'ACTIVE',
) {
  return {
    id: randomUUID(),
    email: 'platform@example.test',
    fullName: 'Platform Admin',
    phone: '0901234567',
    avatarUrl: 'platform/users/platform-user/avatars/avatar.webp',
    status,
    roleGrants,
    warehouseAssignments: [],
  };
}

function tenantUserFixture(
  roles: readonly {
    readonly role: {
      readonly code: string;
      readonly permissions: readonly {
        readonly permission: { readonly code: string };
      }[];
    };
  }[],
) {
  return {
    id: randomUUID(),
    tenantId: randomUUID(),
    email: 'staff@example.test',
    fullName: 'Test Staff',
    phone: null,
    avatarUrl: null,
    status: 'ACTIVE',
    tenant: { status: 'ACTIVE', deletedAt: null },
    roles,
  };
}

describe('PrismaAuthRepository', () => {
  const tenantId = randomUUID();
  const sessionId = randomUUID();
  const now = new Date('2026-09-06T00:00:00Z');
  const session: AuthSession = {
    id: sessionId,
    tokenHash: 'test-token-hash',
    expiresAt: new Date(now.getTime() + 100000),
    rememberSession: false,
  };
  const platformOwner: AuthOwner = { userId: randomUUID(), tenantId: null };
  const tenantOwner: AuthOwner = { userId: randomUUID(), tenantId };

  let tx: TransactionMock;
  let db: { withTenant: jest.Mock; withPlatformUser: jest.Mock };
  let repo: PrismaAuthRepository;

  beforeEach(() => {
    tx = {
      platformUser: { findFirst: jest.fn() },
      user: {
        findFirst: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      refreshToken: {
        create: jest.fn().mockResolvedValue(undefined),
        findFirst: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    db = {
      withTenant: jest.fn((_id: string, fn: (t: TransactionMock) => unknown) =>
        fn(tx),
      ),
      withPlatformUser: jest.fn(
        (_id: string, fn: (t: TransactionMock) => unknown) => fn(tx),
      ),
    };
    repo = new PrismaAuthRepository(db as unknown as PrismaService);
  });

  describe('platform owner', () => {
    it('reloads current assignments on every session authentication', async () => {
      const account = platformUserFixture([
        { role: { code: 'WAREHOUSE_MANAGER', permissions: [] } },
      ]);
      tx.refreshToken.findFirst.mockResolvedValue(session);
      tx.platformUser.findFirst
        .mockResolvedValueOnce({
          ...account,
          warehouseAssignments: [{ warehouseId: 'warehouse-1' }],
        })
        .mockResolvedValueOnce(account);
      await expect(
        repo.findSession(platformOwner, session.id, now),
      ).resolves.toMatchObject({ user: { warehouseIds: ['warehouse-1'] } });
      await expect(
        repo.findSession(platformOwner, session.id, now),
      ).resolves.toMatchObject({ user: { warehouseIds: [] } });
      expect(tx.platformUser.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          include: expect.objectContaining({
            warehouseAssignments: {
              where: { revokedAt: null },
              select: { warehouseId: true },
            },
          }),
        }),
      );
    });
    it('grants exactly the active ORCA roles and their permissions and persists the session', async () => {
      tx.platformUser.findFirst.mockResolvedValue(
        platformUserFixture([
          {
            role: {
              code: 'ORCA_ADMIN',
              permissions: [{ permission: { code: 'role.assign' } }],
            },
          },
        ]),
      );

      const profile = await repo.createSession(platformOwner, session, now);

      expect(profile.roles).toEqual(['ORCA_ADMIN']);
      expect(profile.roles).not.toContain('SUPER_ADMIN');
      expect(profile.permissions).toEqual(['role.assign']);
      expect(profile.tenantId).toBeNull();
      expect(profile.actorScope).toBe('PLATFORM');
      expect(profile.phone).toBe('0901234567');
      expect(profile.avatarUrl).toBe(
        'platform/users/platform-user/avatars/avatar.webp',
      );
      expect(tx.refreshToken.create).toHaveBeenCalledTimes(1);
      expect(tx.refreshToken.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          userId: null,
          tenantId: null,
          platformUserId: platformOwner.userId,
        }),
      });
    });

    it('reads grants inside the transaction-local app.platform_user context and only active grants', async () => {
      tx.platformUser.findFirst.mockResolvedValue(platformUserFixture([]));

      await expect(
        repo.createSession(platformOwner, session, now),
      ).rejects.toMatchObject({ code: 'AUTH.FORBIDDEN' });

      expect(db.withPlatformUser).toHaveBeenCalledWith(
        platformOwner.userId,
        expect.any(Function),
      );
      expect(tx.platformUser.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: platformOwner.userId, deletedAt: null },
          include: expect.objectContaining({
            roleGrants: expect.objectContaining({
              where: { revokedAt: null, role: { deletedAt: null } },
            }),
          }),
        }),
      );
    });

    it('rejects with AUTH.FORBIDDEN and persists no session when the platform account has zero grants', async () => {
      tx.platformUser.findFirst.mockResolvedValue(platformUserFixture([]));

      await expect(
        repo.createSession(platformOwner, session, now),
      ).rejects.toMatchObject({ code: 'AUTH.FORBIDDEN' });

      expect(tx.refreshToken.create).not.toHaveBeenCalled();
    });

    it('rejects with AUTH.FORBIDDEN and persists no session when the only grant is revoked', async () => {
      // The reader only selects `revokedAt: null`, so a revoked-only account
      // surfaces zero grants and must be denied.
      tx.platformUser.findFirst.mockResolvedValue(platformUserFixture([]));

      await expect(
        repo.createSession(platformOwner, session, now),
      ).rejects.toMatchObject({ code: 'AUTH.FORBIDDEN' });

      expect(tx.refreshToken.create).not.toHaveBeenCalled();
    });

    it('denies a previously issued platform session once it has no active grant', async () => {
      tx.refreshToken.findFirst.mockResolvedValue({ id: sessionId });
      tx.platformUser.findFirst.mockResolvedValue(platformUserFixture([]));

      await expect(
        repo.findSession(platformOwner, sessionId, now),
      ).rejects.toMatchObject({ code: 'AUTH.FORBIDDEN' });
    });

    it('serves a platform session while an active grant exists', async () => {
      tx.refreshToken.findFirst.mockResolvedValue({ id: sessionId });
      tx.platformUser.findFirst.mockResolvedValue(
        platformUserFixture([
          {
            role: {
              code: 'WAREHOUSE_MANAGER',
              permissions: [{ permission: { code: 'audit.read' } }],
            },
          },
        ]),
      );

      const { user } = await repo.findSession(platformOwner, sessionId, now);

      expect(user.roles).toEqual(['WAREHOUSE_MANAGER']);
    });

    it('re-reads active warehouse assignments on each authenticated request', async () => {
      tx.refreshToken.findFirst.mockResolvedValue({ id: sessionId });
      const warehouseId = '00000000-0000-4000-8000-000000000009';
      const fixture = platformUserFixture([
        { role: { code: 'WAREHOUSE_STAFF', permissions: [] } },
      ]);
      tx.platformUser.findFirst.mockResolvedValue({
        ...fixture,
        warehouseAssignments: [{ warehouseId }],
      });

      const first = await repo.findSession(platformOwner, sessionId, now);
      tx.platformUser.findFirst.mockResolvedValue(fixture);
      const afterRevocation = await repo.findSession(
        platformOwner,
        sessionId,
        now,
      );

      expect(first.user.warehouseIds).toEqual([warehouseId]);
      expect(afterRevocation.user.warehouseIds).toEqual([]);
      expect(tx.platformUser.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          include: expect.objectContaining({
            warehouseAssignments: {
              where: { revokedAt: null },
              select: { warehouseId: true },
            },
          }),
        }),
      );
    });

    it('rejects with AUTH.FORBIDDEN when the only grant code is unknown', async () => {
      tx.platformUser.findFirst.mockResolvedValue(
        platformUserFixture([{ role: { code: 'ORCA_ROOT', permissions: [] } }]),
      );

      await expect(
        repo.createSession(platformOwner, session, now),
      ).rejects.toMatchObject({ code: 'AUTH.FORBIDDEN' });

      expect(tx.refreshToken.create).not.toHaveBeenCalled();
    });

    it('deduplicates repeated grants of the same role code', async () => {
      tx.platformUser.findFirst.mockResolvedValue(
        platformUserFixture([
          {
            role: {
              code: 'WAREHOUSE_STAFF',
              permissions: [{ permission: { code: 'inventory.read' } }],
            },
          },
          {
            role: {
              code: 'WAREHOUSE_STAFF',
              permissions: [{ permission: { code: 'inventory.read' } }],
            },
          },
        ]),
      );

      const profile = await repo.createSession(platformOwner, session, now);

      expect(profile.roles).toEqual(['WAREHOUSE_STAFF']);
      expect(profile.permissions).toEqual(['inventory.read']);
    });

    it('rejects with AUTH.ACCOUNT_SUSPENDED and persists no session when the platform account is not active', async () => {
      tx.platformUser.findFirst.mockResolvedValue(
        platformUserFixture(
          [
            {
              role: {
                code: 'ORCA_ADMIN',
                permissions: [{ permission: { code: 'role.assign' } }],
              },
            },
          ],
          'LOCKED',
        ),
      );

      await expect(
        repo.createSession(platformOwner, session, now),
      ).rejects.toMatchObject({ code: 'AUTH.ACCOUNT_SUSPENDED' });

      expect(tx.refreshToken.create).not.toHaveBeenCalled();
    });

    it('rejects a platform session when a seller role is mixed with a platform grant', async () => {
      tx.platformUser.findFirst.mockResolvedValue(
        platformUserFixture([
          {
            role: {
              code: 'ORCA_ADMIN',
              permissions: [{ permission: { code: 'role.assign' } }],
            },
          },
          { role: { code: 'SELLER_OWNER', permissions: [] } },
        ]),
      );

      await expect(
        repo.createSession(platformOwner, session, now),
      ).rejects.toMatchObject({ code: 'AUTH.FORBIDDEN' });
      expect(tx.refreshToken.create).not.toHaveBeenCalled();
    });

    it('denies the platform session when the only grant is a seller role', async () => {
      tx.platformUser.findFirst.mockResolvedValue(
        platformUserFixture([
          { role: { code: 'SELLER_OWNER', permissions: [] } },
        ]),
      );

      await expect(
        repo.createSession(platformOwner, session, now),
      ).rejects.toMatchObject({ code: 'AUTH.FORBIDDEN' });
      expect(tx.refreshToken.create).not.toHaveBeenCalled();
    });

    it('invalidates an existing platform session when a cross-scope grant appears', async () => {
      tx.refreshToken.findFirst.mockResolvedValue({ id: sessionId });
      tx.platformUser.findFirst.mockResolvedValue(
        platformUserFixture([
          { role: { code: 'ORCA_ADMIN', permissions: [] } },
          { role: { code: 'SELLER_OWNER', permissions: [] } },
        ]),
      );

      await expect(
        repo.findSession(platformOwner, sessionId, now),
      ).rejects.toMatchObject({ code: 'AUTH.FORBIDDEN' });
    });
  });

  describe('tenant owner', () => {
    it.each(['SELLER_OWNER', 'SELLER_STAFF'])(
      'returns live service state to %s without disabling the authenticated session',
      async (role) => {
        const account = tenantUserFixture([
          { role: { code: role, permissions: [] } },
        ]);
        tx.refreshToken.findFirst.mockResolvedValue(session);
        tx.user.findFirst.mockResolvedValue({
          ...account,
          tenant: { ...account.tenant, serviceStatus: 'PENDING_ACTIVATION' },
        });
        await expect(
          repo.findSession(tenantOwner, sessionId, now),
        ).resolves.toMatchObject({
          user: { roles: [role], serviceStatus: 'PENDING_ACTIVATION' },
        });
        tx.user.findFirst.mockResolvedValue({
          ...account,
          tenant: { ...account.tenant, serviceStatus: 'SUSPENDED' },
        });
        await expect(
          repo.findSession(tenantOwner, sessionId, now),
        ).resolves.toMatchObject({ user: { serviceStatus: 'SUSPENDED' } });
      },
    );
    it('keeps mapping granted tenant roles and their permissions', async () => {
      tx.user.findFirst.mockResolvedValue(
        tenantUserFixture([
          {
            role: {
              code: 'DISPATCHER',
              permissions: [{ permission: { code: 'orders.read' } }],
            },
          },
        ]),
      );

      const profile = await repo.createSession(tenantOwner, session, now);

      expect(profile.roles).toEqual(['DISPATCHER']);
      expect(profile.permissions).toEqual(['orders.read']);
      expect(profile.actorScope).toBe('TENANT');
      expect(db.withTenant).toHaveBeenCalledWith(
        tenantId,
        expect.any(Function),
      );
      expect(db.withPlatformUser).not.toHaveBeenCalled();
    });

    it('rejects a tenant session when a platform role is mixed with a tenant grant', async () => {
      tx.user.findFirst.mockResolvedValue(
        tenantUserFixture([
          {
            role: {
              code: 'DISPATCHER',
              permissions: [{ permission: { code: 'orders.read' } }],
            },
          },
          {
            role: {
              code: 'ORCA_ADMIN',
              permissions: [{ permission: { code: 'role.assign' } }],
            },
          },
        ]),
      );

      await expect(
        repo.createSession(tenantOwner, session, now),
      ).rejects.toMatchObject({ code: 'AUTH.FORBIDDEN' });
      expect(tx.refreshToken.create).not.toHaveBeenCalled();
    });

    it('denies the tenant session when the only role is an ORCA platform role', async () => {
      tx.user.findFirst.mockResolvedValue(
        tenantUserFixture([{ role: { code: 'ORCA_ADMIN', permissions: [] } }]),
      );

      await expect(
        repo.createSession(tenantOwner, session, now),
      ).rejects.toMatchObject({ code: 'AUTH.FORBIDDEN' });
      expect(tx.refreshToken.create).not.toHaveBeenCalled();
    });

    it('rejects with AUTH.FORBIDDEN and persists no session when the tenant account has no role', async () => {
      tx.user.findFirst.mockResolvedValue(tenantUserFixture([]));

      await expect(
        repo.createSession(tenantOwner, session, now),
      ).rejects.toMatchObject({ code: 'AUTH.FORBIDDEN' });

      expect(tx.refreshToken.create).not.toHaveBeenCalled();
    });
  });
});
