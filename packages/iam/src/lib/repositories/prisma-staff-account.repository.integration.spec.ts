import { randomUUID, createHash } from 'node:crypto';

import { PrismaClient } from '@prisma/client';
import { PrismaService } from '@smartchain/db';

import { PrismaStaffAccountRepository } from './prisma-staff-account.repository';

jest.setTimeout(30000);

function requiredTestUrl(name: string): string {
  const value = process.env[name];
  if (!value || !new URL(value).pathname.endsWith('_test'))
    throw new Error(`${name} must point to a dedicated *_test database`);
  return value;
}

describe('PrismaStaffAccountRepository (Integration)', () => {
  let ownerDb: PrismaClient;
  let db: PrismaService;
  let repository: PrismaStaffAccountRepository;

  beforeAll(async () => {
    ownerDb = new PrismaClient({
      datasources: { db: { url: requiredTestUrl('AUTH_TEST_OWNER_URL') } },
    });
    db = new PrismaService({
      datasources: { db: { url: requiredTestUrl('AUTH_TEST_APP_URL') } },
    });
    repository = new PrismaStaffAccountRepository(db);
  });

  afterAll(async () => {
    await db.$disconnect();
    await ownerDb.$disconnect();
  });

  describe('acceptInvitation (Concurrency & RLS)', () => {
    it('should atomicially consume the token and block concurrent requests', async () => {
      // 1. Setup Tenant and PENDING User
      const tenantId = randomUUID();
      const userId = randomUUID();
      const rawToken = `${tenantId}.${randomUUID()}`;
      const tokenHash = createHash('sha256').update(rawToken).digest('hex');

      await ownerDb.tenant.create({
        data: {
          id: tenantId,
          slug: `slug-${randomUUID().slice(0, 6)}`,
          name: 'Test Tenant',
          status: 'ACTIVE',
        },
      });

      await ownerDb.user.create({
        data: {
          id: userId,
          tenantId,
          email: `test-${randomUUID()}@example.com`,
          fullName: 'Pending User',
          passwordHash: '',
          status: 'PENDING',
        },
      });

      await ownerDb.userToken.create({
        data: {
          userId,
          tenantId,
          type: 'INVITATION',
          tokenHash,
          expiresAt: new Date(Date.now() + 86400000),
        },
      });

      // 2. Simulate concurrent consume using the app db (which requires RLS context)
      // wait, acceptInvitation doesn't use withTenant inside? Yes it does.
      const acceptedAt = new Date();
      const newPasswordHash = 'new-hashed-password';

      const results = await Promise.allSettled([
        repository.acceptInvitation({
          rawToken,
          passwordHash: newPasswordHash,
          acceptedAt,
        }),
        repository.acceptInvitation({
          rawToken,
          passwordHash: newPasswordHash,
          acceptedAt,
        }),
        repository.acceptInvitation({
          rawToken,
          passwordHash: newPasswordHash,
          acceptedAt,
        }),
      ]);

      // 3. Verify exactly ONE succeeded
      const successes = results.filter(
        (r) => r.status === 'fulfilled' && r.value !== null,
      );
      const nulls = results.filter(
        (r) => r.status === 'fulfilled' && r.value === null,
      );

      expect(successes).toHaveLength(1);
      expect(nulls).toHaveLength(2);

      // 4. Verify DB state
      const dbUser = await ownerDb.user.findUnique({ where: { id: userId } });
      expect(dbUser?.status).toBe('ACTIVE');
      expect(dbUser?.passwordHash).toBe(newPasswordHash);
    });
  });

  describe('user_permissions RLS isolation', () => {
    it('isolates user_permissions by tenantId under FORCE RLS', async () => {
      const tenantA = randomUUID();
      const tenantB = randomUUID();
      const userA = randomUUID();

      await ownerDb.tenant.createMany({
        data: [
          {
            id: tenantA,
            slug: `tA-${randomUUID().slice(0, 6)}`,
            name: 'Tenant A',
          },
          {
            id: tenantB,
            slug: `tB-${randomUUID().slice(0, 6)}`,
            name: 'Tenant B',
          },
        ],
      });

      await ownerDb.user.create({
        data: {
          id: userA,
          tenantId: tenantA,
          email: `a-${randomUUID()}@example.com`,
          fullName: 'A',
          passwordHash: '',
        },
      });

      // Insert permission for tenant A
      const perm = await ownerDb.permission.upsert({
        where: { code: 'inventory.manage' },
        create: { code: 'inventory.manage' },
        update: {},
      });
      await ownerDb.userPermission.create({
        data: {
          tenantId: tenantA,
          userId: userA,
          permissionId: perm.id,
        },
      });

      // Attempt to read it from Tenant B context using restricted role (db)
      const bPermissions = await db.withTenant(tenantB, async (tx) => {
        return tx.userPermission.findMany();
      });
      expect(bPermissions).toHaveLength(0); // isolated

      // Attempt to read it from Tenant A context
      const aPermissions = await db.withTenant(tenantA, async (tx) => {
        return tx.userPermission.findMany();
      });
      expect(aPermissions).toHaveLength(1);
      expect(aPermissions[0]?.userId).toBe(userA);

      // Attempt to read it without context (should be empty for app_user because of RLS)
      const noContextPermissions = await db.userPermission.findMany();
      expect(noContextPermissions).toHaveLength(0);
    });
  });

  describe('updateProfile (RLS & Outbox)', () => {
    it('updates fullName and creates outboxEvent in same transaction', async () => {
      const tenantId = randomUUID();
      const userId = randomUUID();
      const actorId = randomUUID();

      await ownerDb.tenant.create({
        data: {
          id: tenantId,
          slug: `slug-${randomUUID().slice(0, 6)}`,
          name: 'Test Tenant Profile',
          status: 'ACTIVE',
        },
      });

      await ownerDb.user.create({
        data: {
          id: userId,
          tenantId,
          email: `profile-${randomUUID()}@example.com`,
          fullName: 'Original Name',
          passwordHash: 'hash',
          status: 'ACTIVE',
        },
      });

      const updated = await repository.updateProfile({
        tenantId,
        actorUserId: actorId,
        targetUserId: userId,
        fullName: 'New Updated Name',
        updatedAt: new Date(),
      });

      expect(updated).not.toBeNull();
      expect(updated?.fullName).toBe('New Updated Name');

      const dbUser = await ownerDb.user.findUnique({ where: { id: userId } });
      expect(dbUser?.fullName).toBe('New Updated Name');

      const outbox = await ownerDb.outboxEvent.findFirst({
        where: {
          tenantId,
          aggregateId: userId,
          type: 'user.profile_updated',
        },
      });
      expect(outbox).not.toBeNull();
      expect(outbox?.payload).toMatchObject({
        version: '1.0',
        actorUserId: actorId,
        targetUserId: userId,
        before: { fullName: 'Original Name' },
        after: { fullName: 'New Updated Name' },
      });
    });

    it('serializes concurrent updates so each audit snapshot contains only its own change', async () => {
      const tenantId = randomUUID();
      const userId = randomUUID();
      const actorId = randomUUID();

      await ownerDb.tenant.create({
        data: {
          id: tenantId,
          slug: `concurrent-${randomUUID().slice(0, 6)}`,
          name: 'Concurrent Profile Tenant',
          status: 'ACTIVE',
        },
      });
      await ownerDb.user.create({
        data: {
          id: userId,
          tenantId,
          email: `concurrent-${randomUUID()}@example.com`,
          fullName: 'Original Name',
          phone: '0900000000',
          passwordHash: 'hash',
          status: 'ACTIVE',
        },
      });

      await Promise.all([
        repository.updateProfile({
          tenantId,
          actorUserId: actorId,
          targetUserId: userId,
          fullName: 'Concurrent Name',
          updatedAt: new Date(),
        }),
        repository.updateProfile({
          tenantId,
          actorUserId: actorId,
          targetUserId: userId,
          phone: '0911111111',
          updatedAt: new Date(),
        }),
      ]);

      const events = await ownerDb.outboxEvent.findMany({
        where: {
          tenantId,
          aggregateId: userId,
          type: 'user.profile_updated',
        },
      });
      expect(events).toHaveLength(2);

      const changedFields = events.map((event) => {
        const payload = event.payload as {
          before: Record<string, unknown>;
          after: Record<string, unknown>;
        };
        return Object.keys(payload.before).filter(
          (field) => payload.before[field] !== payload.after[field],
        );
      });
      expect(changedFields).toEqual(
        expect.arrayContaining([['fullName'], ['phone']]),
      );
    });

    it('isolates profile updates across tenants under FORCE RLS', async () => {
      const tenantA = randomUUID();
      const tenantB = randomUUID();
      const userA = randomUUID();

      await ownerDb.tenant.createMany({
        data: [
          {
            id: tenantA,
            slug: `tA-${randomUUID().slice(0, 6)}`,
            name: 'Tenant A',
          },
          {
            id: tenantB,
            slug: `tB-${randomUUID().slice(0, 6)}`,
            name: 'Tenant B',
          },
        ],
      });

      await ownerDb.user.create({
        data: {
          id: userA,
          tenantId: tenantA,
          email: `usera-${randomUUID()}@example.com`,
          fullName: 'User A',
          passwordHash: 'hash',
        },
      });

      // Tenant B tries to update User A in Tenant A
      const result = await repository.updateProfile({
        tenantId: tenantB,
        actorUserId: randomUUID(),
        targetUserId: userA,
        fullName: 'Attacker Name',
        updatedAt: new Date(),
      });

      expect(result).toBeNull();

      // Verify User A was not modified
      const dbUser = await ownerDb.user.findUnique({ where: { id: userA } });
      expect(dbUser?.fullName).toBe('User A');
    });
  });
});
