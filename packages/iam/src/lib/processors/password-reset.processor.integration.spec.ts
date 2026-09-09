import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Queue, QueueEvents, Worker } from 'bullmq';
import { Redis } from 'ioredis';

import { AuthClock } from '../adapters/auth-clock';
import { PasswordResetCrypto } from '../adapters/password-reset-crypto';
import { passwordResetDeliveryFailed } from '../domain/password-reset.errors';
import {
  PASSWORD_RESET_JOB,
  type ResetCommand,
} from '../domain/password-reset.types';
import { PasswordResetRepository } from '../repositories/password-reset.repository';
import { PasswordResetDeliveryService } from '../services/password-reset-delivery.service';
import { PasswordResetProcessor } from './password-reset.processor';

describe('PasswordResetProcessor (Integration with real Redis)', () => {
  const redisUrl = process.env['REDIS_TEST_URL'];
  const isEnabled = Boolean(redisUrl);

  const conditionalDescribe = isEnabled ? describe : describe.skip;

  conditionalDescribe('when REDIS_TEST_URL is configured', () => {
    let connection: Redis;
    let queue: Queue;
    let queueEvents: QueueEvents;
    let worker: Worker;
    let queueName: string;
    let prefix: string;

    let mockDeliveryService: jest.Mocked<PasswordResetDeliveryService>;
    let mockRepository: jest.Mocked<PasswordResetRepository>;
    let crypto: PasswordResetCrypto;
    let clock: AuthClock;
    let processor: PasswordResetProcessor;

    beforeAll(async () => {
      connection = new Redis(redisUrl as string, {
        maxRetriesPerRequest: null,
      });

      crypto = new PasswordResetCrypto({
        secret: 'e'.repeat(64),
        webOrigin: 'https://portal.smartchain.vn',
      });

      clock = {
        now: () => new Date(),
      } as AuthClock;
    });

    beforeEach(async () => {
      queueName = `pwd-reset-test-${randomUUID()}`;
      prefix = `bull-test-${randomUUID()}`;

      mockDeliveryService = {
        deliver: jest.fn(),
      } as unknown as jest.Mocked<PasswordResetDeliveryService>;

      mockRepository = {
        findTarget: jest.fn(),
        prepare: jest.fn().mockResolvedValue({
          outcome: 'ready',
          expiresAt: new Date(Date.now() + 900_000),
        }),
        loadReadyRecipient: jest.fn(),
        claim: jest.fn(),
        markSent: jest.fn().mockResolvedValue(true),
        markSuppressed: jest.fn().mockResolvedValue(true),
        recordFailure: jest.fn().mockResolvedValue(true),
        getDeliveryState: jest.fn(),
      } as unknown as jest.Mocked<PasswordResetRepository>;

      processor = new PasswordResetProcessor(
        mockDeliveryService,
        mockRepository,
        crypto,
        clock,
      );

      queue = new Queue(queueName, {
        connection: connection.duplicate(),
        prefix,
      });

      queueEvents = new QueueEvents(queueName, {
        connection: connection.duplicate(),
        prefix,
      });
      await queueEvents.waitUntilReady();
    });

    afterEach(async () => {
      if (worker) {
        await worker.close(true);
      }
      if (queueEvents) {
        await queueEvents.close();
      }
      if (queue) {
        try {
          await queue.obliterate({ force: true });
        } catch {
          // ignore obliterate failures during cleanup
        }
        await queue.close();
      }
    });

    afterAll(async () => {
      if (connection) {
        await connection.quit();
      }
    });

    function buildValidCommand(deliveryId = randomUUID()): ResetCommand {
      const email = `recipient-${deliveryId.slice(0, 8)}@example.test`;
      return {
        version: 1,
        deliveryId,
        requestId: `req-${deliveryId.slice(0, 8)}`,
        requestedAt: new Date().toISOString(),
        selectorDigest: crypto.emailDigest(email),
        target: {
          userId: randomUUID(),
          tenantId: randomUUID(),
        },
      };
    }

    async function waitForJobState(
      jobId: string,
      targetState: 'completed' | 'delayed' | 'failed',
      timeoutMs = 6000,
    ): Promise<string> {
      const start = Date.now();
      while (Date.now() - start < timeoutMs) {
        const j = await queue.getJob(jobId);
        if (j) {
          const state = await j.getState();
          if (state === targetState) {
            return state;
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      const finalJob = await queue.getJob(jobId);
      return (await finalJob?.getState()) ?? 'unknown';
    }

    it('Scenario 1: Claim busy at attempt 0 delays job without incrementing attemptsMade', async () => {
      const command = buildValidCommand();
      mockRepository.claim.mockResolvedValue({
        status: 'busy',
        retryAfterMs: 4000,
      });

      worker = new Worker<ResetCommand>(
        queueName,
        async (job, token) => {
          await processor.process(job, token);
        },
        { connection: connection.duplicate(), prefix },
      );

      const job = await queue.add(PASSWORD_RESET_JOB, command, {
        attempts: 3,
        backoff: { type: 'fixed', delay: 1000 },
      });

      const state = await waitForJobState(job.id as string, 'delayed');
      expect(state).toBe('delayed');

      const reloaded = await queue.getJob(job.id as string);
      expect(reloaded?.attemptsMade).toBe(0);
      expect(mockDeliveryService.deliver).not.toHaveBeenCalled();
      expect(mockRepository.markSent).not.toHaveBeenCalled();
    });

    it('Scenario 2: Claim busy at last attempt delays job and preserves attemptsMade without failing', async () => {
      const command = buildValidCommand();
      const leaseId = randomUUID();

      // First 2 attempts: deliver fails with retryable SMTP error
      const smtpErr = passwordResetDeliveryFailed(
        'Temporary connection timeout',
        undefined,
        true,
      );
      Object.defineProperty(smtpErr, '__phase', { value: 'smtp' });

      mockDeliveryService.deliver
        .mockRejectedValueOnce(smtpErr)
        .mockRejectedValueOnce(smtpErr);

      mockRepository.claim
        .mockResolvedValueOnce({ status: 'claimed', leaseId })
        .mockResolvedValueOnce({ status: 'claimed', leaseId })
        // On 3rd attempt (attempt 3 of 3, last attempt): claim returns busy
        .mockResolvedValueOnce({ status: 'busy', retryAfterMs: 5000 });

      worker = new Worker<ResetCommand>(
        queueName,
        async (job, token) => {
          await processor.process(job, token);
        },
        { connection: connection.duplicate(), prefix },
      );

      const job = await queue.add(PASSWORD_RESET_JOB, command, {
        attempts: 3,
        backoff: { type: 'fixed', delay: 200 },
      });

      // Wait for the job to undergo 2 failed attempts and reach the 3rd attempt (claim busy)
      const waitStart = Date.now();
      while (
        mockRepository.claim.mock.calls.length < 3 &&
        Date.now() - waitStart < 10_000
      ) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(mockRepository.claim).toHaveBeenCalledTimes(3);

      // Verify the job entered delayed state on the 3rd attempt with attemptsMade = 2 preserved
      let finalState = '';
      let reloadedJob = await queue.getJob(job.id as string);
      const pollStart = Date.now();
      while (Date.now() - pollStart < 5000) {
        reloadedJob = await queue.getJob(job.id as string);
        if (reloadedJob) {
          finalState = await reloadedJob.getState();
          if (finalState === 'delayed' && reloadedJob.attemptsMade === 2) {
            break;
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }

      expect(finalState).toBe('delayed');
      expect(reloadedJob?.attemptsMade).toBe(2); // Last attempt preserved without incrementing or failing
      expect(await reloadedJob?.isFailed()).toBe(false);
    });

    it('Scenario 3: Resumes after delay, claims lease and completes delivery exactly once', async () => {
      const command = buildValidCommand();
      const leaseId = randomUUID();

      // First call busy with 500ms delay, second call claimed
      mockRepository.claim
        .mockResolvedValueOnce({ status: 'busy', retryAfterMs: 500 })
        .mockResolvedValueOnce({ status: 'claimed', leaseId });

      mockDeliveryService.deliver.mockResolvedValueOnce({ outcome: 'sent' });
      mockRepository.markSent.mockResolvedValueOnce(true);

      worker = new Worker<ResetCommand>(
        queueName,
        async (job, token) => {
          await processor.process(job, token);
        },
        { connection: connection.duplicate(), prefix },
      );

      const job = await queue.add(PASSWORD_RESET_JOB, command, {
        attempts: 3,
      });

      const state = await waitForJobState(job.id as string, 'completed', 8000);
      expect(state).toBe('completed');

      expect(mockDeliveryService.deliver).toHaveBeenCalledTimes(1);
      expect(mockRepository.markSent).toHaveBeenCalledTimes(1);
    });

    it('Scenario 4: Terminal SENT on redelivery completes as no-op without dispatching SMTP', async () => {
      const command = buildValidCommand();
      mockRepository.claim.mockResolvedValue({
        status: 'terminal',
        deliveryStatus: 'SENT',
      });

      worker = new Worker<ResetCommand>(
        queueName,
        async (job, token) => {
          await processor.process(job, token);
        },
        { connection: connection.duplicate(), prefix },
      );

      const job = await queue.add(PASSWORD_RESET_JOB, command, {
        attempts: 3,
      });

      const state = await waitForJobState(job.id as string, 'completed', 5000);
      expect(state).toBe('completed');

      expect(mockDeliveryService.deliver).not.toHaveBeenCalled();
      expect(mockRepository.markSent).not.toHaveBeenCalled();
    });
  });
});
