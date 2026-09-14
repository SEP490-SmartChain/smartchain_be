import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';

import { EmailService, SendOtpEmailOptions } from '../services/email.service';

export const EMAIL_VERIFICATION_QUEUE = 'email-verification';

@Processor(EMAIL_VERIFICATION_QUEUE)
export class EmailProcessor extends WorkerHost {
  private readonly logger = new Logger(EmailProcessor.name);

  constructor(private readonly emailService: EmailService) {
    super();
  }

  async process(job: Job<SendOtpEmailOptions>): Promise<void> {
    this.logger.log(
      `[EmailProcessor] Processing email verification job ${job.id} for: ${job.data.toEmail}`,
    );

    await this.emailService.sendOtpEmail(job.data);
  }
}
