import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { DbModule } from '@smartchain/db';

import { IamController } from './controllers/iam.controller';
import { EmailService } from './services/email.service';
import { EmailVerificationService } from './services/email-verification.service';
import { IamService } from './services/iam.service';

/**
 * IamModule — public API của package `@smartchain/iam`.
 */
@Module({
  imports: [ConfigModule, DbModule],
  controllers: [IamController],
  providers: [IamService, EmailService, EmailVerificationService],
  exports: [IamService, EmailService, EmailVerificationService],
})
export class IamModule {}
