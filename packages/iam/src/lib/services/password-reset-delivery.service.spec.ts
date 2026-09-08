import { AuthClock } from '../adapters/auth-clock';
import { PasswordResetCrypto } from '../adapters/password-reset-crypto';
import type { PasswordResetConfig } from '../config/password-reset.config';
import { passwordResetDeliveryFailed } from '../domain/password-reset.errors';
import type {
  ResetCommand,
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
    smtp: {
      host: 'mail.example.com',
      port: 587,
      from: 'noreply@example.com',
      secure: false,
      requireTls: true,
    },
  };

  const now = new Date('2026-09-08T10:00:00.000Z');

  const validCommand: ResetCommand = {
    version: 1,
    deliveryId: '550e8400-e29b-41d4-a716-446655440000',
    requestId: 'req-001',
    requestedAt: '2026-09-08T09:55:00.000Z', // 5 minutes ago, TTL is 15 minutes
    selectorDigest: 'c'.repeat(64),
    target: {
      userId: 'user-001',
      tenantId: 'tenant-001',
    },
  };

  const validRecipient: ResetRecipient = {
    userId: 'user-001',
    tenantId: 'tenant-001',
    email: 'user@example.com',
  };

  beforeEach(() => {
    clock = { now: () => new Date(now) } as unknown as AuthClock;
    crypto = new PasswordResetCrypto(testConfig);

    mockRepository = {
      findTarget: jest.fn(),
      prepare: jest.fn(),
      loadReadyRecipient: jest.fn(),
      markPublished: jest.fn(),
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

  it('skips processing when target is null (no-op job)', async () => {
    const noopCommand: ResetCommand = {
      ...validCommand,
      target: null,
    };

    await service.deliver(noopCommand);

    expect(mockRepository.prepare).not.toHaveBeenCalled();
    expect(mockMailer.send).not.toHaveBeenCalled();
    expect(mockRepository.markPublished).not.toHaveBeenCalled();
  });

  it('skips processing when requestedAt is expired (> 900s ago)', async () => {
    const expiredCommand: ResetCommand = {
      ...validCommand,
      requestedAt: '2026-09-08T09:40:00.000Z', // 20 minutes ago
    };

    await service.deliver(expiredCommand);

    expect(mockRepository.prepare).not.toHaveBeenCalled();
    expect(mockMailer.send).not.toHaveBeenCalled();
  });

  it('throws when requestedAt is invalid', async () => {
    const invalidCommand: ResetCommand = {
      ...validCommand,
      requestedAt: 'not-a-date',
    };

    await expect(service.deliver(invalidCommand)).rejects.toMatchObject({
      code: 'AUTH.PASSWORD_RESET_JOB_INVALID',
    });
  });

  it('skips email send when prepare outcome is suppressed, published, or failed', async () => {
    mockRepository.prepare.mockResolvedValue({ outcome: 'suppressed' });

    await service.deliver(validCommand);

    expect(mockRepository.prepare).toHaveBeenCalledTimes(1);
    expect(mockRepository.loadReadyRecipient).not.toHaveBeenCalled();
    expect(mockMailer.send).not.toHaveBeenCalled();
  });

  it('skips email send when recipient check on reload returns null', async () => {
    mockRepository.prepare.mockResolvedValue({
      outcome: 'ready',
      recipient: validRecipient,
    });
    mockRepository.loadReadyRecipient.mockResolvedValue(null);

    await service.deliver(validCommand);

    expect(mockRepository.prepare).toHaveBeenCalledTimes(1);
    expect(mockRepository.loadReadyRecipient).toHaveBeenCalledTimes(1);
    expect(mockMailer.send).not.toHaveBeenCalled();
  });

  it('delivers email and marks published when ready and recipient is valid', async () => {
    mockRepository.prepare.mockResolvedValue({
      outcome: 'ready',
      recipient: validRecipient,
    });
    mockRepository.loadReadyRecipient.mockResolvedValue(validRecipient);

    await service.deliver(validCommand);

    expect(mockRepository.prepare).toHaveBeenCalledTimes(1);
    expect(mockMailer.send).toHaveBeenCalledWith(
      expect.objectContaining({
        deliveryId: validCommand.deliveryId,
        requestId: validCommand.requestId,
        toEmail: validRecipient.email,
        resetUrl: expect.stringContaining(
          'https://app.example.com/reset-password#token=',
        ),
        expiresAt: expect.any(Date),
      }),
    );
    expect(mockRepository.markPublished).toHaveBeenCalledWith(
      validCommand.target,
      validCommand.deliveryId,
      expect.any(Date),
    );
  });

  it('records failure and re-throws when mailer fails', async () => {
    mockRepository.prepare.mockResolvedValue({
      outcome: 'ready',
      recipient: validRecipient,
    });
    mockRepository.loadReadyRecipient.mockResolvedValue(validRecipient);

    const deliveryError = passwordResetDeliveryFailed(
      'SMTP connection refused',
      new Error('ECONNREFUSED'),
      true,
    );
    mockMailer.send.mockRejectedValue(deliveryError);

    await expect(service.deliver(validCommand)).rejects.toThrow(deliveryError);

    expect(mockRepository.recordFailure).toHaveBeenCalledWith(
      validCommand.target,
      validCommand.deliveryId,
      'AUTH.PASSWORD_RESET_DELIVERY_FAILED',
      false, // !retryable
      expect.any(Date),
    );
    expect(mockRepository.markPublished).not.toHaveBeenCalled();
  });
});
