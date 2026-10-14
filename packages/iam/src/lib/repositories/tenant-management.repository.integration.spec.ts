import 'reflect-metadata';
import { randomUUID } from 'node:crypto';

import { PrismaClient, TenantStatus } from '@prisma/client';
import { PrismaService } from '@smartchain/db';

import type { AuditLogPort } from '../ports/audit-log.port';
import type { TenantAccessCachePort } from '../ports/tenant-access-cache.port';
import { TenantOutboxConsumerService } from '../services/tenant-outbox-consumer.service';
import { TenantManagementRepository } from './tenant-management.repository';

function requiredTestUrl(name: string): string {
  const value = process.env[name];
  if (!value || !new URL(value).pathname.endsWith('_test')) {
    throw new Error(`${name} must point to a dedicated *_test database`);
  }
  return value;
}

const hasDbEnv = Boolean(
  process.env['AUTH_TEST_OWNER_URL'] && process.env['AUTH_TEST_APP_URL'],
);

const describeIntegration = hasDbEnv ? describe : describe.skip;

describeIntegration(
  'TenantManagementRepository with real PostgreSQL RLS',
  () => {
    let ownerDb: PrismaClient;
    let appDb: PrismaService;
    /** Connects as `orca_worker_app`: the only role SYSTEM-scope jobs may run as. */
    let workerDb: PrismaService;
    let repository: TenantManagementRepository;
    /** Real ORCA_ADMIN platform user: `seller_status.update` is checked against the DB. */
    let platformAdminId: string;

    const tenantAId = randomUUID();
    const tenantBId = randomUUID();
    const adminUserAId = randomUUID();
    const adminUserAEmail = `admin-a-${tenantAId}@example.test`;
    const workerPassword = `worker-${randomUUID()}`;

    const fakeCache: TenantAccessCachePort = {
      blockTenantIngest: jest.fn().mockResolvedValue(undefined),
      unblockTenantIngest: jest.fn().mockResolvedValue(undefined),
      getRealtimeQuota: jest.fn().mockResolvedValue({
        ordersUsed: 0,
        apiCallsUsed: 0,
      }),
      batchGetRealtimeQuotas: jest.fn().mockResolvedValue(new Map()),
    };

    const fakeAuditLog: AuditLogPort = {
      record: jest.fn().mockResolvedValue(undefined),
    };

    beforeAll(async () => {
      ownerDb = new PrismaClient({
        datasources: { db: { url: requiredTestUrl('AUTH_TEST_OWNER_URL') } },
      });
      appDb = new PrismaService({
        datasources: { db: { url: requiredTestUrl('AUTH_TEST_APP_URL') } },
      });

      // The migration creates the worker role NOLOGIN. Enable login only for this disposable
      // test database and restore it in afterAll.
      await ownerDb.$executeRawUnsafe(
        `ALTER ROLE orca_worker_app WITH LOGIN PASSWORD '${workerPassword}'`,
      );
      const workerUrl = new URL(requiredTestUrl('AUTH_TEST_OWNER_URL'));
      workerUrl.username = 'orca_worker_app';
      workerUrl.password = workerPassword;
      workerDb = new PrismaService({
        datasources: { db: { url: workerUrl.toString() } },
      });

      repository = new TenantManagementRepository(
        appDb,
        fakeCache,
        fakeAuditLog,
      );

      // Create tenants using owner client
      await ownerDb.tenant.createMany({
        data: [
          {
            id: tenantAId,
            name: 'RLS Tenant Alpha',
            slug: `alpha-${tenantAId}`,
            status: TenantStatus.ACTIVE,
          },
          {
            id: tenantBId,
            name: 'RLS Tenant Beta',
            slug: `beta-${tenantBId}`,
            status: TenantStatus.ACTIVE,
          },
        ],
      });

      // Create admin user for Tenant A
      await ownerDb.user.create({
        data: {
          id: adminUserAId,
          tenantId: tenantAId,
          email: adminUserAEmail,
          fullName: 'Alpha Admin',
          passwordHash: 'dummy_hash',
          status: 'ACTIVE',
        },
      });

      // Upsert SELLER_OWNER role and assign to admin user
      const adminRole = await ownerDb.role.upsert({
        where: { code: 'SELLER_OWNER' },
        create: { code: 'SELLER_OWNER', name: 'Seller Owner' },
        update: {},
      });

      await ownerDb.userRole.create({
        data: {
          userId: adminUserAId,
          tenantId: tenantAId,
          roleId: adminRole.id,
        },
      });

      const orcaAdminRole = await ownerDb.role.upsert({
        where: { code: 'ORCA_ADMIN' },
        create: { code: 'ORCA_ADMIN', name: 'ORCA Admin' },
        update: {},
      });
      platformAdminId = randomUUID();
      await ownerDb.platformUser.create({
        data: {
          id: platformAdminId,
          email: `orca-admin-${platformAdminId}@example.test`,
          passwordHash: 'dummy_hash',
          fullName: 'ORCA Admin',
          status: 'ACTIVE',
        },
      });
      await ownerDb.platformUserRole.create({
        data: { platformUserId: platformAdminId, roleId: orcaAdminRole.id },
      });

      // Create tenant settings using withTenant
      await appDb.withTenant(tenantAId, async (tx) => {
        await tx.tenantSetting.create({
          data: {
            tenantId: tenantAId,
            key: 'COMPANY_PHONE',
            value: '0901111111',
          },
        });
      });

      await appDb.withTenant(tenantBId, async (tx) => {
        await tx.tenantSetting.create({
          data: {
            tenantId: tenantBId,
            key: 'COMPANY_PHONE',
            value: '0902222222',
          },
        });
      });
    });

    afterAll(async () => {
      if (ownerDb) {
        await ownerDb.userRole.deleteMany({
          where: { tenantId: { in: [tenantAId, tenantBId] } },
        });
        await ownerDb.outboxEvent.deleteMany({
          where: { tenantId: { in: [tenantAId, tenantBId] } },
        });
        await ownerDb.tenantSetting.deleteMany({
          where: { tenantId: { in: [tenantAId, tenantBId] } },
        });
        await ownerDb.user.deleteMany({
          where: { tenantId: { in: [tenantAId, tenantBId] } },
        });
        await ownerDb.tenant.deleteMany({
          where: { id: { in: [tenantAId, tenantBId] } },
        });
        await ownerDb.platformUserRole.deleteMany({
          where: { platformUserId: platformAdminId },
        });
        await ownerDb.platformUser.deleteMany({
          where: { id: platformAdminId },
        });
        await ownerDb.$executeRawUnsafe(
          'ALTER ROLE orca_worker_app WITH NOLOGIN PASSWORD NULL',
        );
        await ownerDb.$disconnect();
      }
      if (appDb) {
        await appDb.$disconnect();
      }
      if (workerDb) {
        await workerDb.$disconnect();
      }
    });

    it('isolates tenant settings between tenants via withTenant RLS', async () => {
      const detailA = await repository.findTenantDetailByIdOrSlug(tenantAId);
      expect(detailA).not.toBeNull();
      expect(detailA?.phone).toBe('0901111111');

      const detailB = await repository.findTenantDetailByIdOrSlug(tenantBId);
      expect(detailB).not.toBeNull();
      expect(detailB?.phone).toBe('0902222222');
    });

    it('lists tenants under FORCE RLS without losing adminEmail', async () => {
      const result = await repository.findPaginatedTenants({ limit: 50 });
      expect(result.items.length).toBeGreaterThanOrEqual(2);

      const alphaItem = result.items.find((t) => t.id === tenantAId);
      expect(alphaItem).toBeDefined();
      expect(alphaItem?.adminEmail).toBe(adminUserAEmail);
    });

    it('searches by admin email under FORCE RLS using auth_email_lookup', async () => {
      const result = await repository.findPaginatedTenants({
        limit: 10,
        search: adminUserAEmail,
      });
      expect(result.items).toHaveLength(1);
      expect(result.items[0]?.id).toBe(tenantAId);
      expect(result.items[0]?.adminEmail).toBe(adminUserAEmail);
    });

    it('searches by partial admin email under FORCE RLS using platform_admin_user_read', async () => {
      const partialEmail = adminUserAEmail.slice(0, 10);
      const result = await repository.findPaginatedTenants({
        limit: 10,
        search: partialEmail,
      });
      expect(result.items.some((t) => t.id === tenantAId)).toBe(true);
      expect(result.items.find((t) => t.id === tenantAId)?.adminEmail).toBe(
        adminUserAEmail,
      );
    });

    it('handles race conditions safely via row locks and conditional updateMany', async () => {
      const actor = {
        id: platformAdminId,
        email: 'admin@smartchain.vn',
      };

      // Two concurrent suspend requests on Tenant B
      const [firstResult, secondResult] = await Promise.allSettled([
        repository.updateTenantStatus({
          id: tenantBId,
          status: TenantStatus.SUSPENDED,
          reason: 'PAYMENT_DEFAULT',
          actor,
        }),
        repository.updateTenantStatus({
          id: tenantBId,
          status: TenantStatus.SUSPENDED,
          reason: 'PAYMENT_DEFAULT',
          actor,
        }),
      ]);

      const successCount = [firstResult, secondResult].filter(
        (r) => r.status === 'fulfilled',
      ).length;
      const rejectCount = [firstResult, secondResult].filter(
        (r) => r.status === 'rejected',
      ).length;

      expect(successCount).toBe(1);
      expect(rejectCount).toBe(1);
    });

    it('clears stale suspension data upon unsuspend', async () => {
      const actor = {
        id: platformAdminId,
        email: 'admin@smartchain.vn',
      };

      // Suspend Tenant A
      await repository.updateTenantStatus({
        id: tenantAId,
        status: TenantStatus.SUSPENDED,
        reason: 'CONTRACT_VIOLATION',
        actor,
      });

      // Now unsuspend Tenant A
      const restored = await repository.updateTenantStatus({
        id: tenantAId,
        status: TenantStatus.ACTIVE,
        reason: 'Contract renewed with updated terms and conditions',
        actor,
      });

      expect(restored.status).toBe(TenantStatus.ACTIVE);
      expect(restored.suspension).toBeNull();
      expect(restored.restoration).not.toBeNull();
      expect(restored.restoration?.reason).toBe(
        'Contract renewed with updated terms and conditions',
      );
    });

    it('TenantOutboxConsumerService processes pending outbox events across tenants using outbox_worker_access', async () => {
      const outboxId = randomUUID();
      await ownerDb.outboxEvent.create({
        data: {
          id: outboxId,
          tenantId: tenantAId,
          aggregateType: 'tenant',
          aggregateId: tenantAId,
          type: 'tenant.suspended',
          payload: {
            version: '1.0',
            tenantId: tenantAId,
            beforeStatus: 'ACTIVE',
            afterStatus: 'SUSPENDED',
            reason: 'PAYMENT_DEFAULT',
            actorUserId: adminUserAId,
            occurredAt: new Date().toISOString(),
          },
          status: 'PENDING',
        },
      });

      const auditMock = {
        record: jest.fn().mockResolvedValue(undefined),
      };

      const consumer = new TenantOutboxConsumerService(
        workerDb,
        auditMock as unknown as AuditLogPort,
      );
      const summary = await consumer.processPendingEvents(10);

      expect(summary.processed).toBeGreaterThanOrEqual(1);
      expect(summary.succeeded).toBeGreaterThanOrEqual(1);

      const updated = await ownerDb.outboxEvent.findUnique({
        where: { id: outboxId },
      });
      expect(updated?.status).toBe('PUBLISHED');
      expect(auditMock.record).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: tenantAId,
          userId: adminUserAId,
          action: 'TENANT_SUSPENDED',
          outboxEventId: outboxId,
        }),
      );
    });

    it('TenantOutboxConsumerService leaves tenant events it cannot handle pending for a newer worker', async () => {
      const outboxId = randomUUID();
      await ownerDb.outboxEvent.create({
        data: {
          id: outboxId,
          tenantId: tenantBId,
          aggregateType: 'tenant',
          aggregateId: tenantBId,
          type: 'tenant.future_event_from_newer_release',
          payload: { version: '1.0' },
          status: 'PENDING',
        },
      });
      const consumer = new TenantOutboxConsumerService(workerDb, {
        record: jest.fn().mockResolvedValue(undefined),
      });

      await consumer.processPendingEvents(50);

      await expect(
        ownerDb.outboxEvent.findUnique({ where: { id: outboxId } }),
      ).resolves.toMatchObject({
        status: 'PENDING',
        attempts: 0,
        lastError: null,
      });
    });

    it('does not let the API role claim outbox events: SYSTEM scope is worker-only', async () => {
      const outboxId = randomUUID();
      await ownerDb.outboxEvent.create({
        data: {
          id: outboxId,
          tenantId: tenantBId,
          aggregateType: 'tenant',
          aggregateId: tenantBId,
          type: 'tenant.suspended',
          payload: { version: '1.0' },
          status: 'PENDING',
        },
      });
      const audit = { record: jest.fn().mockResolvedValue(undefined) };

      // RLS hides the candidate rows on SELECT; PostgreSQL may return an empty
      // UPDATE or evaluate the write guard and reject it. Neither may claim or audit.
      const result = await new TenantOutboxConsumerService(appDb, audit)
        .processPendingEvents(10)
        .catch((error: unknown) => {
          expect(error).toBeInstanceOf(Error);
          if (error instanceof Error)
            expect(error.message).toMatch(/SYSTEM scope/);
          return null;
        });
      if (result !== null)
        expect(result).toEqual({ processed: 0, succeeded: 0, failed: 0 });

      expect(audit.record).not.toHaveBeenCalled();
      await expect(
        ownerDb.outboxEvent.findUnique({ where: { id: outboxId } }),
      ).resolves.toMatchObject({ status: 'PENDING', attempts: 0 });
    });
  },
);
