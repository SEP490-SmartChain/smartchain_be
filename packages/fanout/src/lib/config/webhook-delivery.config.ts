import { Injectable } from '@nestjs/common';
import type { JobsOptions } from 'bullmq';

export const WEBHOOK_DELIVERY_QUEUE = 'q.webhook.delivery';
export const FANOUT_SYSTEM_JOB = 'fanout_webhook';

function integerSetting(name: string, fallback: number, max: number): number {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isSafeInteger(value) || value < 1 || value > max) {
    throw new Error(`${name} must be an integer between 1 and ${max}.`);
  }
  return value;
}

@Injectable()
export class WebhookDeliveryConfig {
  readonly pollerEnabled = (() => {
    const value = process.env['FANOUT_POLLER_ENABLED'] ?? 'true';
    if (!['true', 'false'].includes(value))
      throw new Error('FANOUT_POLLER_ENABLED must be true or false.');
    return value === 'true';
  })();
  readonly outboxMaxAttempts = integerSetting(
    'FANOUT_OUTBOX_MAX_ATTEMPTS',
    6,
    100,
  );
  readonly attempts = integerSetting('WEBHOOK_DELIVERY_ATTEMPTS', 6, 20);
  readonly backoffMs = integerSetting(
    'WEBHOOK_DELIVERY_BACKOFF_MS',
    5000,
    600000,
  );
  readonly timeoutMs = integerSetting(
    'WEBHOOK_DELIVERY_TIMEOUT_MS',
    10000,
    60000,
  );
  readonly pollIntervalMs = integerSetting(
    'FANOUT_POLL_INTERVAL_MS',
    5000,
    60000,
  );
  readonly leaseMs = 120000;
  readonly batchSize = 50;
  readonly healthFailureThreshold = integerSetting(
    'WEBHOOK_HEALTH_FAILURE_THRESHOLD',
    5,
    100,
  );

  jobOptions(deliveryId: string): JobsOptions {
    return {
      jobId: deliveryId,
      attempts: this.attempts,
      backoff: { type: 'exponential', delay: this.backoffMs, jitter: 0.5 },
      removeOnComplete: { age: 86400, count: 10000 },
      removeOnFail: { age: 604800, count: 10000 },
    };
  }
}
