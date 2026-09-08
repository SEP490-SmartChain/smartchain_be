import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { DbModule } from '@smartchain/db';

import { AuthClock } from './adapters/auth-clock';
import { PasswordResetCrypto } from './adapters/password-reset-crypto';
import {
  SMTP_TRANSPORTER,
  SmtpPasswordResetMailer,
  createSmtpTransporter,
} from './adapters/smtp-password-reset-mailer';
import {
  PASSWORD_RESET_CONFIG,
  PasswordResetConfigService,
} from './config/password-reset.config';
import { PASSWORD_RESET_QUEUE } from './domain/password-reset.types';
import { PasswordResetMailer } from './ports/password-reset-mailer.port';
import {
  EMAIL_VERIFICATION_QUEUE,
  EmailProcessor,
} from './processors/email.processor';
import { PasswordResetProcessor } from './processors/password-reset.processor';
import { PasswordResetRepository } from './repositories/password-reset.repository';
import { PrismaPasswordResetRepository } from './repositories/prisma-password-reset.repository';
import { EmailService } from './services/email.service';
import { PasswordResetDeliveryService } from './services/password-reset-delivery.service';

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
  ],
  providers: [
    EmailService,
    EmailProcessor,
    AuthClock,
    PasswordResetConfigService,
    {
      provide: PASSWORD_RESET_CONFIG,
      useExisting: PasswordResetConfigService,
    },
    PasswordResetCrypto,
    {
      provide: PasswordResetRepository,
      useClass: PrismaPasswordResetRepository,
    },
    {
      provide: SMTP_TRANSPORTER,
      inject: [PasswordResetConfigService],
      useFactory: (cfg: PasswordResetConfigService) =>
        createSmtpTransporter(cfg.smtp),
    },
    {
      provide: PasswordResetMailer,
      useClass: SmtpPasswordResetMailer,
    },
    PasswordResetDeliveryService,
    PasswordResetProcessor,
  ],
  exports: [
    EmailService,
    EmailProcessor,
    PasswordResetDeliveryService,
    PasswordResetProcessor,
  ],
})
export class IamWorkerModule {}
