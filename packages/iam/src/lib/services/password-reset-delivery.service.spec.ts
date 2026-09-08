import { AuthClock } from '../adapters/auth-clock';
import { PasswordResetCrypto } from '../adapters/password-reset-crypto';
import type { PasswordResetConfig } from '../config/password-reset.config';
import { passwordResetDeliveryFailed } from '../domain/password-reset.errors';
import type {
  ResetCommand,
  ResetOwner,
  ResetRecipient,
} from '../domain/password-reset.types';
import type { PasswordResetMailer } from '../ports/password-reset-mailer.port';
import type { PasswordResetRepository } from '../repositories/password-reset.repository';
import { PasswordResetDeliveryService } from './password-reset-delivery.service';

describe('PasswordResetDeliveryService', () => {
  let service: PasswordResetDeliveryService;
  let mockRepository: jest.Mocked<PasswordResetRepository>;
  let mockMailer: jest.Mocked<PasswordResetMailer>;
  let crypto: PasswordResetCrypto;
  let clock: AuthClock;

  const testConfig: PasswordResetConfig = {
    secret: 'b'.repeat(64),
    webOrigin: 'https://app.example.com',
  };

  const now = new Date('2026-09-08T10:00:00.000Z');

  const owner: ResetOwner = {
    userId: 'user-001',
    tenantId: 'tenant-001',
  };

  const commandWithTarget: ResetCommand & { readonly target: ResetOwner } = {
    version: 1,
    deliveryId: '550e8400-e29b-41d4-a716-446655440000',
    requestId: 'req-001',
    requestedAt: '2026-09-08T09:55:00.000Z',
    selectorDigest: 'c'.repeat(64),
    target: owner,
  };

  const validRecipient: ResetRecipient = {
    userId: 'user-001',
    tenantId: 'tenant-001',
    email: 'user@example.com',
  };

  const sampleToken = 'delivery-uuid.token-signature';
  const expiresAt = new Date(Date.now() + 900_000);

  beforeEach(() => {
    clock = { now: () => new Date(now) } as unknown as AuthClock;
    crypto = new PasswordResetCrypto(testConfig);

    mockRepository = {
      findTarget: jest.fn(),
      prepare: jest.fn(),
      loadReadyRecipient: jest.fn(),
      claim: jest.fn(),
      markSent: jest.fn(),
      markSuppressed: jest.fn(),
      recordFailure: jest.fn(),
    } as unknown as jest.Mocked<PasswordResetRepository>;

    mockMailer = {
      send: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<PasswordResetMailer>;

    service = new PasswordResetDeliveryService(
      mockRepository,
      crypto,
      clock,
      mockMailer,
    );
  });

  it('returns suppressed when recipient check returns null', async () => {
    mockRepository.loadReadyRecipient.mockResolvedValue(null);

    const result = await service.deliver(
      commandWithTarget,
      sampleToken,
      expiresAt,
    );

    expect(result).toBe('suppressed');
    expect(mockMailer.send).not.toHaveBeenCalled();
  });

  it('delivers email and returns sent when recipient is valid', async () => {
    mockRepository.loadReadyRecipient.mockResolvedValue(validRecipient);

    const result = await service.deliver(
      commandWithTarget,
      sampleToken,
      expiresAt,
    );

    expect(result).toBe('sent');
    expect(mockMailer.send).toHaveBeenCalledWith(
      expect.objectContaining({
        deliveryId: commandWithTarget.deliveryId,
        requestId: commandWithTarget.requestId,
        toEmail: validRecipient.email,
        resetUrl: expect.stringContaining(
          'https://app.example.com/reset-password#token=',
        ),
        expiresAt,
      }),
    );
  });

  it('re-throws when mailer fails without touching repository lifecycle', async () => {
    mockRepository.loadReadyRecipient.mockResolvedValue(validRecipient);

    const deliveryError = passwordResetDeliveryFailed(
      'SMTP connection refused',
      new Error('ECONNREFUSED'),
      true,
    );
    mockMailer.send.mockRejectedValue(deliveryError);

    await expect(
      service.deliver(commandWithTarget, sampleToken, expiresAt),
    ).rejects.toThrow(deliveryError);

    expect(mockRepository.recordFailure).not.toHaveBeenCalled();
    expect(mockRepository.markSent).not.toHaveBeenCalled();
  });
});
