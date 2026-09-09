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

  const dbNow = new Date('2026-09-08T10:00:05.000Z');

  const mockTx = {
    $executeRaw: jest.fn().mockResolvedValue(1),
    $queryRaw: jest.fn(),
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
      issue: jest.fn(() => 'issued-token'),
      hash: jest.fn(() => 'hash'),
    };
    mockTx.$queryRaw.mockImplementation(
      async (strings: TemplateStringsArray) => {
        const sql = Array.isArray(strings)
          ? strings.join(' ')
          : String(strings);
        if (
          sql.includes('clock_timestamp() AS db_now') &&
          !sql.includes('password_reset_deliveries')
        ) {
          return [{ db_now: dbNow }];
        }
        if (sql.includes('FOR UPDATE')) {
          return [{ id: 'deliv-1' }];
        }
        return [];
      },
    );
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

    it('wraps Prisma transient errors in ApplicationError with code AUTH.PASSWORD_RESET_UNAVAILABLE', async () => {
      mockDb.$transaction.mockRejectedValueOnce({ code: 'P1001' });
      await expect(
        repository.findTarget('err@example.com'),
      ).rejects.toMatchObject({
        code: 'AUTH.PASSWORD_RESET_UNAVAILABLE',
        retryable: true,
      });
    });

    it('passes through Prisma non-transient schema/constraint errors without wrapping as unavailable', async () => {
      const constraintErr = {
        code: 'P2002',
        message: 'Unique constraint failed',
      };
      mockDb.$transaction.mockRejectedValueOnce(constraintErr);
      await expect(repository.findTarget('err@example.com')).rejects.toBe(
        constraintErr,
      );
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

    const requestedAtMs = Date.parse(command.requestedAt);
    const expectedExpiresAt = new Date(requestedAtMs + 900_000);

    const input: ResetPreparation = {
      command,
      tokenHash: 'token-hash-hex',
      expiresAt: expectedExpiresAt,
      now: new Date('2026-09-08T10:00:05.000Z'),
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
        expiresAt: expectedExpiresAt,
      });
      mockTx.passwordResetDelivery.findFirst.mockResolvedValue({
        id: 'delivery-uuid',
        status: 'SENT',
      });

      const res = await repository.prepare(input);
      expect(res.outcome).toBe('sent');
    });

    it('should return ready with expiresAt when delivery is PENDING', async () => {
      mockTx.userToken.findFirst.mockResolvedValue({
        id: 'delivery-uuid',
        userId: 'user-123',
        tokenHash: 'token-hash-hex',
        expiresAt: expectedExpiresAt,
      });
      mockTx.passwordResetDelivery.findFirst.mockResolvedValue({
        id: 'delivery-uuid',
        status: 'PENDING',
      });

      const res = await repository.prepare(input);
      expect(res.outcome).toBe('ready');
      if (res.outcome === 'ready') {
        expect(res.expiresAt).toEqual(expectedExpiresAt);
      }
    });

    it('should throw state conflict on owner or hash mismatch', async () => {
      mockTx.userToken.findFirst.mockResolvedValue({
        id: 'delivery-uuid',
        userId: 'user-diff',
        tokenHash: 'token-hash-hex',
        expiresAt: expectedExpiresAt,
      });
      mockTx.passwordResetDelivery.findFirst.mockResolvedValue({
        id: 'delivery-uuid',
        status: 'PENDING',
      });

      await expect(repository.prepare(input)).rejects.toMatchObject({
        code: 'AUTH.PASSWORD_RESET_STATE_CONFLICT',
      });
    });

    it('should throw state conflict on expiresAt mismatch', async () => {
      mockTx.userToken.findFirst.mockResolvedValue({
        id: 'delivery-uuid',
        userId: 'user-123',
        tokenHash: 'token-hash-hex',
        expiresAt: new Date(expectedExpiresAt.getTime() + 60_000), // mismatched expiry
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
        expiresAt: expectedExpiresAt,
      });
      mockTx.passwordResetDelivery.findFirst.mockResolvedValue(null);

      await expect(repository.prepare(input)).rejects.toMatchObject({
        code: 'AUTH.PASSWORD_RESET_STATE_CONFLICT',
      });
    });
  });

  describe('claim', () => {
    const owner: ResetOwner = { userId: 'u1', tenantId: 't1' };
    const tokenExpiresAt = new Date('2026-09-08T10:15:00.000Z');

    it('returns claimed when row is pending and atomic update succeeds', async () => {
      mockTx.$queryRaw.mockImplementation(
        async (strings: TemplateStringsArray) => {
          const sql = Array.isArray(strings)
            ? strings.join(' ')
            : String(strings);
          if (sql.includes('FOR UPDATE')) {
            return [{ id: 'deliv-1' }];
          }
          return [
            {
              delivery_id: 'deliv-1',
              delivery_status: 'PENDING',
              delivery_lease_id: null,
              delivery_lease_expires_at: null,
              db_now: dbNow,
              token_expires_at: tokenExpiresAt,
              token_used_at: null,
              token_user_id: 'u1',
            },
          ];
        },
      );
      mockTx.$executeRaw.mockResolvedValue(1);

      const res = await repository.claim(owner, 'deliv-1', 'lease-1');
      expect(res).toEqual({ status: 'claimed', leaseId: 'lease-1' });
    });

    it('returns busy when live lease is active', async () => {
      const liveLeaseExpiresAt = new Date(dbNow.getTime() + 45_000);
      mockTx.$queryRaw.mockImplementation(
        async (strings: TemplateStringsArray) => {
          const sql = Array.isArray(strings)
            ? strings.join(' ')
            : String(strings);
          if (sql.includes('FOR UPDATE')) {
            return [{ id: 'deliv-1' }];
          }
          return [
            {
              delivery_id: 'deliv-1',
              delivery_status: 'SENDING',
              delivery_lease_id: 'other-lease',
              delivery_lease_expires_at: liveLeaseExpiresAt,
              db_now: dbNow,
              token_expires_at: tokenExpiresAt,
              token_used_at: null,
              token_user_id: 'u1',
            },
          ];
        },
      );

      const res = await repository.claim(owner, 'deliv-1', 'lease-1');
      expect(res).toEqual({ status: 'busy', retryAfterMs: 45_000 });
    });

    it('returns terminal when delivery is already SENT', async () => {
      mockTx.$queryRaw.mockImplementation(
        async (strings: TemplateStringsArray) => {
          const sql = Array.isArray(strings)
            ? strings.join(' ')
            : String(strings);
          if (sql.includes('FOR UPDATE')) {
            return [{ id: 'deliv-1' }];
          }
          return [
            {
              delivery_id: 'deliv-1',
              delivery_status: 'SENT',
              delivery_lease_id: null,
              delivery_lease_expires_at: null,
              db_now: dbNow,
              token_expires_at: tokenExpiresAt,
              token_used_at: null,
              token_user_id: 'u1',
            },
          ];
        },
      );

      const res = await repository.claim(owner, 'deliv-1', 'lease-1');
      expect(res).toEqual({ status: 'terminal', deliveryStatus: 'SENT' });
    });

    it('returns conflict when row not found', async () => {
      mockTx.$queryRaw.mockResolvedValue([]);
      const res = await repository.claim(owner, 'deliv-1', 'lease-1');
      expect(res).toEqual({ status: 'conflict' });
    });
  });

  describe('loadReadyRecipient', () => {
    const owner: ResetOwner = { userId: 'u1', tenantId: 't1' };
    const command: ResetCommand & { readonly target: ResetOwner } = {
      version: 1,
      deliveryId: 'deliv-1',
      requestId: 'req-1',
      requestedAt: '2026-09-08T12:00:00.000Z',
      selectorDigest: 'digest-user@example.com',
      target: owner,
    };
    const testNow = new Date('2026-09-08T12:00:05.000Z');
    const tokenExpiresAt = new Date('2026-09-08T12:15:00.000Z');
    const leaseExpiresAt = new Date('2026-09-08T12:02:00.000Z');

    it('returns ready with recipient, leaseRemainingMs and tokenRemainingMs when valid lease and user active', async () => {
      mockTx.$queryRaw.mockResolvedValue([
        {
          delivery_status: 'SENDING',
          delivery_lease_id: 'lease-1',
          delivery_lease_expires_at: leaseExpiresAt,
          db_now: testNow,
          token_expires_at: tokenExpiresAt,
          token_used_at: null,
          token_hash: 'hash',
          user_status: 'ACTIVE',
          user_email: 'user@example.com',
          user_deleted_at: null,
          tenant_status: 'ACTIVE',
          tenant_deleted_at: null,
        },
      ]);

      const res = await repository.loadReadyRecipient(command, 'lease-1');
      expect(res).toEqual({
        status: 'ready',
        recipient: {
          userId: 'u1',
          tenantId: 't1',
          email: 'user@example.com',
        },
        leaseRemainingMs: leaseExpiresAt.getTime() - testNow.getTime(),
        tokenRemainingMs: tokenExpiresAt.getTime() - testNow.getTime(),
      });
    });

    it('returns busy when remaining lease is less than 30s', async () => {
      const shortLease = new Date(testNow.getTime() + 20_000); // 20s remaining (< 30s)
      mockTx.$queryRaw.mockResolvedValue([
        {
          delivery_status: 'SENDING',
          delivery_lease_id: 'lease-1',
          delivery_lease_expires_at: shortLease,
          db_now: testNow,
          token_expires_at: tokenExpiresAt,
          token_used_at: null,
          token_hash: 'hash',
          user_status: 'ACTIVE',
          user_email: 'user@example.com',
          user_deleted_at: null,
          tenant_status: 'ACTIVE',
          tenant_deleted_at: null,
        },
      ]);

      const res = await repository.loadReadyRecipient(command, 'lease-1');
      expect(res).toEqual({
        status: 'busy',
        retryAfterMs: 20_000,
      });
    });

    it('throws state conflict when leaseId does not match', async () => {
      mockTx.$queryRaw.mockResolvedValue([
        {
          delivery_status: 'SENDING',
          delivery_lease_id: 'different-lease',
          delivery_lease_expires_at: leaseExpiresAt,
          db_now: testNow,
          token_expires_at: tokenExpiresAt,
          token_used_at: null,
          token_hash: 'hash',
          user_status: 'ACTIVE',
          user_email: 'user@example.com',
          user_deleted_at: null,
          tenant_status: 'ACTIVE',
          tenant_deleted_at: null,
        },
      ]);

      await expect(
        repository.loadReadyRecipient(command, 'lease-1'),
      ).rejects.toMatchObject({
        code: 'AUTH.PASSWORD_RESET_STATE_CONFLICT',
      });
    });
  });

  describe('markSent', () => {
    it('returns true when row was updated to SENT', async () => {
      mockTx.$executeRaw.mockResolvedValue(1);
      const res = await repository.markSent(
        { userId: 'u1', tenantId: 't1' },
        'deliv-1',
        'lease-1',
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

  describe('getDeliveryState', () => {
    it('returns delivery status and leaseId', async () => {
      mockTx.passwordResetDelivery.findFirst.mockResolvedValue({
        status: 'SENT',
        leaseId: null,
      });

      const res = await repository.getDeliveryState(
        { userId: 'u1', tenantId: 't1' },
        'deliv-1',
      );
      expect(res).toEqual({ status: 'SENT', leaseId: null });
    });
  });
});
