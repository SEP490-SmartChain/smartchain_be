import { ApplicationError } from '@smartchain/shared';

export function apiKeyNotFound(id: string): ApplicationError {
  return new ApplicationError({
    category: 'NOT_FOUND',
    code: 'IAM.API_KEY_NOT_FOUND',
    message: 'API key was not found in this workspace.',
    messageKey: 'iam.apiKeyNotFound',
    details: { id },
  });
}

export function apiKeyAlreadyRevoked(id: string): ApplicationError {
  return new ApplicationError({
    category: 'CONFLICT',
    code: 'IAM.API_KEY_ALREADY_REVOKED',
    message: 'This API key has already been revoked.',
    messageKey: 'iam.apiKeyAlreadyRevoked',
    details: { id },
  });
}
