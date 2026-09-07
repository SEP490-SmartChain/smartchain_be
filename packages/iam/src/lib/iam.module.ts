import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

import { DbModule } from '@smartchain/db';

import { AuthClock } from './adapters/auth-clock';
import { AuthTokens } from './adapters/auth-tokens';
import { PasswordHasher } from './adapters/password-hasher';
import { IamController } from './controllers/iam.controller';
import { AuthGuard } from './guards/auth.guard';
import {
  EMAIL_VERIFICATION_QUEUE,
  EmailProcessor,
} from './processors/email.processor';
import { AuthRepository } from './repositories/auth.repository';
import { PrismaAuthRepository } from './repositories/prisma-auth.repository';
import { EmailVerificationService } from './services/email-verification.service';
import { EmailService } from './services/email.service';
import { IamService } from './services/iam.service';
import { RegistrationService } from './services/registration.service';

@Module({
  imports: [
    ConfigModule,
    DbModule,
    BullModule.registerQueue({ name: EMAIL_VERIFICATION_QUEUE }),
  ],
  controllers: [IamController],
  providers: [
    IamService,
    RegistrationService,
    EmailService,
    EmailVerificationService,
    EmailProcessor,
    AuthClock,
    AuthTokens,
    PasswordHasher,
    AuthGuard,
    { provide: AuthRepository, useClass: PrismaAuthRepository },
  ],

  exports: [
    IamService,
    RegistrationService,
    EmailService,
    EmailVerificationService,
    AuthGuard,
  ],
})
export class IamModule {}
