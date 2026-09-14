import { SmtpEmailTransport } from './adapters/smtp-email-transport';
import { EmailService } from './services/email.service';
import { BullStaffInvitationQueue } from './adapters/bull-staff-invitation-queue';
import { STAFF_INVITATION_QUEUE } from './domain/staff-invitation.types';
import { StaffInvitationProcessor } from './processors/staff-invitation.processor';
import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';

import { DbModule } from '@smartchain/db';

import { AuthClock } from './adapters/auth-clock';
import { AuthTokens } from './adapters/auth-tokens';
import { BullPasswordResetQueue } from './adapters/bull-password-reset-queue';
import { MongoAuditLogAdapter } from './adapters/mongo-audit-log.adapter';
import { PasswordHasher } from './adapters/password-hasher';
import { PasswordResetCrypto } from './adapters/password-reset-crypto';
import { RedisOtpStore } from './adapters/redis-otp.store';
import { RedisPasswordResetRateLimiter } from './adapters/redis-password-reset-rate-limiter';
import { RedisTenantAccessAdapter } from './adapters/redis-tenant-access.adapter';
import { RedisTokenBlacklist } from './adapters/redis-token-blacklist';
import { SmtpEmailTransport } from './adapters/smtp-email-transport';
import { SmtpTenantNotificationAdapter } from './adapters/smtp-tenant-notification.adapter';
import {
  PASSWORD_RESET_CONFIG,
  validatePasswordResetConfig,
} from './config/password-reset.config';
import { PASSWORD_RESET_QUEUE } from './domain/password-reset.types';
import { AuthGuard } from './guards/auth.guard';
import { AuditLogPort } from './ports/audit-log.port';
import { OtpStore } from './ports/otp-store.port';
import { PasswordResetQueue } from './ports/password-reset-queue.port';
import { PasswordResetRateLimiter } from './ports/password-reset-rate-limiter.port';
import { TenantAccessCachePort } from './ports/tenant-access-cache.port';
import { TenantNotificationPort } from './ports/tenant-notification.port';
import { TokenBlacklist } from './ports/token-blacklist.port';
import { EMAIL_VERIFICATION_QUEUE } from './processors/email.processor';
import { AuthRepository } from './repositories/auth.repository';
import { PasswordResetRepository } from './repositories/password-reset.repository';
import { PrismaAuthRepository } from './repositories/prisma-auth.repository';
import { PrismaPasswordResetRepository } from './repositories/prisma-password-reset.repository';
import { PrismaStaffAccountRepository } from './repositories/prisma-staff-account.repository';
import { StaffAccountRepository } from './repositories/staff-account.repository';
import { TenantManagementRepository } from './repositories/tenant-management.repository';
import { EmailVerificationService } from './services/email-verification.service';
import { IamService } from './services/iam.service';
import { PasswordResetRequestService } from './services/password-reset-request.service';
import { RegistrationService } from './services/registration.service';
import { StaffAccountService } from './services/staff-account.service';
import { TenantManagementService } from './services/tenant-management.service';

@Module({
  imports: [
    ConfigModule,
    DbModule,
    BullModule.registerQueue(
      { name: EMAIL_VERIFICATION_QUEUE },
      { name: PASSWORD_RESET_QUEUE },
      { name: STAFF_INVITATION_QUEUE },
    ),
  ],
  controllers: [],
  providers: [
    EmailService,
    SmtpEmailTransport,
    BullStaffInvitationQueue,
    StaffInvitationProcessor,
    IamService,
    StaffAccountService,
    RegistrationService,
    EmailVerificationService,
    PasswordResetRequestService,
    AuthClock,
    AuthTokens,
    PasswordHasher,
    PasswordResetCrypto,
    AuthGuard,
    {
      provide: PASSWORD_RESET_CONFIG,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        validatePasswordResetConfig(config),
    },
    { provide: AuthRepository, useClass: PrismaAuthRepository },
    {
      provide: StaffAccountRepository,
      useClass: PrismaStaffAccountRepository,
    },
    { provide: OtpStore, useClass: RedisOtpStore },
    { provide: TokenBlacklist, useClass: RedisTokenBlacklist },
    {
      provide: PasswordResetRepository,
      useClass: PrismaPasswordResetRepository,
    },
    {
      provide: PasswordResetRateLimiter,
      useClass: RedisPasswordResetRateLimiter,
    },
    {
      provide: PasswordResetQueue,
      useClass: BullPasswordResetQueue,
    },
    SmtpEmailTransport,
    {
      provide: TenantAccessCachePort,
      useClass: RedisTenantAccessAdapter,
    },
    {
      provide: AuditLogPort,
      useClass: MongoAuditLogAdapter,
    },
    {
      provide: TenantNotificationPort,
      useClass: SmtpTenantNotificationAdapter,
    },
    TenantManagementRepository,
    TenantManagementService,
  ],
  exports: [
    EmailService,
    SmtpEmailTransport,
    IamService,
    StaffAccountService,
    RegistrationService,
    EmailVerificationService,
    PasswordResetRequestService,
    TenantManagementService,
    AuthGuard,
    OtpStore,
    BullModule,
  ],
})
export class IamModule {}
