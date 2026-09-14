import type { Queue } from 'bullmq';

import {
  PASSWORD_RESET_JOB,
  ResetCommand,
} from '../domain/password-reset.types';
import { BullPasswordResetQueue } from './bull-password-reset-queue';

describe('BullPasswordResetQueue', () => {
  let mockQueue: Partial<Queue>;
  let queueAdapter: BullPasswordResetQueue;

  beforeEach(() => {
    mockQueue = {
      add: jest
        .fn()
        .mockResolvedValue({ id: '54b1f6d3-9bc0-4e3e-862d-9860b73ca593' }),
    };
    queueAdapter = new BullPasswordResetQueue(mockQueue as Queue);
  });

  it('should enqueue command with deliveryId as jobId and retry options', async () => {
    const command: ResetCommand = {
      version: 1,
      deliveryId: '54b1f6d3-9bc0-4e3e-862d-9860b73ca593',
      requestId: 'req-1234',
      requestedAt: '2026-09-08T10:00:00.000Z',
      selectorDigest: 'abc-digest',
      target: {
        userId: 'user-1',
        tenantId: 'tenant-1',
      },
    };

    await queueAdapter.enqueue(command);

    expect(mockQueue.add).toHaveBeenCalledWith(
      PASSWORD_RESET_JOB,
      command,
      expect.objectContaining({
        jobId: command.deliveryId,
        attempts: 3,
        backoff: { type: 'exponential', delay: 2000 },
        removeOnFail: false,
      }),
    );
  });

  it('should throw passwordResetUnavailable when queue.add fails', async () => {
    (mockQueue.add as jest.Mock).mockRejectedValue(
      new Error('Redis connection down'),
    );

    const command: ResetCommand = {
      version: 1,
      deliveryId: '54b1f6d3-9bc0-4e3e-862d-9860b73ca593',
      requestId: 'req-1234',
      requestedAt: '2026-09-08T10:00:00.000Z',
      selectorDigest: 'abc-digest',
      target: null,
    };

    await expect(queueAdapter.enqueue(command)).rejects.toThrow(
      expect.objectContaining({
        code: 'AUTH.PASSWORD_RESET_UNAVAILABLE',
        retryable: true,
      }),
    );
  });
});
