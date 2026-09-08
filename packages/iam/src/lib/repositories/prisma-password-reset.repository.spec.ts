import type { PrismaService } from '@smartchain/db';

import type { PasswordResetCrypto } from '../adapters/password-reset-crypto';
import {
  ResetCommand,
  ResetOwner,
  ResetPreparation,
} from '../domain/password-reset.types';
import { PrismaPasswordResetRepository } from './prisma-password-reset.repository';

describe('PrismaPasswordResetRepository (Unit)', () => {
  let mockDb: {
    $transaction: jest.Mock;
    withTenant: jest.Mock;
  };
  let mockCrypto: Partial<PasswordResetCrypto>;
  let repository: PrismaPasswordResetRepository;

  beforeEach(() => {
    mockDb = {
      $transaction: jest.fn((cb) => cb(mockTx)),
      withTenant: jest.fn((tenantId, cb) => cb(mockTx)),
    };
    mockCrypto = {
      emailDigest: jest.fn((email) => `digest-${email.toLowerCase()}`),
    };
    repository = new PrismaPasswordResetRepository(
      mockDb as unknown as PrismaService,
      mockCrypto as PasswordResetCrypto,
    );
  });

  const mockTx = {
    $executeRaw: jest.fn().mockResolvedValue(1),
    user: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      update: jest.fn(),
    },
    userToken: {
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    refreshToken: {
      updateMany: jest.fn(),
    },
    outboxEvent: {
      findFirst: jest.fn(),
      create: jest.fn(),
      updateMany: jest.fn(),
    },
  };

  describe('findTarget', () => {
    it('should return ResetOwner when exactly one active user is found', async () => {
      mockTx.user.findMany.mockResolvedValue([
        { id: 'user-123', tenantId: 'tenant-456' },
      ]);

      const target = await repository.findTarget('user@example.com');
      expect(target).toEqual({
        userId: 'user-123',
        tenantId: 'tenant-456',
      });
    });

    it('should return null when no user is found', async () => {
      mockTx.user.findMany.mockResolvedValue([]);

      const target = await repository.findTarget('unknown@example.com');
      expect(target).toBeNull();
    });

    it('should return null when more than one candidate is found', async () => {
      mockTx.user.findMany.mockResolvedValue([
        { id: 'user-1', tenantId: 'tenant-1' },
        { id: 'user-2', tenantId: 'tenant-2' },
      ]);

      const target = await repository.findTarget('ambiguous@example.com');
      expect(target).toBeNull();
    });
  });

  describe('prepare', () => {
    const owner: ResetOwner = {
      userId: 'user-123',
      tenantId: 'tenant-456',
    };

    const command: ResetCommand & { readonly target: ResetOwner } = {
      version: 1,
      deliveryId: 'delivery-uuid',
      requestId: 'req-1',
      requestedAt: '2026-09-08T10:00:00.000Z',
      selectorDigest: 'digest-user@example.com',
      target: owner,
    };

    const input: ResetPreparation = {
      command,
      tokenHash: 'token-hash-hex',
      expiresAt: new Date(Date.now() + 900000),
      now: new Date(),
    };

    it('should create token and outbox event when record does not exist and user is active', async () => {
      mockTx.userToken.findFirst.mockResolvedValue(null);
      mockTx.outboxEvent.findFirst.mockResolvedValue(null);
      mockTx.user.findFirst.mockResolvedValue({
        id: 'user-123',
        tenantId: 'tenant-456',
        email: 'user@example.com',
        status: 'ACTIVE',
        tenant: { status: 'ACTIVE', deletedAt: null },
      });

      const res = await repository.prepare(input);
      expect(res.outcome).toBe('ready');
      if (res.outcome === 'ready') {
        expect(res.recipient.email).toBe('user@example.com');
      }
      expect(mockTx.userToken.create).toHaveBeenCalled();
      expect(mockTx.outboxEvent.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            id: 'delivery-uuid',
            status: 'PENDING',
          }),
        }),
      );
    });

    it('should return published when delivery event is already PUBLISHED', async () => {
      mockTx.userToken.findFirst.mockResolvedValue({
        id: 'delivery-uuid',
        userId: 'user-123',
        tokenHash: 'token-hash-hex',
      });
      mockTx.outboxEvent.findFirst.mockResolvedValue({
        id: 'delivery-uuid',
        status: 'PUBLISHED',
      });

      const res = await repository.prepare(input);
      expect(res.outcome).toBe('published');
    });

    it('should throw state conflict on owner or hash mismatch', async () => {
      mockTx.userToken.findFirst.mockResolvedValue({
        id: 'delivery-uuid',
        userId: 'different-user',
        tokenHash: 'token-hash-hex',
      });
      mockTx.outboxEvent.findFirst.mockResolvedValue({
        id: 'delivery-uuid',
        status: 'PENDING',
      });

      await expect(repository.prepare(input)).rejects.toThrow(
        /Token owner mismatch/,
      );
    });
  });

  describe('markPublished and recordFailure', () => {
    it('should mark outbox event PUBLISHED conditionally from PENDING', async () => {
      await repository.markPublished(
        { userId: 'u1', tenantId: 't1' },
        'deliv-1',
        new Date(),
      );
      expect(mockTx.outboxEvent.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            id: 'deliv-1',
            status: 'PENDING',
          }),
          data: expect.objectContaining({ status: 'PUBLISHED' }),
        }),
      );
    });

    it('should record failure and increment attempts', async () => {
      await repository.recordFailure(
        { userId: 'u1', tenantId: 't1' },
        'deliv-1',
        'SMTP_ERROR',
        true,
        new Date(),
      );
      expect(mockTx.outboxEvent.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            id: 'deliv-1',
            status: 'PENDING',
          }),
          data: expect.objectContaining({
            lastError: 'SMTP_ERROR',
            status: 'FAILED',
          }),
        }),
      );
    });
  });

  describe('findTokenForRedemption', () => {
    it('should set transaction config app.reset_token_id and app.current_tenant and return token with user', async () => {
      const mockRecord = {
        id: 'deliv-1',
        userId: 'u1',
        tenantId: 't1',
        tokenHash: 'hash123',
        expiresAt: new Date(Date.now() + 60000),
        usedAt: null,
        user: {
          id: 'u1',
          email: 'test@example.com',
          status: 'ACTIVE',
          deletedAt: null,
          tenant: {
            id: 't1',
            status: 'ACTIVE',
            deletedAt: null,
          },
        },
      };
      mockTx.userToken.findFirst.mockResolvedValue(mockRecord);
      mockTx.user.findFirst.mockResolvedValue(mockRecord.user);

      const result = await repository.findTokenForRedemption('deliv-1');
      expect(mockDb.$transaction).toHaveBeenCalled();
      expect(mockTx.$executeRaw).toHaveBeenCalled();
      expect(result).toEqual(mockRecord);
    });

    it('should return null when token is not found', async () => {
      mockTx.userToken.findFirst.mockResolvedValue(null);
      const result = await repository.findTokenForRedemption('deliv-unknown');
      expect(result).toBeNull();
    });

    it('should return null when user is not found under tenant', async () => {
      mockTx.userToken.findFirst.mockResolvedValue({
        id: 'deliv-1',
        userId: 'u1',
        tenantId: 't1',
        tokenHash: 'hash123',
        expiresAt: new Date(Date.now() + 60000),
        usedAt: null,
      });
      mockTx.user.findFirst.mockResolvedValue(null);
      const result = await repository.findTokenForRedemption('deliv-1');
      expect(result).toBeNull();
    });
  });

  describe('redeemPassword', () => {
    it('should update password, mark token used, revoke sessions, and record outbox event within tenant', async () => {
      const now = new Date('2026-09-08T12:00:00.000Z');
      await repository.redeemPassword({
        deliveryId: 'deliv-1',
        tenantId: 't1',
        userId: 'u1',
        newPasswordHash: 'argon2-new-hash',
        now,
      });

      expect(mockDb.withTenant).toHaveBeenCalledWith(
        't1',
        expect.any(Function),
      );
      expect(mockTx.$executeRaw).toHaveBeenCalled(); // advisory lock
      expect(mockTx.user.update).toHaveBeenCalledWith({
        where: { id: 'u1', tenantId: 't1' },
        data: {
          passwordHash: 'argon2-new-hash',
          updatedAt: now,
        },
      });
      expect(mockTx.userToken.update).toHaveBeenCalledWith({
        where: { id: 'deliv-1', tenantId: 't1' },
        data: {
          usedAt: now,
          updatedAt: now,
        },
      });
      expect(mockTx.refreshToken.updateMany).toHaveBeenCalledWith({
        where: {
          userId: 'u1',
          tenantId: 't1',
          revokedAt: null,
        },
        data: {
          revokedAt: now,
        },
      });
      expect(mockTx.outboxEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          tenantId: 't1',
          type: 'user.password_reset_confirmed',
          payload: expect.objectContaining({
            userId: 'u1',
            deliveryId: 'deliv-1',
          }),
          status: 'PENDING',
        }),
      });
    });
  });
});
