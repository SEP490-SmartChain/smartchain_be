import { ApplicationError } from '@smartchain/shared';

export const PASSWORD_RESET_DELIVERY_SUPPRESSED =
  'AUTH.PASSWORD_RESET_DELIVERY_SUPPRESSED';

export function passwordResetRateLimited(): ApplicationError {
  return new ApplicationError({
    category: 'RATE_LIMIT',
    code: 'AUTH.PASSWORD_RESET_RATE_LIMITED',
    message: 'Too many password reset requests. Please try again later.',
    messageKey: 'auth.passwordResetRateLimited',
  });
}

export function passwordResetUnavailable(cause?: unknown): ApplicationError {
  return new ApplicationError({
    category: 'DEPENDENCY_UNAVAILABLE',
    code: 'AUTH.PASSWORD_RESET_UNAVAILABLE',
    message:
      'Password reset service is temporarily unavailable. Please try again after 60 seconds.',
    messageKey: 'auth.passwordResetUnavailable',
    retryable: true,
    cause,
  });
}

export function passwordResetJobInvalid(message?: string): ApplicationError {
  return new ApplicationError({
    category: 'VALIDATION',
    code: 'AUTH.PASSWORD_RESET_JOB_INVALID',
    message: message ?? 'Invalid password reset delivery job.',
    messageKey: 'auth.passwordResetJobInvalid',
    retryable: false,
  });
}

export function passwordResetDeliveryFailed(
  message?: string,
  cause?: unknown,
  retryable = true,
): ApplicationError {
  return new ApplicationError({
    category: 'DEPENDENCY_UNAVAILABLE',
    code: 'AUTH.PASSWORD_RESET_DELIVERY_FAILED',
    message: message ?? 'Failed to send password reset email.',
    messageKey: 'auth.passwordResetDeliveryFailed',
    retryable,
    cause,
  });
}

export function passwordResetStateConflict(message?: string): ApplicationError {
  return new ApplicationError({
    category: 'CONFLICT',
    code: 'AUTH.PASSWORD_RESET_STATE_CONFLICT',
    message: message ?? 'Password reset delivery state conflict.',
    messageKey: 'auth.passwordResetStateConflict',
    retryable: false,
  });
}

export function passwordResetInvalidToken(message?: string): ApplicationError {
  return new ApplicationError({
    category: 'VALIDATION',
    code: 'AUTH.PASSWORD_RESET_INVALID_TOKEN',
    message: message ?? 'Invalid password reset token.',
    messageKey: 'auth.passwordResetInvalidToken',
    retryable: false,
  });
}

export function passwordResetTokenExpired(): ApplicationError {
  return new ApplicationError({
    category: 'VALIDATION',
    code: 'AUTH.PASSWORD_RESET_TOKEN_EXPIRED',
    message: 'Password reset token has expired.',
    messageKey: 'auth.passwordResetTokenExpired',
    retryable: false,
  });
}

export function passwordResetTokenAlreadyUsed(): ApplicationError {
  return new ApplicationError({
    category: 'VALIDATION',
    code: 'AUTH.PASSWORD_RESET_TOKEN_ALREADY_USED',
    message: 'Password reset token has already been used.',
    messageKey: 'auth.passwordResetTokenAlreadyUsed',
    retryable: false,
  });
}
