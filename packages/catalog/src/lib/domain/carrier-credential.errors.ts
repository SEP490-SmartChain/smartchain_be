import { ApplicationError } from '@smartchain/shared';

export function carrierCredentialTenantRequired(): ApplicationError {
  return new ApplicationError({
    category: 'AUTHORIZATION',
    code: 'CATALOG.TENANT_CONTEXT_REQUIRED',
    message:
      'This account is not attached to a workspace that can manage carrier credentials.',
    messageKey: 'carrierCredential.tenantRequired',
  });
}

export function carrierNotFound(): ApplicationError {
  return new ApplicationError({
    category: 'NOT_FOUND',
    code: 'CATALOG.CARRIER_NOT_FOUND',
    message: 'The carrier does not exist or is inactive.',
    messageKey: 'carrierCredential.carrierNotFound',
  });
}

export function carrierCredentialNotFound(): ApplicationError {
  return new ApplicationError({
    category: 'NOT_FOUND',
    code: 'CATALOG.CARRIER_CREDENTIAL_NOT_FOUND',
    message: 'Carrier credential was not found.',
    messageKey: 'carrierCredential.notFound',
  });
}

export function carrierAlreadyConfigured(
  carrierName = 'Carrier',
  environment = 'this',
): ApplicationError {
  return new ApplicationError({
    category: 'CONFLICT',
    code: 'CATALOG.CARRIER_ALREADY_CONFIGURED',
    message: `Carrier ${carrierName} is already configured for the ${environment} environment.`,
    messageKey: 'carrierCredential.alreadyConfigured',
    messageArgs: { carrierName, environment },
  });
}

export function carrierApiTokenRequired(): ApplicationError {
  return new ApplicationError({
    category: 'VALIDATION',
    code: 'CATALOG.API_TOKEN_REQUIRED',
    message: 'API token must not be empty.',
    messageKey: 'carrierCredential.apiTokenRequired',
  });
}

export function credentialEncryptionKeyInvalid(): ApplicationError {
  return new ApplicationError({
    category: 'UNEXPECTED',
    code: 'CATALOG.ENCRYPTION_KEY_INVALID',
    message: 'The credential encryption key is missing or invalid.',
    messageKey: 'carrierCredential.encryptionKeyInvalid',
  });
}

export function credentialDecryptFailed(cause?: unknown): ApplicationError {
  return new ApplicationError({
    category: 'BUSINESS_RULE',
    code: 'CATALOG.CREDENTIAL_DECRYPT_FAILED',
    message:
      'Carrier credentials could not be decrypted. Please enter the API key again.',
    messageKey: 'carrierCredential.decryptFailed',
    cause,
  });
}

export function carrierPingVerificationFailed(
  reason: string,
): ApplicationError {
  return new ApplicationError({
    category: 'VALIDATION',
    code: 'CATALOG.CARRIER_PING_FAILED',
    message: `Carrier connection verification failed: ${reason}`,
    messageKey: 'carrierCredential.pingFailed',
    messageArgs: { reason },
  });
}

export function carrierShopIdRequired(carrierName: string): ApplicationError {
  return new ApplicationError({
    category: 'VALIDATION',
    code: 'CATALOG.SHOP_ID_REQUIRED',
    message: `Shop ID is required for ${carrierName}.`,
    messageKey: 'carrierCredential.shopIdRequired',
    messageArgs: { carrierName },
  });
}
