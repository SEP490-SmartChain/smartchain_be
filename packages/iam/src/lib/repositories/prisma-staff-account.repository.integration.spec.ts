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
      await ownerDb.userPermission.create({
        data: {
          tenantId: tenantA,
          userId: userA,
          permissionCode: 'inventory.manage',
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
      expect(aPermissions[0].userId).toBe(userA);

      // Attempt to read it without context (should be empty for app_user because of RLS)
      const noContextPermissions = await db.userPermission.findMany();
      expect(noContextPermissions).toHaveLength(0);
    });
  });
});
