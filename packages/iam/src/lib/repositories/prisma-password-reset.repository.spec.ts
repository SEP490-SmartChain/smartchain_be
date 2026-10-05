import { randomUUID } from 'node:crypto';

import type { PrismaService } from '@smartchain/db';

import { PasswordHasher } from '../adapters/password-hasher';
import { PasswordResetCrypto } from '../adapters/password-reset-crypto';
import { PrismaPasswordResetRepository } from './prisma-password-reset.repository';

describe('PrismaPasswordResetRepository', () => {
  const testSecret =
    '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  const tenantId = randomUUID();
  const userId = randomUUID();
  const deliveryId = randomUUID();
  const email = 'user@example.com';

  let crypto: PasswordResetCrypto;
  let hasher: PasswordHasher;
  let tx: {
    $executeRaw: jest.Mock;
    user: { findMany: jest.Mock; findFirst: jest.Mock; update: jest.Mock };
    platformUser: {
      findMany: jest.Mock;
      findFirst: jest.Mock;
      update: jest.Mock;
    };
    userToken: {
      findUnique: jest.Mock;
      findFirst: jest.Mock;
      create: jest.Mock;
      updateMany: jest.Mock;
    };
    refreshToken: { updateMany: jest.Mock };
  };
  let db: jest.Mocked<
    Pick<PrismaService, '$transaction' | 'withTenant' | 'withPlatformUser'>
  >;
  let repo: PrismaPasswordResetRepository;

  beforeEach(() => {
    crypto = new PasswordResetCrypto({
      secret: testSecret,
      webOrigin: 'http://localhost:2324',
    });
    hasher = new PasswordHasher();
    tx = {
      $executeRaw: jest.fn(),
      user: {
        findMany: jest.fn(),
        findFirst: jest.fn(),
        update: jest.fn(),
      },
      platformUser: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn(),
        update: jest.fn(),
      },
      userToken: {
        findUnique: jest.fn().mockResolvedValue(null),
        findFirst: jest.fn(),
        create: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      refreshToken: { updateMany: jest.fn() },
    };
    db = {
      $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
      withTenant: jest.fn((_id: string, fn: (t: typeof tx) => unknown) =>
        fn(tx),
      ),
      withPlatformUser: jest.fn((_id: string, fn: (t: typeof tx) => unknown) =>
        fn(tx),
      ),
    } as unknown as jest.Mocked<
      Pick<PrismaService, '$transaction' | 'withTenant' | 'withPlatformUser'>
    >;
    repo = new PrismaPasswordResetRepository(
      db as unknown as PrismaService,
      crypto,
      hasher,
    );
  });

  describe('findTarget', () => {
    it('returns the single active owner', async () => {
      tx.user.findMany.mockResolvedValue([{ id: userId, tenantId }]);

      await expect(repo.findTarget('  User@Example.com ')).resolves.toEqual({
        userId,
        tenantId,
      });
    });

    it('returns null when there is no match', async () => {
      tx.user.findMany.mockResolvedValue([]);

      await expect(repo.findTarget(email)).resolves.toBeNull();
    });

    it('returns the single active platform owner', async () => {
      const platformUserId = randomUUID();
      tx.user.findMany.mockResolvedValue([]);
      tx.platformUser.findMany.mockResolvedValue([{ id: platformUserId }]);

      await expect(repo.findTarget(email)).resolves.toEqual({
        userId: platformUserId,
        tenantId: null,
      });
    });

    it('returns null when the email matches both a tenant user and a platform user', async () => {
      tx.user.findMany.mockResolvedValue([{ id: userId, tenantId }]);
      tx.platformUser.findMany.mockResolvedValue([{ id: randomUUID() }]);

      await expect(repo.findTarget(email)).resolves.toBeNull();
    });

    it('returns null when the match is ambiguous', async () => {
      tx.user.findMany.mockResolvedValue([
        { id: userId, tenantId },
        { id: randomUUID(), tenantId: randomUUID() },
      ]);

      await expect(repo.findTarget(email)).resolves.toBeNull();
    });
  });

  describe('createResetToken', () => {
    const activeUser = {
      email,
      status: 'ACTIVE',
      tenant: { status: 'ACTIVE', deletedAt: null },
    };

    function input(): Parameters<typeof repo.createResetToken>[0] {
      return {
        owner: { userId, tenantId },
        deliveryId,
        tokenHash: 'a'.repeat(64),
        expiresAt: new Date('2026-09-09T10:15:00.000Z'),
        selectorDigest: crypto.emailDigest(email),
      };
    }

    it('writes a hashed PASSWORD_RESET token for an eligible account', async () => {
      tx.user.findFirst.mockResolvedValue(activeUser);

      await expect(repo.createResetToken(input())).resolves.toEqual({
        outcome: 'created',
        email,
      });
      expect(tx.userToken.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          id: deliveryId,
          type: 'PASSWORD_RESET',
          tokenHash: 'a'.repeat(64),
        }),
      });
    });

    it('is idempotent when the delivery row already exists', async () => {
      tx.user.findFirst.mockResolvedValue(activeUser);
      tx.userToken.findUnique.mockResolvedValue({ id: deliveryId });

      await expect(repo.createResetToken(input())).resolves.toEqual({
        outcome: 'exists',
        email,
      });
      expect(tx.userToken.create).not.toHaveBeenCalled();
    });

    it('suppresses when the account is no longer active', async () => {
      tx.user.findFirst.mockResolvedValue({ ...activeUser, status: 'LOCKED' });

      await expect(repo.createResetToken(input())).resolves.toEqual({
        outcome: 'suppressed',
      });
      expect(tx.userToken.create).not.toHaveBeenCalled();
    });

    it('suppresses when the email no longer matches the selector digest', async () => {
      tx.user.findFirst.mockResolvedValue({
        ...activeUser,
        email: 'changed@example.com',
      });

      await expect(repo.createResetToken(input())).resolves.toEqual({
        outcome: 'suppressed',
      });
    });

    it('writes a hashed PASSWORD_RESET token for an eligible platform account', async () => {
      const platformUserId = randomUUID();
      tx.platformUser.findFirst.mockResolvedValue({
        email,
        status: 'ACTIVE',
      });

      await expect(
        repo.createResetToken({
          ...input(),
          owner: { userId: platformUserId, tenantId: null },
        }),
      ).resolves.toEqual({ outcome: 'created', email });
      expect(tx.userToken.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          id: deliveryId,
          platformUserId,
          type: 'PASSWORD_RESET',
          tokenHash: 'a'.repeat(64),
        }),
      });
    });

    it('suppresses when the platform account is no longer active', async () => {
      const platformUserId = randomUUID();
      tx.platformUser.findFirst.mockResolvedValue({
        email,
        status: 'LOCKED',
      });

      await expect(
        repo.createResetToken({
          ...input(),
          owner: { userId: platformUserId, tenantId: null },
        }),
      ).resolves.toEqual({ outcome: 'suppressed' });
      expect(tx.userToken.create).not.toHaveBeenCalled();
    });
  });

  describe('consumeResetToken', () => {
    const tokenHash = 'b'.repeat(64);
    const newPassword = 'NewPassw0rd!';
    const now = new Date('2026-09-16T10:00:00.000Z');
    let currentPasswordHash: string;

    function input(): Parameters<typeof repo.consumeResetToken>[0] {
      return { tokenHash, newPassword, now };
    }

    beforeEach(async () => {
      currentPasswordHash = await hasher.hash('OldPassw0rd!');
    }, 15000);

    it('returns invalid when no token matches the pre-auth lookup', async () => {
      tx.userToken.findFirst.mockResolvedValue(null);

      await expect(repo.consumeResetToken(input())).resolves.toEqual({
        outcome: 'invalid',
      });
      expect(db.withTenant).not.toHaveBeenCalled();
    });

    it('returns invalid when the token has already been used, without trusting RLS alone to hide it', async () => {
      tx.userToken.findFirst.mockResolvedValue({
        id: deliveryId,
        userId,
        tenantId,
        usedAt: now,
        expiresAt: new Date(now.getTime() + 900_000),
      });

      await expect(repo.consumeResetToken(input())).resolves.toEqual({
        outcome: 'invalid',
      });
      expect(db.withTenant).not.toHaveBeenCalled();
    });

    it('returns invalid when the token has expired, without trusting RLS alone to hide it', async () => {
      tx.userToken.findFirst.mockResolvedValue({
        id: deliveryId,
        userId,
        tenantId,
        usedAt: null,
        expiresAt: new Date(now.getTime() - 1_000),
      });

      await expect(repo.consumeResetToken(input())).resolves.toEqual({
        outcome: 'invalid',
      });
      expect(db.withTenant).not.toHaveBeenCalled();
    });

    it('confirms, updates the password, invalidates other tokens and revokes sessions for an eligible account', async () => {
      tx.userToken.findFirst.mockResolvedValue({
        id: deliveryId,
        userId,
        tenantId,
        usedAt: null,
        expiresAt: new Date(now.getTime() + 900_000),
      });
      tx.userToken.updateMany.mockResolvedValue({ count: 1 });
      tx.user.findFirst.mockResolvedValue({
        passwordHash: currentPasswordHash,
        status: 'ACTIVE',
        tenant: { status: 'ACTIVE', deletedAt: null },
      });

      await expect(repo.consumeResetToken(input())).resolves.toEqual({
        outcome: 'confirmed',
      });

      expect(db.withTenant).toHaveBeenCalledWith(
        tenantId,
        expect.any(Function),
      );
      expect(tx.userToken.updateMany).toHaveBeenCalledWith({
        where: {
          id: deliveryId,
          tenantId,
          usedAt: null,
          expiresAt: { gt: now },
        },
        data: { usedAt: now },
      });
      expect(tx.user.update).toHaveBeenCalledWith({
        where: { id: userId },
        data: { passwordHash: expect.any(String) },
      });
      const storedHash = tx.user.update.mock.calls[0]?.[0]?.data?.passwordHash;
      await expect(hasher.verify(storedHash, newPassword)).resolves.toBe(true);
      expect(tx.userToken.updateMany).toHaveBeenCalledWith({
        where: { userId, tenantId, type: 'PASSWORD_RESET', usedAt: null },
        data: { usedAt: now },
      });
      expect(tx.refreshToken.updateMany).toHaveBeenCalledWith({
        where: { userId, tenantId, revokedAt: null },
        data: { revokedAt: now },
      });
    });

    it('returns invalid when the token was already consumed concurrently', async () => {
      tx.userToken.findFirst.mockResolvedValue({
        id: deliveryId,
        userId,
        tenantId,
        usedAt: null,
        expiresAt: new Date(now.getTime() + 900_000),
      });
      tx.userToken.updateMany.mockResolvedValue({ count: 0 });
      tx.user.findFirst.mockResolvedValue({
        passwordHash: currentPasswordHash,
        status: 'ACTIVE',
        tenant: { status: 'ACTIVE', deletedAt: null },
      });

      await expect(repo.consumeResetToken(input())).resolves.toEqual({
        outcome: 'invalid',
      });
      expect(tx.user.update).not.toHaveBeenCalled();
      expect(tx.refreshToken.updateMany).not.toHaveBeenCalled();
    });

    it('returns invalid without updating the password when the account is no longer active', async () => {
      tx.userToken.findFirst.mockResolvedValue({
        id: deliveryId,
        userId,
        tenantId,
        usedAt: null,
        expiresAt: new Date(now.getTime() + 900_000),
      });
      tx.userToken.updateMany.mockResolvedValueOnce({ count: 1 });
      tx.user.findFirst.mockResolvedValue({
        passwordHash: currentPasswordHash,
        status: 'LOCKED',
        tenant: { status: 'ACTIVE', deletedAt: null },
      });

      await expect(repo.consumeResetToken(input())).resolves.toEqual({
        outcome: 'invalid',
      });
      expect(tx.user.update).not.toHaveBeenCalled();
      expect(tx.refreshToken.updateMany).not.toHaveBeenCalled();
    });

    it('returns same_as_current without claiming the token when the new password matches the current one', async () => {
      tx.userToken.findFirst.mockResolvedValue({
        id: deliveryId,
        userId,
        tenantId,
        usedAt: null,
        expiresAt: new Date(now.getTime() + 900_000),
      });
      tx.user.findFirst.mockResolvedValue({
        passwordHash: await hasher.hash(newPassword),
        status: 'ACTIVE',
        tenant: { status: 'ACTIVE', deletedAt: null },
      });

      await expect(repo.consumeResetToken(input())).resolves.toEqual({
        outcome: 'same_as_current',
      });
      expect(tx.userToken.updateMany).not.toHaveBeenCalled();
      expect(tx.user.update).not.toHaveBeenCalled();
      expect(tx.refreshToken.updateMany).not.toHaveBeenCalled();
    });

    it('confirms a platform account, updates its password hash and revokes its sessions', async () => {
      const platformUserId = randomUUID();
      tx.userToken.findFirst.mockResolvedValue({
        id: deliveryId,
        userId: null,
        tenantId: null,
        platformUserId,
        usedAt: null,
        expiresAt: new Date(now.getTime() + 900_000),
      });
      tx.userToken.updateMany.mockResolvedValue({ count: 1 });
      tx.platformUser.findFirst.mockResolvedValue({
        passwordHash: currentPasswordHash,
        status: 'ACTIVE',
      });

      await expect(repo.consumeResetToken(input())).resolves.toEqual({
        outcome: 'confirmed',
      });

      expect(db.withPlatformUser).toHaveBeenCalledWith(
        platformUserId,
        expect.any(Function),
      );
      expect(tx.userToken.updateMany).toHaveBeenCalledWith({
        where: {
          id: deliveryId,
          platformUserId,
          usedAt: null,
          expiresAt: { gt: now },
        },
        data: { usedAt: now },
      });
      expect(tx.platformUser.update).toHaveBeenCalledWith({
        where: { id: platformUserId },
        data: { passwordHash: expect.any(String) },
      });
      const storedHash =
        tx.platformUser.update.mock.calls[0]?.[0]?.data?.passwordHash;
      await expect(hasher.verify(storedHash, newPassword)).resolves.toBe(true);
      expect(tx.userToken.updateMany).toHaveBeenCalledWith({
        where: { platformUserId, type: 'PASSWORD_RESET', usedAt: null },
        data: { usedAt: now },
      });
      expect(tx.refreshToken.updateMany).toHaveBeenCalledWith({
        where: { platformUserId, revokedAt: null },
        data: { revokedAt: now },
      });
    });

    it('returns same_as_current without claiming the token for a platform account reusing its password', async () => {
      const platformUserId = randomUUID();
      tx.userToken.findFirst.mockResolvedValue({
        id: deliveryId,
        userId: null,
        tenantId: null,
        platformUserId,
        usedAt: null,
        expiresAt: new Date(now.getTime() + 900_000),
      });
      tx.platformUser.findFirst.mockResolvedValue({
        passwordHash: await hasher.hash(newPassword),
        status: 'ACTIVE',
      });

      await expect(repo.consumeResetToken(input())).resolves.toEqual({
        outcome: 'same_as_current',
      });
      expect(tx.userToken.updateMany).not.toHaveBeenCalled();
      expect(tx.platformUser.update).not.toHaveBeenCalled();
      expect(tx.refreshToken.updateMany).not.toHaveBeenCalled();
    });

    it('returns invalid for a platform account that is no longer active', async () => {
      const platformUserId = randomUUID();
      tx.userToken.findFirst.mockResolvedValue({
        id: deliveryId,
        userId: null,
        tenantId: null,
        platformUserId,
        usedAt: null,
        expiresAt: new Date(now.getTime() + 900_000),
      });
      tx.platformUser.findFirst.mockResolvedValue({
        passwordHash: currentPasswordHash,
        status: 'LOCKED',
      });

      await expect(repo.consumeResetToken(input())).resolves.toEqual({
        outcome: 'invalid',
      });
      expect(tx.platformUser.update).not.toHaveBeenCalled();
    });
  });

  describe('verifyResetToken', () => {
    const tokenHash = 'c'.repeat(64);
    const now = new Date('2026-09-16T10:00:00.000Z');
    const notYetExpired = new Date(now.getTime() + 900_000);

    it('returns false when no token matches the pre-auth lookup', async () => {
      tx.userToken.findFirst.mockResolvedValue(null);

      await expect(repo.verifyResetToken(tokenHash, now)).resolves.toBe(false);
      expect(db.withTenant).not.toHaveBeenCalled();
    });

    it('returns true for an eligible account and does not mutate anything', async () => {
      tx.userToken.findFirst.mockResolvedValue({
        userId,
        tenantId,
        usedAt: null,
        expiresAt: notYetExpired,
      });
      tx.user.findFirst.mockResolvedValue({
        status: 'ACTIVE',
        tenant: { status: 'ACTIVE', deletedAt: null },
      });

      await expect(repo.verifyResetToken(tokenHash, now)).resolves.toBe(true);
      expect(tx.userToken.updateMany).not.toHaveBeenCalled();
      expect(tx.user.update).not.toHaveBeenCalled();
    });

    it('returns false when the account is no longer active', async () => {
      tx.userToken.findFirst.mockResolvedValue({
        userId,
        tenantId,
        usedAt: null,
        expiresAt: notYetExpired,
      });
      tx.user.findFirst.mockResolvedValue({
        status: 'LOCKED',
        tenant: { status: 'ACTIVE', deletedAt: null },
      });

      await expect(repo.verifyResetToken(tokenHash, now)).resolves.toBe(false);
    });

    it('returns false when the token has already been used, without trusting RLS alone to hide it', async () => {
      tx.userToken.findFirst.mockResolvedValue({
        userId,
        tenantId,
        usedAt: now,
        expiresAt: notYetExpired,
      });

      await expect(repo.verifyResetToken(tokenHash, now)).resolves.toBe(false);
      expect(db.withTenant).not.toHaveBeenCalled();
    });

    it('returns false when the token has expired, without trusting RLS alone to hide it', async () => {
      tx.userToken.findFirst.mockResolvedValue({
        userId,
        tenantId,
        usedAt: null,
        expiresAt: new Date(now.getTime() - 1_000),
      });

      await expect(repo.verifyResetToken(tokenHash, now)).resolves.toBe(false);
      expect(db.withTenant).not.toHaveBeenCalled();
    });

    it('returns true for an eligible platform account without mutating anything', async () => {
      const platformUserId = randomUUID();
      tx.userToken.findFirst.mockResolvedValue({
        userId: null,
        tenantId: null,
        platformUserId,
        usedAt: null,
        expiresAt: notYetExpired,
      });
      tx.platformUser.findFirst.mockResolvedValue({ status: 'ACTIVE' });

      await expect(repo.verifyResetToken(tokenHash, now)).resolves.toBe(true);
      expect(tx.userToken.updateMany).not.toHaveBeenCalled();
      expect(tx.platformUser.update).not.toHaveBeenCalled();
    });

    it('returns false when the platform account is no longer active', async () => {
      const platformUserId = randomUUID();
      tx.userToken.findFirst.mockResolvedValue({
        userId: null,
        tenantId: null,
        platformUserId,
        usedAt: null,
        expiresAt: notYetExpired,
      });
      tx.platformUser.findFirst.mockResolvedValue({ status: 'LOCKED' });

      await expect(repo.verifyResetToken(tokenHash, now)).resolves.toBe(false);
    });
  });
});
