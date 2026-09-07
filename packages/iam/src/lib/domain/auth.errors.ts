import { ApplicationError } from '@smartchain/shared';

export function unauthenticated(): ApplicationError {
  return new ApplicationError({
    category: 'AUTHENTICATION',
    code: 'AUTH.UNAUTHENTICATED',
    message: 'Authentication is required.',
    messageKey: 'common.unauthenticated',
  });
}
export function invalidCredentials(): ApplicationError {
  return new ApplicationError({
    category: 'AUTHENTICATION',
    code: 'AUTH.INVALID_CREDENTIALS',
    message: 'Invalid email or password.',
    messageKey: 'auth.invalidCredentials',
  });
}
export function forbidden(): ApplicationError {
  return new ApplicationError({
    category: 'AUTHORIZATION',
    code: 'AUTH.FORBIDDEN',
    message: 'You do not have permission.',
    messageKey: 'common.forbidden',
  });
}
export function accountSuspended(): ApplicationError {
  return new ApplicationError({
    category: 'AUTHORIZATION',
    code: 'AUTH.ACCOUNT_SUSPENDED',
    message: 'Your workspace or account is currently suspended.',
    messageKey: 'auth.accountSuspended',
  });
}
export function cooldownActive(): ApplicationError {
  return new ApplicationError({
    category: 'RATE_LIMIT',
    code: 'AUTH.COOLDOWN_ACTIVE',
    message:
      'Verification email sent recently. Please wait before requesting another code.',
    messageKey: 'auth.cooldownActive',
  });
}
export function invalidOtp(): ApplicationError {
  return new ApplicationError({
    category: 'VALIDATION',
    code: 'AUTH.INVALID_OTP',
    message: 'Invalid verification code.',
    messageKey: 'auth.invalidOtp',
  });
}
export function otpExpired(): ApplicationError {
  return new ApplicationError({
    category: 'VALIDATION',
    code: 'AUTH.OTP_EXPIRED',
    message: 'Verification code has expired. Please request a new code.',
    messageKey: 'auth.otpExpired',
  });
}
export function taxIdAlreadyTaken(taxId: string): ApplicationError {
  return new ApplicationError({
    category: 'CONFLICT',
    code: 'AUTH.TAX_ID_ALREADY_TAKEN',
    message: `Tax ID "${taxId}" is already registered.`,
    messageKey: 'auth.taxIdAlreadyTaken',
  });
}
export function companyNameAlreadyTaken(): ApplicationError {
  return new ApplicationError({
    category: 'CONFLICT',
    code: 'AUTH.COMPANY_NAME_ALREADY_TAKEN',
    message:
      'This company or workspace name is already in use. Please enter your full legal name or add a branch/region.',
    messageKey: 'auth.companyNameAlreadyTaken',
  });
}
