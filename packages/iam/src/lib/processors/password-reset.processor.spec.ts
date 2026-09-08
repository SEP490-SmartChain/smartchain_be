import 'reflect-metadata';
import { UnrecoverableError, type Job } from 'bullmq';

import { AuthClock } from '../adapters/auth-clock';
import { PasswordResetCrypto } from '../adapters/password-reset-crypto';
import {
  PASSWORD_RESET_DELIVERY_SUPPRESSED,
  passwordResetDeliveryFailed,
} from '../domain/password-reset.errors';
import type { ResetCommand } from '../domain/password-reset.types';
import type { PasswordResetRepository } from '../repositories/password-reset.repository';
import type { PasswordResetDeliveryService } from '../services/password-reset-delivery.service';
import { PasswordResetProcessor } from './password-reset.processor';

describe('PasswordResetProcessor', () => {
  let processor: PasswordResetProcessor;
  let mockDeliveryService: jest.Mocked<PasswordResetDeliveryService>;
  let mockRepository: jest.Mocked<PasswordResetRepository>;
  let mockCrypto: jest.Mocked<PasswordResetCrypto>;
  let clock: AuthClock;

  const now = new Date('2026-09-08T12:00:00.000Z');

  const validCommand: ResetCommand = {
    version: 1,
    deliveryId: '550e8400-e29b-41d4-a716-446655440000',
    requestId: 'req-valid-123',
    requestedAt: '2026-09-08T11:55:00.000Z',
    selectorDigest: 'a'.repeat(64),
    target: {
      userId: '550e8400-e29b-41d4-a716-446655440001',
      tenantId: '550e8400-e29b-41d4-a716-446655440002',
    },
  };

  const createMockJob = (
    command: unknown,
    attemptsMade = 0,
    maxAttempts = 3,
  ): Job<ResetCommand> =>
    ({
      id: 'job-1',
      name: 'send-password-reset-link',
      data: command,
      attemptsMade,
      opts: { attempts: maxAttempts },
    }) as unknown as Job<ResetCommand>;

  beforeEach(() => {
    clock = { now: () => new Date(now) } as unknown as AuthClock;
    mockDeliveryService = {
      deliver: jest.fn().mockResolvedValue('sent'),
    } as unknown as jest.Mocked<PasswordResetDeliveryService>;

    mockRepository = {
      findTarget: jest.fn(),
      prepare: jest.fn().mockResolvedValue({ outcome: 'ready' }),
      loadReadyRecipient: jest.fn(),
      claim: jest.fn().mockResolvedValue(true),
      markSent: jest.fn().mockResolvedValue(true),
      markSuppressed: jest.fn().mockResolvedValue(true),
      recordFailure: jest.fn().mockResolvedValue(true),
    } as unknown as jest.Mocked<PasswordResetRepository>;

    mockCrypto = {
      issue: jest.fn().mockReturnValue('mock-token'),
      hash: jest.fn().mockReturnValue('mock-hash'),
      emailDigest: jest.fn().mockReturnValue('mock-digest'),
    } as unknown as jest.Mocked<PasswordResetCrypto>;

    processor = new PasswordResetProcessor(
      mockDeliveryService,
      mockRepository,
      mockCrypto,
      clock,
    );
  });

  describe('command validation', () => {
    it('throws UnrecoverableError when version is not 1', async () => {
      const job = createMockJob({ ...validCommand, version: 2 });
      await expect(processor.process(job)).rejects.toThrow(UnrecoverableError);
    });

    it('throws UnrecoverableError when deliveryId is not a valid UUID', async () => {
      const job = createMockJob({ ...validCommand, deliveryId: 'not-uuid' });
      await expect(processor.process(job)).rejects.toThrow(UnrecoverableError);
    });

    it('throws UnrecoverableError when requestId contains CRLF', async () => {
      const job = createMockJob({
        ...validCommand,
        requestId: 'req\r\ninjected',
      });
      await expect(processor.process(job)).rejects.toThrow(UnrecoverableError);
    });

    it('throws UnrecoverableError when requestId is longer than 128 characters', async () => {
      const job = createMockJob({
        ...validCommand,
        requestId: 'a'.repeat(129),
      });
      await expect(processor.process(job)).rejects.toThrow(UnrecoverableError);
    });

    it('throws UnrecoverableError when requestedAt is in the future (> 60s)', async () => {
      const futureTime = new Date(now.getTime() + 65_000).toISOString();
      const job = createMockJob({ ...validCommand, requestedAt: futureTime });
      await expect(processor.process(job)).rejects.toThrow(UnrecoverableError);
    });

    it('throws UnrecoverableError when selectorDigest is not 64 hex characters', async () => {
      const job = createMockJob({
        ...validCommand,
        selectorDigest: 'not-hex',
      });
      await expect(processor.process(job)).rejects.toThrow(UnrecoverableError);
    });
  });

  describe('execution and error handling', () => {
    it('skips no-op job when target is null', async () => {
      const job = createMockJob({ ...validCommand, target: null });
      await processor.process(job);

      expect(mockRepository.prepare).not.toHaveBeenCalled();
      expect(mockRepository.claim).not.toHaveBeenCalled();
      expect(mockDeliveryService.deliver).not.toHaveBeenCalled();
    });

    it('successfully claims and marks sent on valid delivery', async () => {
      const job = createMockJob(validCommand);
      await processor.process(job);

      expect(mockRepository.prepare).toHaveBeenCalled();
      expect(mockRepository.claim).toHaveBeenCalledWith(
        validCommand.target,
        validCommand.deliveryId,
        expect.any(String),
        expect.any(Date),
      );
      expect(mockDeliveryService.deliver).toHaveBeenCalled();
      expect(mockRepository.markSent).toHaveBeenCalledWith(
        validCommand.target,
        validCommand.deliveryId,
        expect.any(String),
        expect.any(Date),
      );
      expect(mockRepository.recordFailure).not.toHaveBeenCalled();
    });

    it('marks suppressed when delivery outcome is suppressed', async () => {
      mockDeliveryService.deliver.mockResolvedValueOnce('suppressed');
      const job = createMockJob(validCommand);
      await processor.process(job);

      expect(mockRepository.markSuppressed).toHaveBeenCalledWith(
        validCommand.target,
        validCommand.deliveryId,
        expect.any(String),
        PASSWORD_RESET_DELIVERY_SUPPRESSED,
      );
      expect(mockRepository.markSent).not.toHaveBeenCalled();
    });

    it('re-throws standard error for retryable failures before max attempts and records failure', async () => {
      mockDeliveryService.deliver.mockRejectedValue(
        passwordResetDeliveryFailed('Temporary SMTP glitch', undefined, true),
      );

      const job = createMockJob(validCommand, 0, 3); // attempt 1 of 3

      await expect(processor.process(job)).rejects.toThrow(
        'AUTH.PASSWORD_RESET_DELIVERY_FAILED',
      );

      expect(mockRepository.recordFailure).toHaveBeenCalledWith(
        validCommand.target,
        validCommand.deliveryId,
        expect.any(String),
        'AUTH.PASSWORD_RESET_DELIVERY_FAILED',
        false, // isFinal
      );
    });

    it('records final failure and throws UnrecoverableError when retryable error hits max attempts', async () => {
      mockDeliveryService.deliver.mockRejectedValue(
        passwordResetDeliveryFailed('Temporary SMTP glitch', undefined, true),
      );

      const job = createMockJob(validCommand, 2, 3); // attempt 3 of 3 (last attempt)

      await expect(processor.process(job)).rejects.toThrow(UnrecoverableError);

      expect(mockRepository.recordFailure).toHaveBeenCalledWith(
        validCommand.target,
        validCommand.deliveryId,
        expect.any(String),
        'AUTH.PASSWORD_RESET_DELIVERY_FAILED',
        true, // isFinal
      );
    });

    it('records final failure and throws UnrecoverableError on non-retryable error', async () => {
      mockDeliveryService.deliver.mockRejectedValue(
        passwordResetDeliveryFailed('Permanent 550 reject', undefined, false),
      );

      const job = createMockJob(validCommand, 0, 3); // first attempt, but permanent failure

      await expect(processor.process(job)).rejects.toThrow(UnrecoverableError);

      expect(mockRepository.recordFailure).toHaveBeenCalledWith(
        validCommand.target,
        validCommand.deliveryId,
        expect.any(String),
        'AUTH.PASSWORD_RESET_DELIVERY_FAILED',
        true, // isFinal
      );
    });
  });
});
