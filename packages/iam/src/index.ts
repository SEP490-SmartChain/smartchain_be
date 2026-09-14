export * from './lib/iam.module';
export * from './lib/iam-worker.module';
export * from './lib/ports/otp-store.port';
export * from './lib/adapters/memory-otp.store';
export * from './lib/services/iam.service';
export * from './lib/services/email.service';
export * from './lib/services/email-verification.service';
export * from './lib/services/registration.service';
export * from './lib/dto/send-verification.dto';
export * from './lib/dto/verify-email.dto';
export * from './lib/dto/verification-response.dto';

export * from './lib/guards/auth.guard';
export * from './lib/domain/auth.types';
export { requireTenantId } from './lib/domain/auth.errors';
export * from './lib/webhooks/webhook-event-topics';
export * from './lib/dto/login.dto';
export * from './lib/dto/register.dto';

// Password Reset Request (SS-346) public contract
export * from './lib/dto/request-password-reset.dto';
export * from './lib/services/password-reset-request.service';
export * from './lib/domain/password-reset.errors';
export type { ResetRequestResult } from './lib/domain/password-reset.types';

// Webhook Endpoint Configuration (Task 1-9) public contract
export * from './lib/dto/webhook-endpoint.dto';
export * from './lib/services/webhook-endpoint.service';
export * from './lib/repositories/webhook-endpoint.repository';
