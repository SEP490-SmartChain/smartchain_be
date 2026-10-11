import { InjectQueue } from '@nestjs/bullmq';
import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { Queue } from 'bullmq';
import { ApplicationError } from '@smartchain/shared';

import {
  WEBHOOK_DELIVERY_QUEUE,
  WebhookDeliveryConfig,
} from '../config/webhook-delivery.config';
import {
  WebhookDeliveryRepository,
  type WebhookDeliveryJob,
} from '../repositories/webhook-delivery.repository';

@Injectable()
export class FanoutService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(FanoutService.name);
  private timer: NodeJS.Timeout | null = null;
  private isProcessing = false;

  constructor(
    private readonly repository: WebhookDeliveryRepository,
    @InjectQueue(WEBHOOK_DELIVERY_QUEUE)
    private readonly queue: Queue<WebhookDeliveryJob>,
    private readonly config: WebhookDeliveryConfig,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.pollerEnabled) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, this.config.pollIntervalMs);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private async tick(): Promise<void> {
    if (this.isProcessing) return;
    this.isProcessing = true;
    try {
      await this.processPendingEvents();
    } catch (error: unknown) {
      this.logger.error({
        code: 'FANOUT.POLL_FAILED',
        systemJob: 'fanout_webhook',
        errorCode:
          error instanceof ApplicationError
            ? error.code
            : 'INTERNAL.UNEXPECTED_ERROR',
        errorType: error instanceof Error ? error.name : 'UnknownError',
      });
    } finally {
      this.isProcessing = false;
    }
  }

  async processPendingEvents(): Promise<{ scheduled: number; failed: number }> {
    const events = await this.repository.claim(this.config.batchSize);
    let scheduled = 0;
    let failed = 0;
    for (const event of events) {
      try {
        const jobs = await this.repository.materialize(event);
        for (const job of jobs) await this.enqueue(job);
        await this.repository.markPublished(event);
        scheduled++;
      } catch (error: unknown) {
        failed++;
        this.logger.warn({
          code: 'FANOUT.SCHEDULING_FAILED',
          eventId: event.id,
          tenantId: event.tenantId,
          errorCode:
            error instanceof ApplicationError
              ? error.code
              : 'INTERNAL.UNEXPECTED_ERROR',
          errorType: error instanceof Error ? error.name : 'UnknownError',
        });
        await this.repository.release(
          event,
          error instanceof ApplicationError && error.category === 'VALIDATION',
        );
      }
    }
    return { scheduled, failed };
  }

  private async enqueue(job: WebhookDeliveryJob): Promise<void> {
    await this.queue.add(
      'deliver',
      job,
      this.config.jobOptions(job.deliveryId),
    );
  }

  async replayPending(tenantId: string, olderThan: Date): Promise<number> {
    const jobs = await this.repository.pending(
      tenantId,
      olderThan,
      this.config.batchSize,
    );
    for (const job of jobs) {
      const existing = await this.queue.getJob(job.deliveryId);
      if (existing) {
        const state = await existing.getState();
        if (state === 'failed')
          await existing.retry('failed', {
            resetAttemptsMade: true,
            resetAttemptsStarted: true,
          });
        else if (state === 'completed') {
          await existing.remove();
          await this.enqueue(job);
        }
      } else await this.enqueue(job);
    }
    return jobs.length;
  }
}
