import 'reflect-metadata';
import { randomUUID, createHash } from 'node:crypto';

import { PrismaClient } from '@prisma/client';

import { PrismaService } from '@smartchain/db';

import { PasswordHasher } from '../adapters/password-hasher';
import { PasswordResetCrypto } from '../adapters/password-reset-crypto';
import { PrismaPasswordResetRepository } from './prisma-password-reset.repository';

function requiredTestUrl(name: string): string {
  const value = process.env[name];
  if (!value || !new URL(value).pathname.endsWith('_test'))
    throw new Error(`${name} must point to a dedicated *_test database`);
  return value;
}

describe('PrismaPasswordResetRepository.consumeResetToken with real PostgreSQL RLS', () => {
  const ownerDb = new PrismaClient({
    datasources: { db: { url: requiredTestUrl('AUTH_TEST_OWNER_URL') } },
  });
  const db = new PrismaService({
    datasources: { db: { url: requiredTestUrl('AUTH_TEST_APP_URL') } },
  });
  const crypto = new PasswordResetCrypto({
    secret: '0'.repeat(64),
    webOrigin: 'http://localhost:2324',
  });
  const hasher = new PasswordHasher();
  const repo = new PrismaPasswordResetRepository(db, crypto, hasher);

  const tenantId = randomUUID();
  const userId = randomUUID();
  const email = `pwreset-${userId}@example.test`;
  const currentPassword = 'OldPassw0rd!';
  const newPassword = 'NewPassw0rd!';
  // The RLS policy filters `expires_at > now()` using the real PostgreSQL clock, so
  // fixtures must be anchored to actual wall-clock time, not a fixed historical Date.
  const now = new Date();
  let currentPasswordHash: string;

  function hashOf(rawToken: string): string {
    return createHash('sha256').update(rawToken).digest('hex');
  }

  beforeAll(async () => {
    currentPasswordHash = await hasher.hash(currentPassword);
    await ownerDb.tenant.create({
      data: { id: tenantId, name: 'Reset Test', slug: `reset-${tenantId}` },
    });
    await ownerDb.user.create({
      data: {
        id: userId,
        tenantId,
        email,
        passwordHash: currentPasswordHash,
        fullName: 'Reset Test User',
      },
    });
  });

  afterAll(async () => {
    await ownerDb.userToken.deleteMany({ where: { tenantId } });
    await ownerDb.refreshToken.deleteMany({ where: { tenantId } });
    await ownerDb.user.deleteMany({ where: { id: userId } });
    await ownerDb.tenant.deleteMany({ where: { id: tenantId } });
    await db.$disconnect();
    await ownerDb.$disconnect();
  });

  beforeEach(async () => {
    await ownerDb.userToken.deleteMany({ where: { tenantId } });
    await ownerDb.refreshToken.deleteMany({ where: { tenantId } });
    await ownerDb.user.update({
      where: { id: userId },
      data: {
        status: 'ACTIVE',
        deletedAt: null,
        passwordHash: currentPasswordHash,
      },
    });
    await ownerDb.tenant.update({
      where: { id: tenantId },
      data: { status: 'ACTIVE', deletedAt: null },
    });
  });

  it('is invisible pre-auth without any RLS context, so an unknown token hash is rejected', async () => {
    const anon = await db.$queryRaw<
      { n: bigint }[]
    >`SELECT count(*)::bigint AS n FROM user_tokens`;
    expect(Number(anon[0]?.n)).toBe(0);

    await expect(
      repo.consumeResetToken({
        tokenHash: hashOf('unknown-delivery.unknown-mac'),
        newPassword,
        now,
      }),
    ).resolves.toEqual({ outcome: 'invalid' });
  });

  it('claims a valid token pre-auth, updates the password and revokes sessions', async () => {
    const rawToken = `${randomUUID()}.mac-value`;
    const tokenHash = hashOf(rawToken);
    await ownerDb.userToken.create({
      data: {
        id: randomUUID(),
        tenantId,
        userId,
        type: 'PASSWORD_RESET',
        tokenHash,
        expiresAt: new Date(now.getTime() + 900_000),
      },
    });
    const otherToken = await ownerDb.userToken.create({
      data: {
        id: randomUUID(),
        tenantId,
        userId,
        type: 'PASSWORD_RESET',
        tokenHash: hashOf(`${randomUUID()}.other-mac`),
        expiresAt: new Date(now.getTime() + 900_000),
      },
    });
    const session = await ownerDb.refreshToken.create({
      data: {
        id: randomUUID(),
        tokenHash: randomUUID(),
        userId,
        tenantId,
        expiresAt: new Date(now.getTime() + 86_400_000),
      },
    });

    await expect(
      repo.consumeResetToken({ tokenHash, newPassword, now }),
    ).resolves.toEqual({ outcome: 'confirmed' });

    const storedHash = (
      await ownerDb.user.findUniqueOrThrow({ where: { id: userId } })
    ).passwordHash;
    await expect(hasher.verify(storedHash, newPassword)).resolves.toBe(true);
    expect(
      (
        await ownerDb.userToken.findUniqueOrThrow({
          where: { id: otherToken.id },
        })
      ).usedAt,
    ).not.toBeNull();
    expect(
      (
        await ownerDb.refreshToken.findUniqueOrThrow({
          where: { id: session.id },
        })
      ).revokedAt,
    ).not.toBeNull();
  });

  it('rejects replay of an already-used token (invisible at the RLS layer once used)', async () => {
    const rawToken = `${randomUUID()}.mac-value`;
    const tokenHash = hashOf(rawToken);
    await ownerDb.userToken.create({
      data: {
        id: randomUUID(),
        tenantId,
        userId,
        type: 'PASSWORD_RESET',
        tokenHash,
        expiresAt: new Date(now.getTime() + 900_000),
      },
    });

    await expect(
      repo.consumeResetToken({ tokenHash, newPassword, now }),
    ).resolves.toEqual({ outcome: 'confirmed' });
    await expect(
      repo.consumeResetToken({
        tokenHash,
        newPassword: 'AnotherPassw0rd!',
        now,
      }),
    ).resolves.toEqual({ outcome: 'invalid' });

    const storedHash = (
      await ownerDb.user.findUniqueOrThrow({ where: { id: userId } })
    ).passwordHash;
    await expect(hasher.verify(storedHash, newPassword)).resolves.toBe(true);
  });

  it('rejects an expired token (invisible at the RLS layer)', async () => {
    const rawToken = `${randomUUID()}.mac-value`;
    const tokenHash = hashOf(rawToken);
    await ownerDb.userToken.create({
      data: {
        id: randomUUID(),
        tenantId,
        userId,
        type: 'PASSWORD_RESET',
        tokenHash,
        expiresAt: new Date(now.getTime() - 1_000),
      },
    });

    await expect(
      repo.consumeResetToken({ tokenHash, newPassword, now }),
    ).resolves.toEqual({ outcome: 'invalid' });
  });

  it('resolves exactly one winner when the same valid token is consumed concurrently', async () => {
    const rawToken = `${randomUUID()}.mac-value`;
    const tokenHash = hashOf(rawToken);
    await ownerDb.userToken.create({
      data: {
        id: randomUUID(),
        tenantId,
        userId,
        type: 'PASSWORD_RESET',
        tokenHash,
        expiresAt: new Date(now.getTime() + 900_000),
      },
    });

    const results = await Promise.all([
      repo.consumeResetToken({ tokenHash, newPassword: 'PasswordA1!', now }),
      repo.consumeResetToken({ tokenHash, newPassword: 'PasswordB1!', now }),
    ]);

    expect(results.filter((r) => r.outcome === 'confirmed')).toHaveLength(1);
    expect(results.filter((r) => r.outcome === 'invalid')).toHaveLength(1);
  });

  it('rejects and does not change the password when the account is no longer active', async () => {
    const rawToken = `${randomUUID()}.mac-value`;
    const tokenHash = hashOf(rawToken);
    await ownerDb.userToken.create({
      data: {
        id: randomUUID(),
        tenantId,
        userId,
        type: 'PASSWORD_RESET',
        tokenHash,
        expiresAt: new Date(now.getTime() + 900_000),
      },
    });
    await ownerDb.user.update({
      where: { id: userId },
      data: { status: 'LOCKED' },
    });

    await expect(
      repo.consumeResetToken({ tokenHash, newPassword, now }),
    ).resolves.toEqual({ outcome: 'invalid' });
    expect(
      (await ownerDb.user.findUniqueOrThrow({ where: { id: userId } }))
        .passwordHash,
    ).toBe(currentPasswordHash);
  });

  it('rejects and leaves the token unused when the new password matches the current one', async () => {
    const rawToken = `${randomUUID()}.mac-value`;
    const tokenHash = hashOf(rawToken);
    const token = await ownerDb.userToken.create({
      data: {
        id: randomUUID(),
        tenantId,
        userId,
        type: 'PASSWORD_RESET',
        tokenHash,
        expiresAt: new Date(now.getTime() + 900_000),
      },
    });
    const session = await ownerDb.refreshToken.create({
      data: {
        id: randomUUID(),
        tokenHash: randomUUID(),
        userId,
        tenantId,
        expiresAt: new Date(now.getTime() + 86_400_000),
      },
    });

    await expect(
      repo.consumeResetToken({ tokenHash, newPassword: currentPassword, now }),
    ).resolves.toEqual({ outcome: 'same_as_current' });

    expect(
      (await ownerDb.userToken.findUniqueOrThrow({ where: { id: token.id } }))
        .usedAt,
    ).toBeNull();
    expect(
      (
        await ownerDb.refreshToken.findUniqueOrThrow({
          where: { id: session.id },
        })
      ).revokedAt,
    ).toBeNull();

    // The same token is still usable afterwards with a genuinely new password.
    await expect(
      repo.consumeResetToken({ tokenHash, newPassword, now }),
    ).resolves.toEqual({ outcome: 'confirmed' });
  });
});

