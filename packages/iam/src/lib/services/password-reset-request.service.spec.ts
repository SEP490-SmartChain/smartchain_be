import { AuthClock } from '../adapters/auth-clock';
import { PasswordResetCrypto } from '../adapters/password-reset-crypto';
import { PasswordResetQueue } from '../ports/password-reset-queue.port';
import { PasswordResetRateLimiter } from '../ports/password-reset-rate-limiter.port';
import { PasswordResetRepository } from '../repositories/password-reset.repository';
import { PasswordResetRequestService } from './password-reset-request.service';

describe('PasswordResetRequestService', () => {
  let limiter: jest.Mocked<PasswordResetRateLimiter>;
  let repository: jest.Mocked<PasswordResetRepository>;
  let queue: jest.Mocked<PasswordResetQueue>;
  let crypto: PasswordResetCrypto;
  let clock: AuthClock;
  let service: PasswordResetRequestService;

  const testSecret =
    '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  const fixedNow = new Date('2026-09-08T10:00:00.000Z');

  beforeEach(() => {
    limiter = {
      consumeIp: jest.fn().mockResolvedValue(true),
      reserveEmail: jest.fn().mockResolvedValue(true),
    };
    repository = {
      findTarget: jest.fn(),
      prepare: jest.fn(),
      loadReadyRecipient: jest.fn(),
      markPublished: jest.fn(),
      recordFailure: jest.fn(),
      findTokenForRedemption: jest.fn(),
      redeemPassword: jest.fn(),
    };
    queue = {
      enqueue: jest.fn().mockResolvedValue(undefined),
    };
    crypto = new PasswordResetCrypto({
      secret: testSecret,
      webOrigin: 'http://localhost:3000',
      smtp: {
        host: '127.0.0.1',
        port: 1025,
        from: 'no-reply@smartchain.local',
        secure: false,
        requireTls: false,
      },
    });
    clock = {
      now: jest.fn().mockReturnValue(fixedNow),
    } as unknown as AuthClock;

    service = new PasswordResetRequestService(
      limiter,
      repository,
      queue,
      crypto,
      clock,
    );
  });

  it('should enqueue reset command and return generic success for existing user', async () => {
    repository.findTarget.mockResolvedValue({
      userId: 'user-123',
      tenantId: 'tenant-456',
    });

    const result = await service.requestPasswordReset(
      { email: '  User@Example.COM ' },
      { requestId: 'req-abc', peerIp: '192.168.1.1' },
    );

    expect(result).toEqual({ messageKey: 'auth.passwordResetRequested' });
    expect(limiter.consumeIp).toHaveBeenCalledWith(
      crypto.ipDigest('192.168.1.1'),
    );
    expect(limiter.reserveEmail).toHaveBeenCalledWith(
      crypto.emailDigest('user@example.com'),
    );
    expect(repository.findTarget).toHaveBeenCalledWith('user@example.com');
    expect(queue.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        version: 1,
        requestId: 'req-abc',
        requestedAt: fixedNow.toISOString(),
        selectorDigest: crypto.emailDigest('user@example.com'),
        target: { userId: 'user-123', tenantId: 'tenant-456' },
      }),
    );
  });

  it('should enqueue no-op command (target null) and return identical success for non-existing user', async () => {
    repository.findTarget.mockResolvedValue(null);

    const result = await service.requestPasswordReset(
      { email: 'unknown@example.com' },
      { requestId: 'req-def', peerIp: '192.168.1.1' },
    );

    expect(result).toEqual({ messageKey: 'auth.passwordResetRequested' });
    expect(queue.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        target: null,
      }),
    );
  });

  it('should throw rate limited error when IP quota is exceeded', async () => {
    limiter.consumeIp.mockResolvedValue(false);

    await expect(
      service.requestPasswordReset(
        { email: 'user@example.com' },
        { requestId: 'req-1', peerIp: '1.2.3.4' },
      ),
    ).rejects.toThrow(
      expect.objectContaining({
        code: 'AUTH.PASSWORD_RESET_RATE_LIMITED',
      }),
    );

    expect(limiter.reserveEmail).not.toHaveBeenCalled();
    expect(repository.findTarget).not.toHaveBeenCalled();
    expect(queue.enqueue).not.toHaveBeenCalled();
  });

  it('should return generic success without DB lookup or enqueue when email is suppressed by cooldown', async () => {
    limiter.reserveEmail.mockResolvedValue(false);

    const result = await service.requestPasswordReset(
      { email: 'user@example.com' },
      { requestId: 'req-1', peerIp: '1.2.3.4' },
    );

    expect(result).toEqual({ messageKey: 'auth.passwordResetRequested' });
    expect(repository.findTarget).not.toHaveBeenCalled();
    expect(queue.enqueue).not.toHaveBeenCalled();
  });
});
