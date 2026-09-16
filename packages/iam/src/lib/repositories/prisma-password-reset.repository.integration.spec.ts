import 'reflect-metadata';
import { randomUUID, createHash } from 'node:crypto';

import { PrismaClient } from '@prisma/client';

import { PrismaService } from '@smartchain/db';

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
  const repo = new PrismaPasswordResetRepository(db, crypto);

  const tenantId = randomUUID();
  const userId = randomUUID();
  const email = `pwreset-${userId}@example.test`;
  // The RLS policy filters `expires_at > now()` using the real PostgreSQL clock, so
  // fixtures must be anchored to actual wall-clock time, not a fixed historical Date.
  const now = new Date();

  function hashOf(rawToken: string): string {
    return createHash('sha256').update(rawToken).digest('hex');
  }

  beforeAll(async () => {
    await ownerDb.tenant.create({
      data: { id: tenantId, name: 'Reset Test', slug: `reset-${tenantId}` },
    });
    await ownerDb.user.create({
      data: {
        id: userId,
        tenantId,
        email,
        passwordHash: 'old-password-hash',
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
        passwordHash: 'old-password-hash',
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
        newPasswordHash: 'new-hash',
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
      repo.consumeResetToken({ tokenHash, newPasswordHash: 'new-hash', now }),
    ).resolves.toEqual({ outcome: 'confirmed' });

    expect(
      (await ownerDb.user.findUniqueOrThrow({ where: { id: userId } }))
        .passwordHash,
    ).toBe('new-hash');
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
      repo.consumeResetToken({ tokenHash, newPasswordHash: 'new-hash-1', now }),
    ).resolves.toEqual({ outcome: 'confirmed' });
    await expect(
      repo.consumeResetToken({ tokenHash, newPasswordHash: 'new-hash-2', now }),
    ).resolves.toEqual({ outcome: 'invalid' });

    expect(
      (await ownerDb.user.findUniqueOrThrow({ where: { id: userId } }))
        .passwordHash,
    ).toBe('new-hash-1');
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
      repo.consumeResetToken({ tokenHash, newPasswordHash: 'new-hash', now }),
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
      repo.consumeResetToken({ tokenHash, newPasswordHash: 'hash-a', now }),
      repo.consumeResetToken({ tokenHash, newPasswordHash: 'hash-b', now }),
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
      repo.consumeResetToken({ tokenHash, newPasswordHash: 'new-hash', now }),
    ).resolves.toEqual({ outcome: 'invalid' });
    expect(
      (await ownerDb.user.findUniqueOrThrow({ where: { id: userId } }))
        .passwordHash,
    ).toBe('old-password-hash');
  });
});
