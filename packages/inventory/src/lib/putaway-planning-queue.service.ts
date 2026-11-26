import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { Queue } from 'bullmq';

import {
  PUTAWAY_QUEUE,
  type PutawayPlanningResult,
} from './services/putaway-planning.service';

export const PLAN_PUTAWAY_RECORD = 'plan-receipt-record';

export interface PutawayRecordJob {
  readonly receivingRecordId: string;
  readonly tenantId: string;
}

@Injectable()
export class PutawayPlanningQueue {
  constructor(@InjectQueue(PUTAWAY_QUEUE) private readonly queue: Queue) {}

  async request(
    data: PutawayRecordJob,
    retryFailed: boolean,
  ): Promise<'PLANNING' | 'PLANNING_FAILED'> {
    const jobId = `putaway-record-${data.receivingRecordId}`;
    const job = await this.queue.getJob(jobId);
    if (!job) {
      await this.queue.add(PLAN_PUTAWAY_RECORD, data, {
        jobId,
        attempts: 3,
        backoff: { type: 'exponential', delay: 1000 },
        removeOnComplete: { age: 3600, count: 1000 },
        removeOnFail: { age: 86400, count: 1000 },
      });
      return 'PLANNING';
    }
    const state = await job.getState();
    if (state !== 'failed' && state !== 'completed') return 'PLANNING';

    const result: unknown = job.returnvalue;
    const planned = state === 'completed' && isPlanned(result);
    if (!retryFailed && !planned) return 'PLANNING_FAILED';
    try {
      await job.retry(state, {
        resetAttemptsMade: true,
        resetAttemptsStarted: true,
      });
    } catch (error) {
      // Another request may have already requeued the terminal job.
      const latestState = await job.getState();
      if (!['waiting', 'active', 'delayed'].includes(latestState)) throw error;
    }
    return 'PLANNING';
  }
}

function isPlanned(result: unknown): result is PutawayPlanningResult {
  return (
    typeof result === 'object' &&
    result !== null &&
    'status' in result &&
    result.status === 'PLANNED'
  );
}
