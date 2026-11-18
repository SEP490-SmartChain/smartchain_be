export * from './lib/iam.module';
export * from './lib/iam-worker.module';
export * from './lib/ports/otp-store.port';
export * from './lib/adapters/memory-otp.store';
export * from './lib/services/iam.service';
export * from './lib/services/email.service';
export * from './lib/services/email-verification.service';
export * from './lib/services/registration.service';
export * from './lib/services/staff-account.service';
export * from './lib/dto/send-verification.dto';
export * from './lib/dto/verify-email.dto';
export * from './lib/dto/verification-response.dto';

export * from './lib/guards/auth.guard';
export * from './lib/domain/auth.types';
export * from './lib/domain/authz';
export * from './lib/domain/orca-context';

// Sales Channel System API keys (SS-473) public contract
export {
  ApiKeyGuard,
  ApiKeyRoute,
  CurrentApiClient,
  API_KEY_HEADER,
} from './lib/guards/api-key.guard';
export * from './lib/domain/api-key.types';
export * from './lib/domain/receipt-notification-api-key-context';
export * from './lib/domain/api-key.errors';
export * from './lib/dto/api-key.dto';
export * from './lib/services/api-key-auth.service';
export * from './lib/services/api-key-management.service';
export { requireTenantId } from './lib/domain/auth.errors';
export * from './lib/dto/login.dto';
export * from './lib/dto/register.dto';
export * from './lib/dto/staff-account.dto';
export * from './lib/domain/staff-account.types';
export * from './lib/domain/workspace-settings.types';
export * from './lib/dto/workspace-settings.dto';
export * from './lib/services/workspace-settings.service';

// Password Reset Request (SS-346) public contract
export * from './lib/dto/request-password-reset.dto';
export * from './lib/services/password-reset-request.service';
export * from './lib/domain/password-reset.errors';
export type { ResetRequestResult } from './lib/domain/password-reset.types';

// Password Reset Confirmation public contract
export * from './lib/dto/confirm-password-reset.dto';
export * from './lib/services/password-reset-confirm.service';
export type { ResetConfirmResult } from './lib/domain/password-reset.types';

// Tenant Management (SS-354) public contract
export * from './lib/services/tenant-management.service';
export * from './lib/dto/tenant-param.dto';
export * from './lib/dto/tenant-query.dto';
export * from './lib/dto/update-tenant-status.dto';
export * from './lib/dto/tenant-response.dto';
export * from './lib/domain/tenant-management.errors';
export * from './lib/domain/orca-database-access';
export * from './lib/guards/orca-action.guard';

export * from './lib/dto/platform-staff.dto';
export * from './lib/services/platform-staff.service';

export { SmtpEmailTransport } from './lib/adapters/smtp-email-transport';
