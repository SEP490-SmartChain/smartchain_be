import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '@smartchain/db';
import { Job } from 'bullmq';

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

    // rawToken is NOT in job.data — read from user_tokens table to avoid secret in queue
    const { tenantId, userId } = job.data;

    let inviteEmail = '';
    let inviteFullName = '';
    let inviteExpiresAt: Date = new Date();
    let rawToken = '';

    await this.prisma.withTenant(tenantId, async (tx) => {
      // 1. Fetch user
      const user = await tx.user.findFirst({
        where: { id: userId, tenantId, deletedAt: null },
      });

      if (!user) {
        throw new Error(`User ${userId} not found, skipping invitation email.`);
      }

      if (user.status !== 'PENDING') {
        throw new Error(
          `User ${userId} is already ${user.status}, skipping invitation.`,
        );
      }

      inviteEmail = user.email;
      inviteFullName = user.fullName;

      // 2. Fetch invitation token — rawToken is stored in a dedicated DB column,
      //    never in outbox events or job queues (convention §4.2).
      const userToken = await tx.userToken.findFirst({
        where: { userId, tenantId, type: 'INVITATION' },
      });

      if (!userToken) {
        throw new Error(`UserToken for user ${userId} not found.`);
      }
      if (!userToken.rawToken) {
        throw new Error(
          `rawToken already cleared for user ${userId} — possible duplicate delivery; skipping.`,
        );
      }

      rawToken = userToken.rawToken;
      inviteExpiresAt = userToken.expiresAt;
    });

    // 3. Build invite URL
    const frontendUrl = this.config.get<string>(
      'AUTH_WEB_ORIGIN',
      'http://localhost:4200',
    );
    const inviteUrl = `${frontendUrl}/accept-invite?token=${rawToken}`;

    const maskedEmail = inviteEmail.replace(/(.{2})(.*)(@.*)/, '$1***$3');
    this.logger.log(
      `Processing staff invitation email job ${job.id} for: ${maskedEmail}`,
    );

    // 4. Send email
    await this.emailService.sendInvitationEmail({
      toEmail: inviteEmail,
      fullName: inviteFullName,
      inviteUrl,
      expiresAtUtc: formatUtcDateTime(inviteExpiresAt),
    });

    // 5. Clear rawToken immediately after successful delivery to minimize exposure window.
    //    tokenHash remains intact for accept-invite verification.
    await this.prisma.withTenant(tenantId, async (tx) => {
      await tx.userToken.updateMany({
        where: { userId, tenantId, type: 'INVITATION' },
        data: { rawToken: null },
      });
    });

    this.logger.log(`Staff invitation email sent for userId: ${userId}`);
  }
}
