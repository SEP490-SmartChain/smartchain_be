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

export interface ResetRecipient extends ResetOwner {
  readonly email: string;
}

export interface ResetPreparation {
  readonly command: ResetCommand & { readonly target: ResetOwner };
  readonly tokenHash: string;
  readonly expiresAt: Date;
  readonly now: Date;
}

export type ResetPrepared =
  | { readonly outcome: 'ready'; readonly recipient: ResetRecipient }
  | { readonly outcome: 'suppressed' | 'published' | 'failed' };

export const PASSWORD_RESET_QUEUE = 'password-reset';
export const PASSWORD_RESET_JOB = 'send-password-reset-link';
export const PASSWORD_RESET_TTL_SECONDS = 900;

export interface TokenLookupResult {
  readonly id: string;
  readonly userId: string;
  readonly tenantId: string;
  readonly tokenHash: string;
  readonly expiresAt: Date;
  readonly usedAt: Date | null;
  readonly user: {
    readonly id: string;
    readonly email: string;
    readonly status: string;
    readonly deletedAt: Date | null;
    readonly tenant: {
      readonly id: string;
      readonly status: string;
      readonly deletedAt: Date | null;
    };
  };
}

export interface RedeemPasswordInput {
  readonly deliveryId: string;
  readonly tenantId: string;
  readonly userId: string;
  readonly newPasswordHash: string;
  readonly now: Date;
}

export interface ResetConfirmResult {
  readonly messageKey: 'auth.passwordResetSuccess';
}
