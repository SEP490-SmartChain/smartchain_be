import 'reflect-metadata';
import { randomUUID } from 'node:crypto';

import { ConfigService } from '@nestjs/config';
import { PrismaClient, TenantStatus } from '@prisma/client';
import { PrismaService } from '@smartchain/db';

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
    let repository: TenantManagementRepository;

    const tenantAId = randomUUID();
    const tenantBId = randomUUID();

    beforeAll(async () => {
      ownerDb = new PrismaClient({
        datasources: { db: { url: requiredTestUrl('AUTH_TEST_OWNER_URL') } },
      });
      appDb = new PrismaService({
        datasources: { db: { url: requiredTestUrl('AUTH_TEST_APP_URL') } },
      });

      repository = new TenantManagementRepository(appDb, new ConfigService({}));

      // Create tenants using bypass/owner client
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

      // Create a tenant setting for Tenant A using withTenant
      await appDb.withTenant(tenantAId, async (tx) => {
        await tx.tenantSetting.create({
          data: {
            tenantId: tenantAId,
            key: 'COMPANY_PHONE',
            value: '0901111111',
          },
        });
      });

      // Create a tenant setting for Tenant B using withTenant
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
        await ownerDb.tenantSetting.deleteMany({
          where: { tenantId: { in: [tenantAId, tenantBId] } },
        });
        await ownerDb.tenant.deleteMany({
          where: { id: { in: [tenantAId, tenantBId] } },
        });
        await ownerDb.$disconnect();
      }
      if (appDb) {
        await appDb.$disconnect();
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

    it('updates status and records suspension audit settings inside tenant boundary', async () => {
      const updated = await repository.updateTenantStatus({
        id: tenantAId,
        status: TenantStatus.SUSPENDED,
        reason: 'Integration test suspension reason',
        actor: {
          id: randomUUID(),
          email: 'admin@smartchain.vn',
        },
      });

      expect(updated.status).toBe(TenantStatus.SUSPENDED);
      expect(updated.suspension?.reason).toBe(
        'Integration test suspension reason',
      );
    });
  },
);