describe('PrismaPasswordResetRepository.consumeResetToken for a platform account (Super Admin) with real PostgreSQL RLS', () => {
  const ownerDb = new PrismaClient({
    datasources: { db: { url: requiredTestUrl('AUTH_TEST_OWNER_URL') } },
  });
  const db = new PrismaService({
    datasources: { db: { url: requiredTestUrl('AUTH_TEST_APP_URL') } },
  });
  const crypto = new PasswordResetCrypto({
    secret: '0'.repeat(64),
    webOrigin: 'http://localhost:2324',
  });
  const hasher = new PasswordHasher();
  const repo = new PrismaPasswordResetRepository(db, crypto, hasher);

  const platformUserId = randomUUID();
  const email = `pwreset-admin-${platformUserId}@example.test`;
  const currentPassword = 'OldPassw0rd!';
  const newPassword = 'NewPassw0rd!';
  const now = new Date();
  let currentPasswordHash: string;

  function hashOf(rawToken: string): string {
    return createHash('sha256').update(rawToken).digest('hex');
  }

  beforeAll(async () => {
    currentPasswordHash = await hasher.hash(currentPassword);
    await ownerDb.platformUser.create({
      data: {
        id: platformUserId,
        email,
        passwordHash: currentPasswordHash,
        fullName: 'Reset Test Admin',
      },
    });
  });

  afterAll(async () => {
    await ownerDb.userToken.deleteMany({ where: { platformUserId } });
    await ownerDb.refreshToken.deleteMany({ where: { platformUserId } });
    await ownerDb.platformUser.deleteMany({ where: { id: platformUserId } });
    await db.$disconnect();
    await ownerDb.$disconnect();
  });

  beforeEach(async () => {
    await ownerDb.userToken.deleteMany({ where: { platformUserId } });
    await ownerDb.refreshToken.deleteMany({ where: { platformUserId } });
    await ownerDb.platformUser.update({
      where: { id: platformUserId },
      data: {
        status: 'ACTIVE',
        deletedAt: null,
        passwordHash: currentPasswordHash,
      },
    });
  });

  it('claims a platform-owned token pre-auth, updates the password hash and revokes platform sessions', async () => {
    const rawToken = `${randomUUID()}.mac-value`;
    const tokenHash = hashOf(rawToken);
    await ownerDb.userToken.create({
      data: {
        id: randomUUID(),
        platformUserId,
        type: 'PASSWORD_RESET',
        tokenHash,
        expiresAt: new Date(now.getTime() + 900_000),
      },
    });
    const session = await ownerDb.refreshToken.create({
      data: {
        id: randomUUID(),
        tokenHash: randomUUID(),
        platformUserId,
        expiresAt: new Date(now.getTime() + 86_400_000),
      },
    });

    await expect(
      repo.consumeResetToken({ tokenHash, newPassword, now }),
    ).resolves.toEqual({ outcome: 'confirmed' });

    const storedHash = (
      await ownerDb.platformUser.findUniqueOrThrow({
        where: { id: platformUserId },
      })
    ).passwordHash;
    await expect(hasher.verify(storedHash, newPassword)).resolves.toBe(true);
    expect(
      (
        await ownerDb.refreshToken.findUniqueOrThrow({
          where: { id: session.id },
        })
      ).revokedAt,
    ).not.toBeNull();
  });

  it('rejects and leaves the token unused when the new password matches the current one', async () => {
    const rawToken = `${randomUUID()}.mac-value`;
    const tokenHash = hashOf(rawToken);
    const token = await ownerDb.userToken.create({
      data: {
        id: randomUUID(),
        platformUserId,
        type: 'PASSWORD_RESET',
        tokenHash,
        expiresAt: new Date(now.getTime() + 900_000),
      },
    });

    await expect(
      repo.consumeResetToken({ tokenHash, newPassword: currentPassword, now }),
    ).resolves.toEqual({ outcome: 'same_as_current' });

    expect(
      (await ownerDb.userToken.findUniqueOrThrow({ where: { id: token.id } }))
        .usedAt,
    ).toBeNull();
  });

  it('a tenant transaction cannot see or claim a platform-owned token', async () => {
    const rawToken = `${randomUUID()}.mac-value`;
    const tokenHash = hashOf(rawToken);
    await ownerDb.userToken.create({
      data: {
        id: randomUUID(),
        platformUserId,
        type: 'PASSWORD_RESET',
        tokenHash,
        expiresAt: new Date(now.getTime() + 900_000),
      },
    });

    const unrelatedTenantId = randomUUID();
    await ownerDb.tenant.create({
      data: {
        id: unrelatedTenantId,
        name: 'Unrelated',
        slug: `unrelated-${unrelatedTenantId}`,
      },
    });
    try {
      const rowVisibleToTenant = await db.withTenant(unrelatedTenantId, (tx) =>
        tx.userToken.findFirst({ where: { tokenHash } }),
      );
      expect(rowVisibleToTenant).toBeNull();
    } finally {
      await ownerDb.tenant.deleteMany({ where: { id: unrelatedTenantId } });
    }
  });
});
