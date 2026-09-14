import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import type { Queue } from 'bullmq';

import { StaffInvitationQueuePort } from '../ports/staff-invitation-queue.port';
import {
  STAFF_INVITATION_JOB,
  STAFF_INVITATION_QUEUE,
  type StaffInvitationJob,
} from '../domain/staff-invitation.types';

@Injectable()
export class BullStaffInvitationQueue implements StaffInvitationQueuePort {
  private readonly logger = new Logger(BullStaffInvitationQueue.name);

  constructor(
    @InjectQueue(STAFF_INVITATION_QUEUE)
    private readonly queue: Queue,
  ) {}

    async enqueue(job: StaffInvitationJob): Promise<void> {
    await this.queue.add(STAFF_INVITATION_JOB, job, {
      jobId: job.jobId,
      attempts: 3,
      backoff: { type: 'exponential', delay: 2000 },
      removeOnComplete: { age: 86400, count: 10000 },
      removeOnFail: false,
    });
  }
}
