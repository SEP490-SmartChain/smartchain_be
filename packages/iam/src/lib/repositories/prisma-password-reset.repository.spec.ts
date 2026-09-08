import type { PrismaService } from '@smartchain/db';

import type { PasswordResetCrypto } from '../adapters/password-reset-crypto';
import type {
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
    passwordResetDelivery: {
      findFirst: jest.fn(),
      create: jest.fn(),
      updateMany: jest.fn(),
    },
  };

  beforeEach(() => {
    jest.clearAllMocks();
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

    it('should create token and delivery record when neither exists and user is active', async () => {
      mockTx.userToken.findFirst.mockResolvedValue(null);
      mockTx.passwordResetDelivery.findFirst.mockResolvedValue(null);
      mockTx.user.findFirst.mockResolvedValue({
        id: 'user-123',
        tenantId: 'tenant-456',
        email: 'user@example.com',
        status: 'ACTIVE',
        tenant: { status: 'ACTIVE', deletedAt: null },
      });

      const res = await repository.prepare(input);
      expect(res.outcome).toBe('ready');
      expect(mockTx.userToken.create).toHaveBeenCalled();
      expect(mockTx.passwordResetDelivery.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            id: 'delivery-uuid',
            status: 'PENDING',
          }),
        }),
      );
    });

    it('should return sent when delivery status is already SENT', async () => {
      mockTx.userToken.findFirst.mockResolvedValue({
        id: 'delivery-uuid',
        userId: 'user-123',
        tokenHash: 'token-hash-hex',
      });
      mockTx.passwordResetDelivery.findFirst.mockResolvedValue({
        id: 'delivery-uuid',
        status: 'SENT',
      });

      const res = await repository.prepare(input);
      expect(res.outcome).toBe('sent');
    });

    it('should throw state conflict on owner or hash mismatch', async () => {
      mockTx.userToken.findFirst.mockResolvedValue({
        id: 'delivery-uuid',
        userId: 'user-diff',
        tokenHash: 'token-hash-hex',
      });
      mockTx.passwordResetDelivery.findFirst.mockResolvedValue({
        id: 'delivery-uuid',
        status: 'PENDING',
      });

      await expect(repository.prepare(input)).rejects.toMatchObject({
        code: 'AUTH.PASSWORD_RESET_STATE_CONFLICT',
      });
    });

    it('should throw state conflict on partial record existence (token without delivery)', async () => {
      mockTx.userToken.findFirst.mockResolvedValue({
        id: 'delivery-uuid',
        userId: 'user-123',
        tokenHash: 'token-hash-hex',
      });
      mockTx.passwordResetDelivery.findFirst.mockResolvedValue(null);

      await expect(repository.prepare(input)).rejects.toMatchObject({
        code: 'AUTH.PASSWORD_RESET_STATE_CONFLICT',
      });
    });
  });

  describe('claim', () => {
    it('returns true when atomic update matches exactly one row', async () => {
      mockTx.$executeRaw.mockResolvedValue(1);
      const claimed = await repository.claim(
        { userId: 'u1', tenantId: 't1' },
        'deliv-1',
        'lease-1',
        new Date(),
      );
      expect(claimed).toBe(true);
      expect(mockTx.$executeRaw).toHaveBeenCalled();
    });

    it('returns false when no row was updated (competing lease active)', async () => {
      mockTx.$executeRaw.mockResolvedValue(0);
      const claimed = await repository.claim(
        { userId: 'u1', tenantId: 't1' },
        'deliv-1',
        'lease-1',
        new Date(),
      );
      expect(claimed).toBe(false);
    });
  });

  describe('markSent', () => {
    it('returns true when row was updated to SENT', async () => {
      mockTx.$executeRaw.mockResolvedValue(1);
      const res = await repository.markSent(
        { userId: 'u1', tenantId: 't1' },
        'deliv-1',
        'lease-1',
        new Date(),
      );
      expect(res).toBe(true);
    });
  });

  describe('markSuppressed', () => {
    it('returns true when row was updated to SUPPRESSED', async () => {
      mockTx.$executeRaw.mockResolvedValue(1);
      const res = await repository.markSuppressed(
        { userId: 'u1', tenantId: 't1' },
        'deliv-1',
        'lease-1',
        'SUPPRESSED',
      );
      expect(res).toBe(true);
    });
  });

  describe('recordFailure', () => {
    it('returns true when row was updated with failure count', async () => {
      mockTx.$executeRaw.mockResolvedValue(1);
      const res = await repository.recordFailure(
        { userId: 'u1', tenantId: 't1' },
        'deliv-1',
        'lease-1',
        'SMTP_ERROR',
        false,
      );
      expect(res).toBe(true);
    });
  });
});
