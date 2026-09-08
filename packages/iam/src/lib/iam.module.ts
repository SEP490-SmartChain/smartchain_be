import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

import { DbModule } from '@smartchain/db';

import { AuthClock } from './adapters/auth-clock';
import { AuthTokens } from './adapters/auth-tokens';
import { PasswordHasher } from './adapters/password-hasher';
import { RedisOtpStore } from './adapters/redis-otp.store';
import { RedisTokenBlacklist } from './adapters/redis-token-blacklist';
import { AuthGuard } from './guards/auth.guard';
import { OtpStore } from './ports/otp-store.port';
import { TokenBlacklist } from './ports/token-blacklist.port';
import { EMAIL_VERIFICATION_QUEUE } from './processors/email.processor';
import { AuthRepository } from './repositories/auth.repository';
import { PrismaAuthRepository } from './repositories/prisma-auth.repository';
import { EmailVerificationService } from './services/email-verification.service';
import { EmailService } from './services/email.service';
import { IamService } from './services/iam.service';
import { RegistrationService } from './services/registration.service';
import { EmailProcessor } from './processors/email.processor';

@Module({
  imports: [
    ConfigModule,
    DbModule,
    BullModule.registerQueue({ name: EMAIL_VERIFICATION_QUEUE }),
  ],
  controllers: [],
  providers: [
    IamService,
    RegistrationService,
    EmailVerificationService,
    EmailService,
    EmailProcessor,
    AuthClock,
    AuthTokens,
    PasswordHasher,
    AuthGuard,
    { provide: AuthRepository, useClass: PrismaAuthRepository },
    { provide: OtpStore, useClass: RedisOtpStore },
    { provide: TokenBlacklist, useClass: RedisTokenBlacklist },
  ],
  exports: [
    IamService,
    RegistrationService,
    EmailVerificationService,
    AuthGuard,
    OtpStore,
    BullModule,
  ],
})
export class IamModule {}
