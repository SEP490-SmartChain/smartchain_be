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

  const testConfig: PasswordResetConfig = {
    secret: 'b'.repeat(64),
    webOrigin: 'https://app.example.com',
  };

  const leaseId = '660e8400-e29b-41d4-a716-446655440001';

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
    crypto = new PasswordResetCrypto(testConfig);

    mockRepository = {
      findTarget: jest.fn(),
      prepare: jest.fn(),
      loadReadyRecipient: jest.fn(),
      claim: jest.fn(),
      markSent: jest.fn(),
      markSuppressed: jest.fn(),
      recordFailure: jest.fn(),
      getDeliveryState: jest.fn(),
    } as unknown as jest.Mocked<PasswordResetRepository>;

    mockMailer = {
      send: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<PasswordResetMailer>;

    service = new PasswordResetDeliveryService(
      mockRepository,
      crypto,
      mockMailer,
    );
  });

  it('returns suppressed when recipient check returns suppressed', async () => {
    mockRepository.loadReadyRecipient.mockResolvedValue({
      status: 'suppressed',
    });

    const result = await service.deliver(
      commandWithTarget,
      sampleToken,
      expiresAt,
      leaseId,
    );

    expect(result).toEqual({ outcome: 'suppressed' });
    expect(mockMailer.send).not.toHaveBeenCalled();
  });

  it('returns busy when recipient check reports remaining lease insufficient', async () => {
    mockRepository.loadReadyRecipient.mockResolvedValue({
      status: 'busy',
      retryAfterMs: 15_000,
    });

    const result = await service.deliver(
      commandWithTarget,
      sampleToken,
      expiresAt,
      leaseId,
    );

    expect(result).toEqual({ outcome: 'busy', retryAfterMs: 15_000 });
    expect(mockMailer.send).not.toHaveBeenCalled();
  });

  it('delivers email and returns sent when recipient is valid and budget sufficient', async () => {
    mockRepository.loadReadyRecipient.mockResolvedValue({
      status: 'ready',
      recipient: validRecipient,
      leaseRemainingMs: 120_000,
      tokenRemainingMs: 900_000,
    });

    const result = await service.deliver(
      commandWithTarget,
      sampleToken,
      expiresAt,
      leaseId,
    );

    expect(result).toEqual({ outcome: 'sent' });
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

  it('returns suppressed when token remaining budget is exhausted (<= 0)', async () => {
    mockRepository.loadReadyRecipient.mockResolvedValue({
      status: 'ready',
      recipient: validRecipient,
      leaseRemainingMs: 120_000,
      tokenRemainingMs: 0,
    });

    const result = await service.deliver(
      commandWithTarget,
      sampleToken,
      expiresAt,
      leaseId,
    );

    expect(result).toEqual({ outcome: 'suppressed' });
    expect(mockMailer.send).not.toHaveBeenCalled();
  });

  it('throws state conflict when lease budget is exhausted (<= 0)', async () => {
    mockRepository.loadReadyRecipient.mockResolvedValue({
      status: 'ready',
      recipient: validRecipient,
      leaseRemainingMs: 0,
      tokenRemainingMs: 900_000,
    });

    await expect(
      service.deliver(commandWithTarget, sampleToken, expiresAt, leaseId),
    ).rejects.toMatchObject({
      code: 'AUTH.PASSWORD_RESET_STATE_CONFLICT',
    });
    expect(mockMailer.send).not.toHaveBeenCalled();
  });

  it('returns busy when remaining lease budget is less than 30s deadline', async () => {
    mockRepository.loadReadyRecipient.mockResolvedValue({
      status: 'ready',
      recipient: validRecipient,
      leaseRemainingMs: 25_000,
      tokenRemainingMs: 900_000,
    });

    const result = await service.deliver(
      commandWithTarget,
      sampleToken,
      expiresAt,
      leaseId,
    );

    expect(result).toEqual({
      outcome: 'busy',
      retryAfterMs: expect.any(Number),
    });
    expect(mockMailer.send).not.toHaveBeenCalled();
  });

  it('re-throws when mailer fails and attaches __phase smtp', async () => {
    mockRepository.loadReadyRecipient.mockResolvedValue({
      status: 'ready',
      recipient: validRecipient,
      leaseRemainingMs: 120_000,
      tokenRemainingMs: 900_000,
    });

    const deliveryError = passwordResetDeliveryFailed(
      'SMTP connection refused',
      new Error('ECONNREFUSED'),
      true,
    );
    mockMailer.send.mockRejectedValue(deliveryError);

    let thrown: any;
    try {
      await service.deliver(commandWithTarget, sampleToken, expiresAt, leaseId);
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBe(deliveryError);
    expect(thrown.__phase).toBe('smtp');
    expect(mockRepository.recordFailure).not.toHaveBeenCalled();
    expect(mockRepository.markSent).not.toHaveBeenCalled();
  });
});
