import { randomUUID } from 'node:crypto';

import type { PrismaService } from '@smartchain/db';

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
  let tx: {
    $executeRaw: jest.Mock;
    user: { findMany: jest.Mock; findFirst: jest.Mock };
    userToken: { findUnique: jest.Mock; create: jest.Mock };
  };
  let db: jest.Mocked<Pick<PrismaService, '$transaction' | 'withTenant'>>;
  let repo: PrismaPasswordResetRepository;

  beforeEach(() => {
    crypto = new PasswordResetCrypto({
      secret: testSecret,
      webOrigin: 'http://localhost:2324',
    });
    tx = {
      $executeRaw: jest.fn(),
      user: { findMany: jest.fn(), findFirst: jest.fn() },
      userToken: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn(),
      },
    };
    db = {
      $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
      withTenant: jest.fn((_id: string, fn: (t: typeof tx) => unknown) =>
        fn(tx),
      ),
    } as unknown as jest.Mocked<
      Pick<PrismaService, '$transaction' | 'withTenant'>
    >;
    repo = new PrismaPasswordResetRepository(
      db as unknown as PrismaService,
      crypto,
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
  });
});
