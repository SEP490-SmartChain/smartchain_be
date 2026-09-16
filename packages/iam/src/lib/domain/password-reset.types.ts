export interface ResetOwner {
  readonly userId: string;
  readonly tenantId: string;
}

export interface ResetRequestInput {
  readonly email: string;
}

export interface ResetRequestContext {
  readonly requestId: string;
  readonly peerIp: string;
}

export interface ResetRequestResult {
  readonly messageKey: 'auth.passwordResetRequested';
}

export interface ResetCommand {
  readonly version: 1;
  readonly deliveryId: string;
  readonly requestId: string;
  readonly requestedAt: string;
  readonly selectorDigest: string;
  readonly target: ResetOwner | null;
}

export interface ResetTokenInput {
  readonly owner: ResetOwner;
  readonly deliveryId: string;
  readonly tokenHash: string;
  readonly expiresAt: Date;
  readonly selectorDigest: string;
}

export type ResetTokenResult =
  | { readonly outcome: 'created' | 'exists'; readonly email: string }
  | { readonly outcome: 'suppressed' };

export const PASSWORD_RESET_QUEUE = 'password-reset';
export const PASSWORD_RESET_JOB = 'send-password-reset-link';
export const PASSWORD_RESET_TTL_SECONDS = 900;

export interface ResetConfirmInput {
  readonly token: string;
  readonly newPassword: string;
}

export interface ResetConfirmContext {
  readonly requestId: string;
  readonly peerIp: string;
}

export interface ResetConfirmResult {
  readonly messageKey: 'auth.passwordResetConfirmed';
}

export interface ConsumeResetTokenInput {
  readonly tokenHash: string;
  readonly newPasswordHash: string;
  readonly now: Date;
}

export type ConsumeResetTokenResult =
  | { readonly outcome: 'confirmed' }
  | { readonly outcome: 'invalid' };
