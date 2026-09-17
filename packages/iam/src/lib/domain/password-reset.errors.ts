import { ApplicationError } from '@smartchain/shared';

export function passwordResetRateLimited(
  retryAfterSeconds = 60,
): ApplicationError {
  return new ApplicationError({
    category: 'RATE_LIMIT',
    code: 'AUTH.PASSWORD_RESET_RATE_LIMITED',
    message: 'Too many password reset requests. Please try again later.',
    messageKey: 'auth.passwordResetRateLimited',
    details: { retryAfter: retryAfterSeconds },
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

export function passwordResetTokenInvalid(): ApplicationError {
  return new ApplicationError({
    category: 'VALIDATION',
    code: 'AUTH.PASSWORD_RESET_TOKEN_INVALID',
    message: 'This password reset link is invalid or has expired.',
    messageKey: 'auth.passwordResetTokenInvalid',
  });
}

export function passwordResetSameAsCurrent(): ApplicationError {
  return new ApplicationError({
    category: 'VALIDATION',
    code: 'AUTH.PASSWORD_RESET_SAME_AS_CURRENT',
    message: 'The new password cannot be the same as your current password.',
    messageKey: 'auth.passwordResetSameAsCurrent',
  });
}

export function passwordResetConfirmationMismatch(): ApplicationError {
  return new ApplicationError({
    category: 'VALIDATION',
    code: 'AUTH.PASSWORD_RESET_CONFIRMATION_MISMATCH',
    message: 'newPassword and confirmNewPassword do not match.',
    messageKey: 'auth.passwordResetConfirmationMismatch',
  });
}
