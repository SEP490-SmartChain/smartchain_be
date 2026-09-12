import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import type { Queue } from 'bullmq';

import { passwordResetUnavailable } from '../domain/password-reset.errors';
import {
  PASSWORD_RESET_JOB,
  PASSWORD_RESET_QUEUE,
  type ResetCommand,
} from '../domain/password-reset.types';
import { PasswordResetQueue } from '../ports/password-reset-queue.port';

@Injectable()
export class BullPasswordResetQueue extends PasswordResetQueue {
  private readonly logger = new Logger(BullPasswordResetQueue.name);

  constructor(
    @InjectQueue(PASSWORD_RESET_QUEUE)
    private readonly queue: Queue,
  ) {
    super();
  }

  override async enqueue(command: ResetCommand): Promise<void> {
    try {
      await this.queue.add(PASSWORD_RESET_JOB, command, {
        jobId: command.deliveryId,
        attempts: 3,
        backoff: { type: 'exponential', delay: 2000 },
        removeOnComplete: { age: 86400, count: 10000 },
        removeOnFail: false,
      });
    } catch (error) {
      this.logger.error(
        `Failed to enqueue password reset job for deliveryId: ${command.deliveryId}`,
        error,
      );
      throw passwordResetUnavailable(error);
    }
  }
}
