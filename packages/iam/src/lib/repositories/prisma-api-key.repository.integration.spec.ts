import 'reflect-metadata';
import { randomUUID } from 'node:crypto';

import { ApiKeyStatus, PrismaClient, TenantStatus } from '@prisma/client';

import { PrismaService } from '@orca/db';

import type { CreateApiKeyCommand } from '../domain/api-key.types';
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
      isTenantPresent: true,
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

describe('PrismaApiKeyRepository management with real PostgreSQL RLS', () => {
  const ownerDb = new PrismaClient({
    datasources: { db: { url: requiredTestUrl('AUTH_TEST_OWNER_URL') } },
  });
  const appDb = new PrismaService({
    datasources: { db: { url: requiredTestUrl('AUTH_TEST_APP_URL') } },
  });
  const repository = new PrismaApiKeyRepository(appDb);
  const tenantId = randomUUID();
  const otherTenantId = randomUUID();
  /** Real SELLER_OWNER of `tenantId`: RLS resolves the actor and role from the database. */
  let actorUserId: string;
  const ownerByTenant = new Map<string, string>();
  const seededUserIds: string[] = [];

  async function seedSellerOwner(forTenantId: string): Promise<string> {
    const role = await ownerDb.role.upsert({
      where: { code: 'SELLER_OWNER' },
      create: { code: 'SELLER_OWNER', name: 'Seller Owner' },
      update: {},
    });
    const id = randomUUID();
    await ownerDb.user.create({
      data: {
        id,
        tenantId: forTenantId,
        email: `key-owner-${id}@example.test`,
        fullName: 'Key Owner',
        passwordHash: 'hash',
        status: 'ACTIVE',
      },
    });
    await ownerDb.userRole.create({
      data: { userId: id, tenantId: forTenantId, roleId: role.id },
    });
    ownerByTenant.set(forTenantId, id);
    seededUserIds.push(id);
    return id;
  }

  const ownerOf = (forTenantId: string): string => {
    const id = ownerByTenant.get(forTenantId);
    if (id === undefined) throw new Error('Unseeded tenant');
    return id;
  };
  const now = new Date('2026-09-24T03:00:00.000Z');
  const run = randomUUID().replaceAll('-', '').slice(0, 8);
  let sequence = 0;
  const nextPrefix = () => `${run}${String(sequence++).padStart(8, '0')}`;

  const command = (overrides: Partial<CreateApiKeyCommand> = {}) => ({
    tenantId,
    actorUserId: ownerOf(overrides.tenantId ?? tenantId),
    name: 'Odoo Production',
    keyPrefix: nextPrefix(),
    keyHash: 'f'.repeat(64),
    scopes: ['catalog:write'] as const,
    expiresAt: null,
    now,
    ...overrides,
  });

  beforeAll(async () => {
    await ownerDb.tenant.createMany({
      data: [
        { id: tenantId, name: 'Key Owner', slug: `keys-${tenantId}` },
        { id: otherTenantId, name: 'Key Other', slug: `keys-${otherTenantId}` },
      ],
    });
    actorUserId = await seedSellerOwner(tenantId);
    await seedSellerOwner(otherTenantId);
  });

  afterAll(async () => {
    const tenants = { in: [tenantId, otherTenantId] };
    await ownerDb.outboxEvent.deleteMany({ where: { tenantId: tenants } });
    await ownerDb.tenantApiKey.deleteMany({ where: { tenantId: tenants } });
    await ownerDb.userRole.deleteMany({
      where: { userId: { in: seededUserIds } },
    });
    await ownerDb.user.deleteMany({ where: { id: { in: seededUserIds } } });
    await ownerDb.tenant.deleteMany({ where: { id: tenants } });
    await ownerDb.$disconnect();
    await appDb.$disconnect();
  });

  it('stores the key hash and an issued outbox event in one transaction', async () => {
    const input = command({ expiresAt: new Date('2026-10-24T03:00:00.000Z') });

    const created = await repository.create(input);

    expect(created).toMatchObject({
      name: 'Odoo Production',
      keyPrefix: input.keyPrefix,
      scopes: ['catalog:write'],
      status: 'ACTIVE',
      expiresAt: new Date('2026-10-24T03:00:00.000Z'),
      lastUsedAt: null,
      revokedAt: null,
    });
    expect(created).not.toHaveProperty('keyHash');
    const stored = await ownerDb.tenantApiKey.findUniqueOrThrow({
      where: { id: created.id },
    });
    expect(stored).toMatchObject({ tenantId, keyHash: 'f'.repeat(64) });
    const event = await ownerDb.outboxEvent.findFirstOrThrow({
      where: {
        tenantId,
        type: 'tenant.api_key_issued',
        payload: { path: ['apiKeyId'], equals: created.id },
      },
    });
    expect(event).toMatchObject({
      aggregateType: 'tenant',
      aggregateId: tenantId,
    });
    expect(event.payload).toMatchObject({
      version: '1.0',
      actorUserId,
      apiKeyId: created.id,
      keyPrefix: input.keyPrefix,
      scopes: ['catalog:write'],
      expiresAt: '2026-10-24T03:00:00.000Z',
      issuedAt: now.toISOString(),
    });
    expect(JSON.stringify(event.payload)).not.toContain('f'.repeat(64));
  });
  it('stores an immutable Owner delegation for the dedicated notification scope', async () => {
    const created = await repository.create(
      command({
        scopes: ['notifications:deliver'],
        notificationOwnerUserId: actorUserId,
      }),
    );
    expect(
      await repository.findActiveByPrefix(created.keyPrefix, now),
    ).toMatchObject({
      notificationOwnerUserId: actorUserId,
      scopes: ['notifications:deliver'],
      isTenantPresent: true,
    });
    await expect(
      repository.create(command({ scopes: ['notifications:deliver'] })),
    ).rejects.toThrow();
    await expect(
      repository.create(
        command({
          scopes: ['notifications:deliver', 'orders:write'],
          notificationOwnerUserId: actorUserId,
        }),
      ),
    ).rejects.toThrow();
    await expect(
      repository.create(
        command({
          scopes: ['notifications:deliver'],
          notificationOwnerUserId: ownerOf(otherTenantId),
        }),
      ),
    ).rejects.toThrow();
  });

  it('lists only the caller tenant keys, newest first, page by page', async () => {
    const listTenantId = randomUUID();
    await ownerDb.tenant.create({
      data: {
        id: listTenantId,
        name: 'List Tenant',
        slug: `keys-${listTenantId}`,
      },
    });
    await seedSellerOwner(listTenantId);
    const older = await repository.create(
      command({ tenantId: listTenantId, name: 'Older' }),
    );
    await ownerDb.tenantApiKey.update({
      where: { id: older.id },
      data: { createdAt: new Date('2026-01-01T00:00:00.000Z') },
    });
    const expired = await repository.create(
      command({
        tenantId: listTenantId,
        name: 'Expired',
        expiresAt: new Date('2026-09-01T00:00:00.000Z'),
      }),
    );
    await repository.create(
      command({ tenantId: otherTenantId, name: 'Foreign' }),
    );

    const first = await repository.list(listTenantId, { limit: 1 }, now);
    const second = await repository.list(
      listTenantId,
      { limit: 1, cursor: first.pagination.nextCursor ?? undefined },
      now,
    );

    expect(first.items.map((item) => [item.id, item.status])).toEqual([
      [expired.id, 'EXPIRED'],
    ]);
    expect(first.pagination).toEqual({
      limit: 1,
      hasNext: true,
      nextCursor: expired.id,
    });
    expect(second.items.map((item) => item.id)).toEqual([older.id]);
    expect(second.pagination.hasNext).toBe(false);

    await ownerDb.outboxEvent.deleteMany({ where: { tenantId: listTenantId } });
    await ownerDb.tenantApiKey.deleteMany({
      where: { tenantId: listTenantId },
    });
    await ownerDb.userRole.deleteMany({ where: { tenantId: listTenantId } });
    await ownerDb.user.deleteMany({ where: { tenantId: listTenantId } });
    await ownerDb.tenant.delete({ where: { id: listTenantId } });
  });

  it('revokes an active key once and records a revoked outbox event', async () => {
    const created = await repository.create(command());
    const revokedAt = new Date('2026-09-25T00:00:00.000Z');

    const first = await repository.revoke({
      tenantId,
      actorUserId,
      id: created.id,
      now: revokedAt,
    });
    const second = await repository.revoke({
      tenantId,
      actorUserId,
      id: created.id,
      now: revokedAt,
    });

    expect(first).toMatchObject({
      status: 'REVOKED',
      apiKey: { id: created.id, status: 'REVOKED', revokedAt },
    });
    expect(second).toEqual({ status: 'ALREADY_REVOKED' });
    const events = await ownerDb.outboxEvent.findMany({
      where: {
        tenantId,
        type: 'tenant.api_key_revoked',
        payload: { path: ['apiKeyId'], equals: created.id },
      },
    });
    expect(events).toHaveLength(1);
    expect(events[0]?.payload).toMatchObject({
      version: '1.0',
      actorUserId,
      apiKeyId: created.id,
      revokedAt: revokedAt.toISOString(),
    });
  });

  it("reports NOT_FOUND when revoking another tenant's key", async () => {
    const foreign = await repository.create(
      command({ tenantId: otherTenantId }),
    );

    await expect(
      repository.revoke({ tenantId, actorUserId, id: foreign.id, now }),
    ).resolves.toEqual({ status: 'NOT_FOUND' });
    const stored = await ownerDb.tenantApiKey.findUniqueOrThrow({
      where: { id: foreign.id },
    });
    expect(stored.status).toBe('ACTIVE');
  });

  it('records last use at most once per minute', async () => {
    const created = await repository.create(command());
    const read = async () =>
      (
        await ownerDb.tenantApiKey.findUniqueOrThrow({
          where: { id: created.id },
        })
      ).lastUsedAt;

    await repository.markUsed(created.id, tenantId, now);
    await repository.markUsed(
      created.id,
      tenantId,
      new Date(now.getTime() + 30_000),
    );
    const afterThirtySeconds = await read();
    await repository.markUsed(
      created.id,
      tenantId,
      new Date(now.getTime() + 61_000),
    );

    expect(afterThirtySeconds).toEqual(now);
    await expect(read()).resolves.toEqual(new Date(now.getTime() + 61_000));
  });
});
