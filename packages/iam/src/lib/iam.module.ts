import { PlatformStaffRepository } from './repositories/platform-staff.repository';
import { PlatformStaffService } from './services/platform-staff.service';
import { EmailService } from './services/email.service';
import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';

import { DbModule, PrismaService } from '@orca/db';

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
import { ApiKeyGuard } from './guards/api-key.guard';
import { AuthGuard } from './guards/auth.guard';
import { OrcaActionGuard } from './guards/orca-action.guard';
import { AuditLogPort } from './ports/audit-log.port';
import { OtpStore } from './ports/otp-store.port';
import { PasswordResetQueue } from './ports/password-reset-queue.port';
import { PasswordResetRateLimiter } from './ports/password-reset-rate-limiter.port';
import { TenantAccessCachePort } from './ports/tenant-access-cache.port';
import { TenantNotificationPort } from './ports/tenant-notification.port';
import { TokenBlacklist } from './ports/token-blacklist.port';
import { EMAIL_VERIFICATION_QUEUE } from './processors/email.processor';
import { ApiKeyRepository } from './repositories/api-key.repository';
import { AuthRepository } from './repositories/auth.repository';
import { PasswordResetRepository } from './repositories/password-reset.repository';
import { PrismaApiKeyRepository } from './repositories/prisma-api-key.repository';
import { PrismaAuthRepository } from './repositories/prisma-auth.repository';
import { PrismaPasswordResetRepository } from './repositories/prisma-password-reset.repository';
import { PrismaStaffAccountRepository } from './repositories/prisma-staff-account.repository';
import { PrismaWorkspaceSettingsRepository } from './repositories/prisma-workspace-settings.repository';
import { StaffAccountRepository } from './repositories/staff-account.repository';
import { WorkspaceSettingsRepository } from './repositories/workspace-settings.repository';
import { TenantManagementRepository } from './repositories/tenant-management.repository';
import { ApiKeyAuthService } from './services/api-key-auth.service';
import { ApiKeyManagementService } from './services/api-key-management.service';
import { EmailVerificationService } from './services/email-verification.service';
import { IamService } from './services/iam.service';
import { PasswordResetConfirmService } from './services/password-reset-confirm.service';
import { PasswordResetRequestService } from './services/password-reset-request.service';
import { RegistrationService } from './services/registration.service';
import { StaffAccountService } from './services/staff-account.service';
import { TenantManagementService } from './services/tenant-management.service';
import { WorkspaceSettingsService } from './services/workspace-settings.service';
import {
  C03_CONTROLLERS,
  C03_PROVIDERS,
} from './google-oauth/features/google-token-auth';
import {
  C04_CONTROLLERS,
  C04_PROVIDERS,
} from './google-oauth/features/google-session-login';
import {
  C05_CONTROLLERS,
  C05_PROVIDERS,
} from './google-oauth/features/google-business-onboarding';
import {
  C06_CONTROLLERS,
  C06_PROVIDERS,
} from './google-oauth/features/google-account-linking';
import {
  GOOGLE_CLOCK_PROVIDER,
  GOOGLE_IDENTITY_VERIFIER_TOKEN,
  GOOGLE_ONBOARDING_TOKEN_PORT,
  GOOGLE_PERSISTENCE_TOKEN,
  TENANT_SUSPENSION_PROVIDER,
  GoogleIdTokenVerifierAdapter,
  JwtGoogleOnboardingTokenAdapter,
  PrismaGoogleOAuthPersistence,
  GOOGLE_SESSION_MINTER_PROVIDERS,
} from './google-oauth/runtime';

@Module({
  imports: [
    ConfigModule,
    DbModule,
    BullModule.registerQueue(
      { name: EMAIL_VERIFICATION_QUEUE },
      { name: PASSWORD_RESET_QUEUE },
    ),
  ],
  controllers: [
    ...C03_CONTROLLERS,
    ...C04_CONTROLLERS,
    ...C05_CONTROLLERS,
    ...C06_CONTROLLERS,
  ],
  providers: [
    EmailService,
    SmtpEmailTransport,
    IamService,
    PlatformStaffService,
    PlatformStaffRepository,
    StaffAccountService,
    WorkspaceSettingsService,
    RegistrationService,
    EmailVerificationService,
    PasswordResetRequestService,
    PasswordResetConfirmService,
    AuthClock,
    AuthTokens,
    PasswordHasher,
    PasswordResetCrypto,
    AuthGuard,
    OrcaActionGuard,
    ApiKeyAuthService,
    ApiKeyManagementService,
    ApiKeyGuard,
    {
      provide: PASSWORD_RESET_CONFIG,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        validatePasswordResetConfig(config),
    },
    { provide: AuthRepository, useClass: PrismaAuthRepository },
    { provide: ApiKeyRepository, useClass: PrismaApiKeyRepository },
    {
      provide: StaffAccountRepository,
      useClass: PrismaStaffAccountRepository,
    },
    {
      provide: WorkspaceSettingsRepository,
      useClass: PrismaWorkspaceSettingsRepository,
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
    ...C03_PROVIDERS,
    ...C04_PROVIDERS,
    ...C05_PROVIDERS,
    ...C06_PROVIDERS,
    {
      provide: GOOGLE_PERSISTENCE_TOKEN,
      inject: [PrismaService],
      useFactory: (db: PrismaService) => new PrismaGoogleOAuthPersistence(db),
    },
    GOOGLE_CLOCK_PROVIDER,
    {
      provide: GOOGLE_IDENTITY_VERIFIER_TOKEN,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        new GoogleIdTokenVerifierAdapter({
          clientId:
            config.get<string>('GOOGLE_OAUTH_CLIENT_ID')?.trim() || null,
        }),
    },
    {
      provide: GOOGLE_ONBOARDING_TOKEN_PORT,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        new JwtGoogleOnboardingTokenAdapter({
          secret: () =>
            config.get<string>('GOOGLE_ONBOARDING_TOKEN_SECRET')?.trim() ||
            config.getOrThrow<string>('JWT_ACCESS_SECRET'),
        }),
    },
    TENANT_SUSPENSION_PROVIDER,
    ...GOOGLE_SESSION_MINTER_PROVIDERS,
  ],
  exports: [
    PlatformStaffService,
    EmailService,
    SmtpEmailTransport,
    IamService,
    StaffAccountService,
    WorkspaceSettingsService,
    RegistrationService,
    EmailVerificationService,
    PasswordResetRequestService,
    PasswordResetConfirmService,
    TenantManagementService,
    AuthGuard,
    OrcaActionGuard,
    ApiKeyAuthService,
    ApiKeyManagementService,
    ApiKeyGuard,
    OtpStore,
    BullModule,
  ],
})
export class IamModule {}
