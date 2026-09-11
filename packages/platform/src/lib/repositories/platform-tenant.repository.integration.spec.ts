import 'reflect-metadata';
import { randomUUID } from 'node:crypto';

import { PrismaClient } from '@prisma/client';
import { PrismaService } from '@smartchain/db';

import { PlatformTenantRepository } from './platform-tenant.repository';

const hasDbEnv = Boolean(
  process.env['AUTH_TEST_OWNER_URL'] && process.env['AUTH_TEST_APP_URL'],
);

const describeIntegration = hasDbEnv ? describe : describe.skip;

function requiredTestUrl(name: string): string {
  const value = process.env[name];
  if (!value || !new URL(value).pathname.endsWith('_test')) {
    throw new Error(`${name} must point to a dedicated *_test database`);
  }
  return value;
}

describeIntegration('PlatformTenantRepository with real PostgreSQL RLS', () => {
  const ownerDb = new PrismaClient({
    datasources: { db: { url: requiredTestUrl('AUTH_TEST_OWNER_URL') } },
  });
  const appDb = new PrismaService({
    datasources: { db: { url: requiredTestUrl('AUTH_TEST_APP_URL') } },
  });

  const repository = new PlatformTenantRepository(appDb);

  const ids = {
    tenantA: randomUUID(),
    tenantB: randomUUID(),
    userA: randomUUID(),
    deletedUserA: randomUUID(),
    userB: randomUUID(),
  };

  beforeAll(async () => {
    await ownerDb.tenant.createMany({
      data: [
        { id: ids.tenantA, name: 'Tenant A', slug: `tenant-a-${ids.tenantA}` },
        { id: ids.tenantB, name: 'Tenant B', slug: `tenant-b-${ids.tenantB}` },
      ],
    });

    await ownerDb.tenantSetting.createMany({
      data: [
        {
          tenantId: ids.tenantA,
          key: 'COMPANY_PHONE',
          value: '0901111111',
        },
        {
          tenantId: ids.tenantA,
          key: 'COMPANY_TAX_ID',
          value: '0101111111',
        },
        {
          tenantId: ids.tenantB,
          key: 'COMPANY_PHONE',
          value: '0902222222',
        },
      ],
    });

    await ownerDb.user.createMany({
      data: [
        {
          id: ids.userA,
          tenantId: ids.tenantA,
          email: `user-a-${ids.userA}@test.com`,
          passwordHash: 'dummy-hash',
          fullName: 'User A',
        },
        {
          id: ids.deletedUserA,
          tenantId: ids.tenantA,
          email: `deleted-a-${ids.deletedUserA}@test.com`,
          passwordHash: 'dummy-hash',
          fullName: 'Deleted User A',
          deletedAt: new Date(),
        },
        {
          id: ids.userB,
          tenantId: ids.tenantB,
          email: `user-b-${ids.userB}@test.com`,
          passwordHash: 'dummy-hash',
          fullName: 'User B',
        },
      ],
    });
  });

  afterAll(async () => {
    await ownerDb.user.deleteMany({
      where: { id: { in: [ids.userA, ids.deletedUserA, ids.userB] } },
    });
    await ownerDb.tenantSetting.deleteMany({
      where: { tenantId: { in: [ids.tenantA, ids.tenantB] } },
    });
    await ownerDb.tenant.deleteMany({
      where: { id: { in: [ids.tenantA, ids.tenantB] } },
    });
    await appDb.$disconnect();
    await ownerDb.$disconnect();
  });

  it('enforces RLS: app_user without tenant context cannot read tenant_settings or users directly', async () => {
    const directUsers = await appDb.user.findMany();
    expect(directUsers).toEqual([]);

    const directSettings = await appDb.tenantSetting.findMany();
    expect(directSettings).toEqual([]);
  });

  it('reads tenant detail and relations successfully using withTenant boundary', async () => {
    const detail = await repository.findTenantDetailByIdOrSlug(ids.tenantA);

    expect(detail).not.toBeNull();
    expect(detail?.id).toBe(ids.tenantA);
    expect(detail?.phone).toBe('0901111111');
    expect(detail?.taxId).toBe('0101111111');
    expect(detail?.stats.userCount).toBe(1);
    expect(detail?.users.map((u) => u.id)).toEqual([ids.userA]);
  });

  it('isolates cross-tenant data: querying tenant A does not expose tenant B data', async () => {
    const detailA = await repository.findTenantDetailByIdOrSlug(ids.tenantA);
    const detailB = await repository.findTenantDetailByIdOrSlug(ids.tenantB);

    expect(detailA?.phone).toBe('0901111111');
    expect(detailB?.phone).toBe('0902222222');
    expect(detailA?.users.find((u) => u.id === ids.userB)).toBeUndefined();
    expect(detailB?.users.find((u) => u.id === ids.userA)).toBeUndefined();
  });
});
