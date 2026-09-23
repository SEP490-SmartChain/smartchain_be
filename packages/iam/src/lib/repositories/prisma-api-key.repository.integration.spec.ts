import 'reflect-metadata';
import { randomUUID } from 'node:crypto';

import { ApiKeyStatus, PrismaClient, TenantStatus } from '@prisma/client';

import { PrismaService } from '@smartchain/db';

import { PrismaApiKeyRepository } from './prisma-api-key.repository';

function requiredTestUrl(name: string): string {
  const value = process.env[name];
  if (!value || !new URL(value).pathname.endsWith('_test'))
    throw new Error(`${name} must point to a dedicated *_test database`);
  return value;
}

describe('PrismaApiKeyRepository with real PostgreSQL RLS', () => {
  const ownerDb = new PrismaClient({
    datasources: { db: { url: requiredTestUrl('AUTH_TEST_OWNER_URL') } },
  });
  const appDb = new PrismaService({
    datasources: { db: { url: requiredTestUrl('AUTH_TEST_APP_URL') } },
  });
  const repository = new PrismaApiKeyRepository(appDb);
  const now = new Date('2026-09-24T03:00:00.000Z');
  const tenantId = randomUUID();
  const suspendedTenantId = randomUUID();
  const run = randomUUID().replaceAll('-', '').slice(0, 10);
  const prefix = (label: string) => `${run}${label}`.padEnd(16, '0');
  const keys = {
    active: { id: randomUUID(), keyPrefix: prefix('a') },
    revoked: { id: randomUUID(), keyPrefix: prefix('b') },
    expired: { id: randomUUID(), keyPrefix: prefix('c') },
    deleted: { id: randomUUID(), keyPrefix: prefix('d') },
    suspended: { id: randomUUID(), keyPrefix: prefix('e') },
  };

  beforeAll(async () => {
    await ownerDb.tenant.createMany({
      data: [
        { id: tenantId, name: 'API Key Tenant', slug: `apikey-${tenantId}` },
        {
          id: suspendedTenantId,
          name: 'Suspended API Key Tenant',
          slug: `apikey-${suspendedTenantId}`,
          status: TenantStatus.SUSPENDED,
        },
      ],
    });
    const base = {
      tenantId,
      name: 'ERP integration',
      keyHash: 'a'.repeat(64),
      scopes: ['catalog:write'],
    };
    await ownerDb.tenantApiKey.createMany({
      data: [
        { ...base, ...keys.active, expiresAt: new Date('2099-01-01') },
        {
          ...base,
          ...keys.revoked,
          status: ApiKeyStatus.REVOKED,
          revokedAt: new Date('2026-09-01'),
        },
        { ...base, ...keys.expired, expiresAt: new Date('2020-01-01') },
        { ...base, ...keys.deleted, deletedAt: new Date('2026-09-01') },
        { ...base, ...keys.suspended, tenantId: suspendedTenantId },
      ],
    });
  });

  afterAll(async () => {
    await ownerDb.tenantApiKey.deleteMany({
      where: { tenantId: { in: [tenantId, suspendedTenantId] } },
    });
    await ownerDb.tenant.deleteMany({
      where: { id: { in: [tenantId, suspendedTenantId] } },
    });
    await ownerDb.$disconnect();
    await appDb.$disconnect();
  });

  it('finds an active key by prefix before any tenant context exists', async () => {
    await expect(
      repository.findActiveByPrefix(keys.active.keyPrefix, now),
    ).resolves.toEqual({
      id: keys.active.id,
      tenantId,
      keyHash: 'a'.repeat(64),
      scopes: ['catalog:write'],
      isTenantActive: true,
    });
  });

  it.each([
    ['revoked', keys.revoked.keyPrefix],
    ['expired', keys.expired.keyPrefix],
    ['soft-deleted', keys.deleted.keyPrefix],
    ['unknown', prefix('f')],
  ])('returns null for a %s key', async (_case, keyPrefix) => {
    await expect(
      repository.findActiveByPrefix(keyPrefix, now),
    ).resolves.toBeNull();
  });

  it('reports a key of a suspended workspace as belonging to an inactive tenant', async () => {
    await expect(
      repository.findActiveByPrefix(keys.suspended.keyPrefix, now),
    ).resolves.toMatchObject({ isTenantActive: false });
  });

  it('exposes only the looked-up prefix to the restricted role under FORCE RLS', async () => {
    const visible = await appDb.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.api_key_prefix', ${keys.active.keyPrefix}, true)`;
      return tx.tenantApiKey.findMany({
        where: { tenantId },
        select: { id: true },
      });
    });
    const withoutLookup = await appDb.tenantApiKey.findMany({
      where: { tenantId },
      select: { id: true },
    });

    expect(visible).toEqual([{ id: keys.active.id }]);
    expect(withoutLookup).toEqual([]);
  });
});
