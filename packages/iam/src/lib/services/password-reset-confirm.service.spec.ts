import { AuthClock } from '../adapters/auth-clock';
import { PasswordHasher } from '../adapters/password-hasher';
import { PasswordResetCrypto } from '../adapters/password-reset-crypto';
import { PasswordResetRateLimiter } from '../ports/password-reset-rate-limiter.port';
import { PasswordResetRepository } from '../repositories/password-reset.repository';
import { PasswordResetConfirmService } from './password-reset-confirm.service';

describe('PasswordResetConfirmService', () => {
  let limiter: jest.Mocked<PasswordResetRateLimiter>;
  let repository: jest.Mocked<PasswordResetRepository>;
  let crypto: PasswordResetCrypto;
  let hasher: PasswordHasher;
  let clock: AuthClock;
  let service: PasswordResetConfirmService;

  const testSecret =
    '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  const fixedNow = new Date('2026-09-16T10:00:00.000Z');
  const rawToken = 'delivery-id.mac-value';

  beforeEach(() => {
    limiter = {
      consumeIp: jest.fn(),
      reserveEmail: jest.fn(),
      consumeConfirmAttempt: jest.fn().mockResolvedValue(true),
    };
    repository = {
      findTarget: jest.fn(),
      createResetToken: jest.fn(),
      consumeResetToken: jest.fn(),
    };
    crypto = new PasswordResetCrypto({
      secret: testSecret,
      webOrigin: 'http://localhost:2324',
    });
    hasher = new PasswordHasher();
    clock = {
      now: jest.fn().mockReturnValue(fixedNow),
    } as unknown as AuthClock;

    service = new PasswordResetConfirmService(
      limiter,
      repository,
      crypto,
      hasher,
      clock,
    );
  });

  it('confirms the reset and returns generic success when the repository confirms', async () => {
    repository.consumeResetToken.mockResolvedValue({ outcome: 'confirmed' });

    const result = await service.confirmPasswordReset(
      { token: rawToken, newPassword: 'NewPassw0rd!' },
      { requestId: 'req-1', peerIp: '1.2.3.4' },
    );

    expect(result).toEqual({ messageKey: 'auth.passwordResetConfirmed' });
    expect(limiter.consumeConfirmAttempt).toHaveBeenCalledWith(
      crypto.ipDigest('1.2.3.4'),
    );
    expect(repository.consumeResetToken).toHaveBeenCalledWith(
      expect.objectContaining({
        tokenHash: crypto.hash(rawToken),
        now: fixedNow,
      }),
    );
    const call = repository.consumeResetToken.mock.calls[0]?.[0];
    expect(
      call && (await hasher.verify(call.newPasswordHash, 'NewPassw0rd!')),
    ).toBe(true);
  });

  it('throws rate limited error when the IP quota is exceeded', async () => {
    limiter.consumeConfirmAttempt.mockResolvedValue(false);

    await expect(
      service.confirmPasswordReset(
        { token: rawToken, newPassword: 'NewPassw0rd!' },
        { requestId: 'req-1', peerIp: '1.2.3.4' },
      ),
    ).rejects.toThrow(
      expect.objectContaining({ code: 'AUTH.PASSWORD_RESET_RATE_LIMITED' }),
    );
    expect(repository.consumeResetToken).not.toHaveBeenCalled();
  });

  it('throws token invalid error when the repository reports an invalid token', async () => {
    repository.consumeResetToken.mockResolvedValue({ outcome: 'invalid' });

    await expect(
      service.confirmPasswordReset(
        { token: rawToken, newPassword: 'NewPassw0rd!' },
        { requestId: 'req-1', peerIp: '1.2.3.4' },
      ),
    ).rejects.toThrow(
      expect.objectContaining({ code: 'AUTH.PASSWORD_RESET_TOKEN_INVALID' }),
    );
  });
});
