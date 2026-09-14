import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';

import {
  STAFF_INVITATION_JOB,
  STAFF_INVITATION_QUEUE,
  type StaffInvitationJob,
} from '../domain/staff-invitation.types';
import { EmailService } from '../services/email.service';

@Processor(STAFF_INVITATION_QUEUE)
export class StaffInvitationProcessor extends WorkerHost {
  private readonly logger = new Logger(StaffInvitationProcessor.name);

  constructor(private readonly emailService: EmailService) {
    super();
  }

  async process(job: Job<StaffInvitationJob>): Promise<void> {
    if (job.name !== STAFF_INVITATION_JOB) {
      this.logger.warn(`Unknown job name: ${job.name}`);
      return;
    }

    this.logger.log(
      `Processing staff invitation email job ${job.id} for: ${job.data.toEmail}`,
    );

    await this.emailService.sendInvitationEmail({
      toEmail: job.data.toEmail,
      fullName: job.data.fullName,
      inviteUrl: job.data.inviteUrl,
      expiresAtUtc: job.data.expiresAtUtc,
    });

    this.logger.log(
      `Staff invitation email sent for userId: ${job.data.userId}`,
    );
  }
}
