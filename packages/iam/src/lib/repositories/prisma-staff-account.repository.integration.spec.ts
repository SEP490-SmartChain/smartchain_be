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
    interface SeededTenant {
      readonly tenantId: string;
      readonly ownerId: string;
      readonly staffId: string;
      readonly otherStaffId: string;
    }

    let sellerOwnerRoleId: string;
    let sellerStaffRoleId: string;

    beforeAll(async () => {
      const [ownerRole, staffRole] = await Promise.all(
        [
          ['SELLER_OWNER', 'Seller Owner'],
          ['SELLER_STAFF', 'Seller Staff'],
        ].map(([code, name]) =>
          ownerDb.role.upsert({
            where: { code: code as string },
            create: { code: code as string, name: name as string },
            update: {},
          }),
        ),
      );
      sellerOwnerRoleId = ownerRole?.id ?? '';
      sellerStaffRoleId = staffRole?.id ?? '';
    });

    /** Real principals: RLS resolves each user and role from the database, not from context text. */
    async function seedTenant(): Promise<SeededTenant> {
      const tenantId = randomUUID();
      const ownerId = randomUUID();
      const staffId = randomUUID();
      const otherStaffId = randomUUID();
      await ownerDb.tenant.create({
        data: {
          id: tenantId,
          slug: `profile-${randomUUID().slice(0, 8)}`,
          name: 'Profile Tenant',
          status: 'ACTIVE',
        },
      });
      const members = [
        [ownerId, 'Original Owner', sellerOwnerRoleId],
        [staffId, 'Original Name', sellerStaffRoleId],
        [otherStaffId, 'Other Staff', sellerStaffRoleId],
      ] as const;
      for (const [id, fullName, roleId] of members) {
        await ownerDb.user.create({
          data: {
            id,
            tenantId,
            email: `profile-${id}@example.test`,
            fullName,
            phone: '0900000000',
            passwordHash: 'hash',
            status: 'ACTIVE',
          },
        });
        await ownerDb.userRole.create({
          data: { userId: id, tenantId, roleId },
        });
      }
      return { tenantId, ownerId, staffId, otherStaffId };
    }

    function profileEvents(tenantId: string, targetUserId: string) {
      return ownerDb.outboxEvent.findMany({
        where: {
          tenantId,
          aggregateId: targetUserId,
          type: 'user.profile_updated',
        },
      });
    }

    it('lets Seller Staff edit their own profile and writes the audit event in the same transaction', async () => {
      const { tenantId, staffId } = await seedTenant();

      const updated = await repository.updateProfile({
        tenantId,
        actorUserId: staffId,
        targetUserId: staffId,
        fullName: 'New Updated Name',
        updatedAt: new Date(),
      });

      expect(updated?.fullName).toBe('New Updated Name');
      const dbUser = await ownerDb.user.findUnique({ where: { id: staffId } });
      expect(dbUser?.fullName).toBe('New Updated Name');
      const events = await profileEvents(tenantId, staffId);
      expect(events).toHaveLength(1);
      expect(events[0]?.payload).toMatchObject({
        version: '1.0',
        actorUserId: staffId,
        targetUserId: staffId,
        before: { fullName: 'Original Name' },
        after: { fullName: 'New Updated Name' },
      });
    });

    it('lets Seller Owner edit a staff profile through staff administration', async () => {
      const { tenantId, ownerId, staffId } = await seedTenant();

      const updated = await repository.updateProfile({
        tenantId,
        actorUserId: ownerId,
        targetUserId: staffId,
        phone: '0911111111',
        updatedAt: new Date(),
      });

      expect(updated?.phone).toBe('0911111111');
      const events = await profileEvents(tenantId, staffId);
      expect(events).toHaveLength(1);
      expect(events[0]?.payload).toMatchObject({
        actorUserId: ownerId,
        targetUserId: staffId,
      });
    });

    it("denies Seller Staff editing another user's profile and rolls back the update", async () => {
      const { tenantId, staffId, otherStaffId } = await seedTenant();

      await expect(
        repository.updateProfile({
          tenantId,
          actorUserId: staffId,
          targetUserId: otherStaffId,
          fullName: 'Hijacked Name',
          updatedAt: new Date(),
        }),
      ).rejects.toThrow(/row-level security|42501/);

      const dbUser = await ownerDb.user.findUnique({
        where: { id: otherStaffId },
      });
      expect(dbUser?.fullName).toBe('Other Staff');
      expect(await profileEvents(tenantId, otherStaffId)).toHaveLength(0);
    });

    it('denies an own-profile edit from a user who holds no Seller role', async () => {
      const { tenantId } = await seedTenant();
      const roleless = randomUUID();
      await ownerDb.user.create({
        data: {
          id: roleless,
          tenantId,
          email: `profile-${roleless}@example.test`,
          fullName: 'No Role',
          passwordHash: 'hash',
          status: 'ACTIVE',
        },
      });

      await expect(
        repository.updateProfile({
          tenantId,
          actorUserId: roleless,
          targetUserId: roleless,
          fullName: 'Still No Role',
          updatedAt: new Date(),
        }),
      ).rejects.toThrow(/row-level security|42501/);

      const dbUser = await ownerDb.user.findUnique({ where: { id: roleless } });
      expect(dbUser?.fullName).toBe('No Role');
      expect(await profileEvents(tenantId, roleless)).toHaveLength(0);
    });

    it('rolls the profile update back when the audit event cannot be written', async () => {
      const { tenantId, staffId } = await seedTenant();
      // Force only the audit INSERT to fail; NOT VALID still checks every new row.
      await ownerDb.$executeRawUnsafe(
        `ALTER TABLE outbox_events ADD CONSTRAINT zz_test_reject_profile_event
           CHECK (type <> 'user.profile_updated') NOT VALID`,
      );
      try {
        await expect(
          repository.updateProfile({
            tenantId,
            actorUserId: staffId,
            targetUserId: staffId,
            fullName: 'Should Roll Back',
            updatedAt: new Date(),
          }),
        ).rejects.toThrow();
      } finally {
        await ownerDb.$executeRawUnsafe(
          'ALTER TABLE outbox_events DROP CONSTRAINT zz_test_reject_profile_event',
        );
      }

      const dbUser = await ownerDb.user.findUnique({ where: { id: staffId } });
      expect(dbUser?.fullName).toBe('Original Name');
      expect(await profileEvents(tenantId, staffId)).toHaveLength(0);
    });

    it('serializes concurrent updates so each audit snapshot contains only its own change', async () => {
      const { tenantId, ownerId, staffId } = await seedTenant();

      await Promise.all([
        repository.updateProfile({
          tenantId,
          actorUserId: ownerId,
          targetUserId: staffId,
          fullName: 'Concurrent Name',
          updatedAt: new Date(),
        }),
        repository.updateProfile({
          tenantId,
          actorUserId: ownerId,
          targetUserId: staffId,
          phone: '0911111111',
          updatedAt: new Date(),
        }),
      ]);

      const events = await profileEvents(tenantId, staffId);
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
      const tenantA = await seedTenant();
      const tenantB = await seedTenant();

      // Tenant B's Seller Owner tries to update a user that lives in Tenant A.
      const result = await repository.updateProfile({
        tenantId: tenantB.tenantId,
        actorUserId: tenantB.ownerId,
        targetUserId: tenantA.staffId,
        fullName: 'Attacker Name',
        updatedAt: new Date(),
      });

      expect(result).toBeNull();
      const dbUser = await ownerDb.user.findUnique({
        where: { id: tenantA.staffId },
      });
      expect(dbUser?.fullName).toBe('Original Name');
    });
  });
});
