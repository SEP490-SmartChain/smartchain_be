import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

import { DbModule } from '@smartchain/db';

import { AuthClock } from './adapters/auth-clock';
import { AuthTokens } from './adapters/auth-tokens';
import { PasswordHasher } from './adapters/password-hasher';
import { RedisOtpStore } from './adapters/redis-otp.store';
import { AuthGuard } from './guards/auth.guard';
import { OtpStore } from './ports/otp-store.port';
import { EMAIL_VERIFICATION_QUEUE } from './processors/email.processor';
import { AuthRepository } from './repositories/auth.repository';
import { PrismaAuthRepository } from './repositories/prisma-auth.repository';
import { PrismaStaffAccountRepository } from './repositories/prisma-staff-account.repository';
import { StaffAccountRepository } from './repositories/staff-account.repository';
import { EmailVerificationService } from './services/email-verification.service';
import { IamService } from './services/iam.service';
import { RegistrationService } from './services/registration.service';
import { StaffAccountService } from './services/staff-account.service';

@Module({
  imports: [
    ConfigModule,
    DbModule,
    BullModule.registerQueue({ name: EMAIL_VERIFICATION_QUEUE }),
  ],
  controllers: [],
  providers: [
    IamService,
    StaffAccountService,
    RegistrationService,
    EmailVerificationService,
    AuthClock,
    AuthTokens,
    PasswordHasher,
    AuthGuard,
    { provide: AuthRepository, useClass: PrismaAuthRepository },
    {
      provide: StaffAccountRepository,
      useClass: PrismaStaffAccountRepository,
    },
    { provide: OtpStore, useClass: RedisOtpStore },
  ],
  exports: [
    IamService,
    StaffAccountService,
    RegistrationService,
    EmailVerificationService,
    AuthGuard,
    OtpStore,
    BullModule,
  ],
})
export class IamModule {}
