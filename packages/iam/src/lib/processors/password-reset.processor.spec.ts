import 'reflect-metadata';
import { DelayedError, UnrecoverableError, type Job } from 'bullmq';

import { AuthClock } from '../adapters/auth-clock';
import { PasswordResetCrypto } from '../adapters/password-reset-crypto';
import {
  PASSWORD_RESET_DELIVERY_SUPPRESSED,
  passwordResetDeliveryFailed,
  passwordResetStateConflict,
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
  const mockToken = 'bullmq-job-token-123';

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
      moveToDelayed: jest.fn().mockResolvedValue(undefined),
    }) as unknown as Job<ResetCommand>;

  beforeEach(() => {
    clock = { now: () => new Date(now) } as unknown as AuthClock;
    mockDeliveryService = {
      deliver: jest.fn().mockResolvedValue({ outcome: 'sent' }),
    } as unknown as jest.Mocked<PasswordResetDeliveryService>;

    mockRepository = {
      findTarget: jest.fn(),
      prepare: jest
        .fn()
        .mockResolvedValue({ outcome: 'ready', expiresAt: new Date() }),
      loadReadyRecipient: jest.fn(),
      claim: jest
        .fn()
        .mockResolvedValue({ status: 'claimed', leaseId: 'mock-lease-123' }),
      markSent: jest.fn().mockResolvedValue(true),
      markSuppressed: jest.fn().mockResolvedValue(true),
      recordFailure: jest.fn().mockResolvedValue(true),
      getDeliveryState: jest.fn(),
    } as unknown as jest.Mocked<PasswordResetRepository>;

    mockCrypto = {
      issue: jest.fn().mockReturnValue('mock-token'),
      hash: jest.fn().mockReturnValue('mock-hash'),
      emailDigest: jest.fn().mockReturnValue('mock-digest'),
      buildLink: jest.fn().mockReturnValue('https://app.example.com/reset'),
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
      await expect(processor.process(job, mockToken)).rejects.toThrow(
        UnrecoverableError,
      );
    });

    it('throws UnrecoverableError when deliveryId is not a valid UUID', async () => {
      const job = createMockJob({ ...validCommand, deliveryId: 'not-uuid' });
      await expect(processor.process(job, mockToken)).rejects.toThrow(
        UnrecoverableError,
      );
    });

    it('throws UnrecoverableError when requestId contains CRLF', async () => {
      const job = createMockJob({
        ...validCommand,
        requestId: 'req\r\ninjected',
      });
      await expect(processor.process(job, mockToken)).rejects.toThrow(
        UnrecoverableError,
      );
    });

    it('throws UnrecoverableError when requestId is longer than 128 characters', async () => {
      const job = createMockJob({
        ...validCommand,
        requestId: 'a'.repeat(129),
      });
      await expect(processor.process(job, mockToken)).rejects.toThrow(
        UnrecoverableError,
      );
    });

    it('throws UnrecoverableError when requestedAt is in the future (> 60s)', async () => {
      const futureTime = new Date(now.getTime() + 65_000).toISOString();
      const job = createMockJob({ ...validCommand, requestedAt: futureTime });
      await expect(processor.process(job, mockToken)).rejects.toThrow(
        UnrecoverableError,
      );
    });

    it('throws UnrecoverableError when selectorDigest is not 64 hex characters', async () => {
      const job = createMockJob({
        ...validCommand,
        selectorDigest: 'not-hex',
      });
      await expect(processor.process(job, mockToken)).rejects.toThrow(
        UnrecoverableError,
      );
    });

    it('logs null for deliveryId and requestId on invalid payload without leaking raw inputs', async () => {
      const loggerSpy = jest.spyOn((processor as any).logger, 'error');
      const maliciousPayload = {
        deliveryId: 'sensitive-secret-key-12345',
        requestId: 'super-secret-token',
      };
      const job = createMockJob(maliciousPayload);

      await expect(processor.process(job, mockToken)).rejects.toThrow(
        UnrecoverableError,
      );

      expect(loggerSpy).toHaveBeenCalled();
      const logArg = JSON.parse(loggerSpy.mock.calls[0]?.[0] as string);
      expect(logArg.deliveryId).toBeNull();
      expect(logArg.requestId).toBeNull();
      expect(logArg.code).toBe('AUTH.PASSWORD_RESET_JOB_INVALID');
    });
  });

  describe('prepare outcome', () => {
    it('throws UnrecoverableError when prepared.outcome is failed', async () => {
      mockRepository.prepare.mockResolvedValueOnce({ outcome: 'failed' });
      const job = createMockJob(validCommand);

      await expect(processor.process(job, mockToken)).rejects.toThrow(
        new UnrecoverableError('AUTH.PASSWORD_RESET_DELIVERY_FAILED'),
      );
      expect(mockRepository.claim).not.toHaveBeenCalled();
      expect(mockDeliveryService.deliver).not.toHaveBeenCalled();
    });

    it('completes as no-op when prepared.outcome is sent or suppressed', async () => {
      mockRepository.prepare.mockResolvedValueOnce({ outcome: 'sent' });
      const job = createMockJob(validCommand);

      await processor.process(job, mockToken);
      expect(mockRepository.claim).not.toHaveBeenCalled();
      expect(mockDeliveryService.deliver).not.toHaveBeenCalled();
    });
  });

  describe('busy and DelayedError flow', () => {
    it('delays job and throws DelayedError when claim returns busy', async () => {
      mockRepository.claim.mockResolvedValue({
        status: 'busy',
        retryAfterMs: 45_000,
      });

      const job = createMockJob(validCommand);
      await expect(processor.process(job, mockToken)).rejects.toThrow(
        DelayedError,
      );

      expect(job.moveToDelayed).toHaveBeenCalledWith(
        expect.any(Number),
        mockToken,
      );
      expect(mockDeliveryService.deliver).not.toHaveBeenCalled();
      expect(mockRepository.recordFailure).not.toHaveBeenCalled();
    });

    it('delivers, delays job and throws DelayedError when deliver returns busy', async () => {
      mockDeliveryService.deliver.mockResolvedValue({
        outcome: 'busy',
        retryAfterMs: 15_000,
      });

      const job = createMockJob(validCommand);
      await expect(processor.process(job, mockToken)).rejects.toThrow(
        DelayedError,
      );

      expect(job.moveToDelayed).toHaveBeenCalledWith(
        expect.any(Number),
        mockToken,
      );
      expect(mockRepository.markSent).not.toHaveBeenCalled();
      expect(mockRepository.recordFailure).not.toHaveBeenCalled();
    });

    it('delays job even on last attempt when claim is busy', async () => {
      mockRepository.claim.mockResolvedValue({
        status: 'busy',
        retryAfterMs: 30_000,
      });

      const job = createMockJob(validCommand, 2, 3); // last attempt
      await expect(processor.process(job, mockToken)).rejects.toThrow(
        DelayedError,
      );

      expect(job.moveToDelayed).toHaveBeenCalledWith(
        expect.any(Number),
        mockToken,
      );
    });
  });

  describe('terminal states on claim', () => {
    it('completes as no-op when claim returns terminal SENT', async () => {
      mockRepository.claim.mockResolvedValue({
        status: 'terminal',
        deliveryStatus: 'SENT',
      });

      const job = createMockJob(validCommand);
      await processor.process(job, mockToken);

      expect(mockDeliveryService.deliver).not.toHaveBeenCalled();
      expect(mockRepository.markSent).not.toHaveBeenCalled();
    });

    it('completes as no-op when claim returns terminal SUPPRESSED', async () => {
      mockRepository.claim.mockResolvedValue({
        status: 'terminal',
        deliveryStatus: 'SUPPRESSED',
      });

      const job = createMockJob(validCommand);
      await processor.process(job, mockToken);

      expect(mockDeliveryService.deliver).not.toHaveBeenCalled();
      expect(mockRepository.markSuppressed).not.toHaveBeenCalled();
    });

    it('throws UnrecoverableError when claim returns terminal FAILED', async () => {
      mockRepository.claim.mockResolvedValue({
        status: 'terminal',
        deliveryStatus: 'FAILED',
      });

      const job = createMockJob(validCommand);
      await expect(processor.process(job, mockToken)).rejects.toThrow(
        UnrecoverableError,
      );
      expect(mockDeliveryService.deliver).not.toHaveBeenCalled();
    });
  });

  describe('execution and error handling', () => {
    it('skips no-op job when target is null', async () => {
      const job = createMockJob({ ...validCommand, target: null });
      await processor.process(job, mockToken);

      expect(mockRepository.prepare).not.toHaveBeenCalled();
      expect(mockRepository.claim).not.toHaveBeenCalled();
      expect(mockDeliveryService.deliver).not.toHaveBeenCalled();
    });

    it('successfully claims and marks sent on valid delivery', async () => {
      const job = createMockJob(validCommand);
      await processor.process(job, mockToken);

      expect(mockRepository.prepare).toHaveBeenCalled();
      expect(mockRepository.claim).toHaveBeenCalledWith(
        validCommand.target,
        validCommand.deliveryId,
        expect.any(String),
      );
      expect(mockDeliveryService.deliver).toHaveBeenCalled();
      expect(mockRepository.markSent).toHaveBeenCalledWith(
        validCommand.target,
        validCommand.deliveryId,
        expect.any(String),
      );
      expect(mockRepository.recordFailure).not.toHaveBeenCalled();
    });

    it('marks suppressed when delivery outcome is suppressed', async () => {
      mockDeliveryService.deliver.mockResolvedValueOnce({
        outcome: 'suppressed',
      });
      const job = createMockJob(validCommand);
      await processor.process(job, mockToken);

      expect(mockRepository.markSuppressed).toHaveBeenCalledWith(
        validCommand.target,
        validCommand.deliveryId,
        expect.any(String),
        PASSWORD_RESET_DELIVERY_SUPPRESSED,
      );
      expect(mockRepository.markSent).not.toHaveBeenCalled();
    });

    it('handles markSent=false with readback SENT as idempotent success', async () => {
      mockRepository.markSent.mockResolvedValue(false);
      mockRepository.getDeliveryState.mockResolvedValue({
        status: 'SENT',
        leaseId: null,
      });

      const job = createMockJob(validCommand);
      await processor.process(job, mockToken);

      expect(mockRepository.markSent).toHaveBeenCalled();
      expect(mockRepository.getDeliveryState).toHaveBeenCalled();
      expect(mockRepository.recordFailure).not.toHaveBeenCalled();
    });

    it('throws UnrecoverableError and does not call recordFailure when markSent fails with state conflict', async () => {
      mockRepository.markSent.mockResolvedValue(false);
      mockRepository.getDeliveryState.mockResolvedValue({
        status: 'PENDING',
        leaseId: null,
      });

      const job = createMockJob(validCommand);
      await expect(processor.process(job, mockToken)).rejects.toThrow(
        UnrecoverableError,
      );

      expect(mockRepository.recordFailure).not.toHaveBeenCalled();
    });

    it('does NOT call recordFailure when pre-send throws state conflict', async () => {
      mockDeliveryService.deliver.mockRejectedValue(
        passwordResetStateConflict(
          'Delivery lease expired before SMTP dispatch.',
        ),
      );

      const job = createMockJob(validCommand, 0, 3);

      await expect(processor.process(job, mockToken)).rejects.toThrow(
        UnrecoverableError,
      );

      expect(mockRepository.recordFailure).not.toHaveBeenCalled();
    });

    it('re-throws standard error for retryable failures before max attempts and records failure', async () => {
      const err = passwordResetDeliveryFailed(
        'Temporary SMTP glitch',
        undefined,
        true,
      );
      Object.defineProperty(err, '__phase', { value: 'smtp' });
      mockDeliveryService.deliver.mockRejectedValue(err);

      const job = createMockJob(validCommand, 0, 3); // attempt 1 of 3

      await expect(processor.process(job, mockToken)).rejects.toThrow(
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
      const err = passwordResetDeliveryFailed(
        'Temporary SMTP glitch',
        undefined,
        true,
      );
      Object.defineProperty(err, '__phase', { value: 'smtp' });
      mockDeliveryService.deliver.mockRejectedValue(err);

      const job = createMockJob(validCommand, 2, 3); // attempt 3 of 3 (last attempt)

      await expect(processor.process(job, mockToken)).rejects.toThrow(
        UnrecoverableError,
      );

      expect(mockRepository.recordFailure).toHaveBeenCalledWith(
        validCommand.target,
        validCommand.deliveryId,
        expect.any(String),
        'AUTH.PASSWORD_RESET_DELIVERY_FAILED',
        true, // isFinal
      );
    });

    it('records final failure and throws UnrecoverableError on non-retryable error', async () => {
      const err = passwordResetDeliveryFailed(
        'Permanent 550 reject',
        undefined,
        false,
      );
      Object.defineProperty(err, '__phase', { value: 'smtp' });
      mockDeliveryService.deliver.mockRejectedValue(err);

      const job = createMockJob(validCommand, 0, 3); // first attempt, but permanent failure

      await expect(processor.process(job, mockToken)).rejects.toThrow(
        UnrecoverableError,
      );

      expect(mockRepository.recordFailure).toHaveBeenCalledWith(
        validCommand.target,
        validCommand.deliveryId,
        expect.any(String),
        'AUTH.PASSWORD_RESET_DELIVERY_FAILED',
        true, // isFinal
      );
    });

    it('outer catch maps raw database or unknown error to safe UnrecoverableError INTERNAL.UNEXPECTED_ERROR', async () => {
      mockRepository.claim.mockRejectedValue(
        new Error(
          'FATAL: connection to server at 127.0.0.1 failed: raw SQL driver error',
        ),
      );

      const job = createMockJob(validCommand);
      await expect(processor.process(job, mockToken)).rejects.toThrow(
        new UnrecoverableError('INTERNAL.UNEXPECTED_ERROR'),
      );
    });
  });
});
