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
