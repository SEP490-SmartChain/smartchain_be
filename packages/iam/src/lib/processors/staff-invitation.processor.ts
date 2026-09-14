import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '@smartchain/db';
import { Job } from 'bullmq';
import { createHash, randomUUID } from 'node:crypto';

import {
  STAFF_INVITATION_JOB,
  STAFF_INVITATION_QUEUE,
  type StaffInvitationJob,
} from '../domain/staff-invitation.types';
import { EmailService } from '../services/email.service';
import { formatUtcDateTime } from '../templates/password-reset.template';

@Processor(STAFF_INVITATION_QUEUE)
export class StaffInvitationProcessor extends WorkerHost {
  private readonly logger = new Logger(StaffInvitationProcessor.name);

  constructor(
    private readonly emailService: EmailService,
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {
    super();
  }

  async process(job: Job<StaffInvitationJob>): Promise<void> {
    if (job.name !== STAFF_INVITATION_JOB) {
      this.logger.warn(`Unknown job name: ${job.name}`);
      return;
    }

    const { tenantId, userId } = job.data;

    // 1. Fetch user to get email and fullName
    const user = await this.prisma.user.findFirst({
      where: { id: userId, tenantId, deletedAt: null },
    });

    if (!user) {
      this.logger.warn(`User ${userId} not found, skipping invitation email.`);
      return;
    }

    if (user.status !== 'PENDING') {
      this.logger.warn(
        `User ${userId} is already ${user.status}, skipping invitation.`,
      );
      return;
    }

    // 2. Generate secure token
    const rawToken = `${tenantId}.${randomUUID()}`;
    const tokenHash = createHash('sha256').update(rawToken).digest('hex');

    const expiresAt = new Date();
    expiresAt.setHours(expiresAt.getHours() + 48); // 48 hours

    // 3. Save token to DB
    await this.prisma.userToken.create({
      data: {
        userId,
        tenantId,
        type: 'INVITATION',
        tokenHash,
        expiresAt,
      },
    });

    // 4. Construct email URL
    const frontendUrl = this.config.get<string>(
      'FRONTEND_URL',
      'http://localhost:4200',
    );
    const inviteUrl = `${frontendUrl}/accept-invite?token=${rawToken}`;

    this.logger.log(
      `Processing staff invitation email job ${job.id} for: ${user.email}`,
    );

    // 5. Send email
    await this.emailService.sendInvitationEmail({
      toEmail: user.email,
      fullName: user.fullName,
      inviteUrl,
      expiresAtUtc: formatUtcDateTime(expiresAt),
    });

    this.logger.log(`Staff invitation email sent for userId: ${userId}`);
  }
}
