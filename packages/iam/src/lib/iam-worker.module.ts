import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { DbModule } from '@smartchain/db';

import { AuthClock } from './adapters/auth-clock';
import { PasswordHasher } from './adapters/password-hasher';
import { PasswordResetCrypto } from './adapters/password-reset-crypto';
import { SmtpEmailTransport } from './adapters/smtp-email-transport';
import { SmtpPasswordResetMailer } from './adapters/smtp-password-reset-mailer';
import {
  PASSWORD_RESET_CONFIG,
  PasswordResetConfigService,
} from './config/password-reset.config';
import { PASSWORD_RESET_QUEUE } from './domain/password-reset.types';
import { MongoAuditLogAdapter } from './adapters/mongo-audit-log.adapter';
import { AuditLogPort } from './ports/audit-log.port';
import { PasswordResetMailer } from './ports/password-reset-mailer.port';
import {
  EMAIL_VERIFICATION_QUEUE,
  EmailProcessor,
} from './processors/email.processor';
import { PasswordResetProcessor } from './processors/password-reset.processor';
import { PasswordResetRepository } from './repositories/password-reset.repository';
import { PrismaPasswordResetRepository } from './repositories/prisma-password-reset.repository';
import { EmailService } from './services/email.service';
import { TenantOutboxConsumerService } from './services/tenant-outbox-consumer.service';
import { UserOutboxConsumerService } from './services/user-outbox-consumer.service';
import { StaffInvitationQueuePort } from './ports/staff-invitation-queue.port';
import { BullStaffInvitationQueue } from './adapters/bull-staff-invitation-queue';
import { StaffInvitationProcessor } from './processors/staff-invitation.processor';
import { STAFF_INVITATION_QUEUE } from './domain/staff-invitation.types';

/**
 * Worker-specific IAM module:
 * Runs background BullMQ consumers (e.g. EmailProcessor, PasswordResetProcessor).
 * Must ONLY be imported by apps/worker, never by apps/api.
 */
@Module({
  imports: [
    ConfigModule,
    DbModule,
    BullModule.registerQueue({ name: EMAIL_VERIFICATION_QUEUE }),
    BullModule.registerQueue({ name: PASSWORD_RESET_QUEUE }),
    BullModule.registerQueue({ name: STAFF_INVITATION_QUEUE }),
  ],
  providers: [
    SmtpEmailTransport,
    EmailService,
    EmailProcessor,
    AuthClock,
    PasswordResetConfigService,
    {
      provide: PASSWORD_RESET_CONFIG,
      useExisting: PasswordResetConfigService,
    },
    PasswordResetCrypto,
    PasswordHasher,
    {
      provide: PasswordResetRepository,
      useClass: PrismaPasswordResetRepository,
    },
    {
      provide: PasswordResetMailer,
      useClass: SmtpPasswordResetMailer,
    },
    PasswordResetProcessor,
    {
      provide: AuditLogPort,
      useClass: MongoAuditLogAdapter,
    },
    TenantOutboxConsumerService,
    UserOutboxConsumerService,
    {
      provide: StaffInvitationQueuePort,
      useClass: BullStaffInvitationQueue,
    },
    StaffInvitationProcessor,
  ],
  exports: [TenantOutboxConsumerService, UserOutboxConsumerService],
})
export class IamWorkerModule {}
