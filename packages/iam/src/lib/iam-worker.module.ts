import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

import { DbModule } from '@smartchain/db';

import { IamModule } from './iam.module';
import {
  EMAIL_VERIFICATION_QUEUE,
  EmailProcessor,
} from './processors/email.processor';
import { EmailService } from './services/email.service';

/**
 * Worker-specific IAM module:
 * Runs background BullMQ consumers (e.g. EmailProcessor).
 * Must ONLY be imported by apps/worker, never by apps/api.
 */
@Module({
  imports: [
    ConfigModule,
    DbModule,
    BullModule.registerQueue({ name: EMAIL_VERIFICATION_QUEUE }),
    IamModule,
  ],
  providers: [EmailService, EmailProcessor],
  exports: [EmailService, EmailProcessor],
})
export class IamWorkerModule {}
