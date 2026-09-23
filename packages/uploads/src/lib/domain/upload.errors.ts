import { ApplicationError } from '@smartchain/shared';

export function tenantUploadRequired(): ApplicationError {
  return new ApplicationError({
    category: 'AUTHORIZATION',
    code: 'UPLOAD.TENANT_REQUIRED',
    message: 'A tenant workspace is required to upload files.',
    messageKey: 'upload.tenantRequired',
  });
}

export function uploadPurposeForbidden(): ApplicationError {
  return new ApplicationError({
    category: 'AUTHORIZATION',
    code: 'UPLOAD.PURPOSE_FORBIDDEN',
    message: 'Your account cannot upload files for this purpose.',
    messageKey: 'upload.purposeForbidden',
  });
}

export function uploadObjectForbidden(): ApplicationError {
  return new ApplicationError({
    category: 'AUTHORIZATION',
    code: 'UPLOAD.OBJECT_FORBIDDEN',
    message: 'The requested object does not belong to this workspace.',
    messageKey: 'upload.objectForbidden',
  });
}

export function unsupportedUploadType(): ApplicationError {
  return new ApplicationError({
    category: 'VALIDATION',
    code: 'UPLOAD.UNSUPPORTED_TYPE',
    message:
      'The file extension or content type is not allowed for this purpose.',
    messageKey: 'upload.unsupportedType',
  });
}

export function invalidUploadSize(): ApplicationError {
  return new ApplicationError({
    category: 'VALIDATION',
    code: 'UPLOAD.INVALID_SIZE',
    message: 'The file size is outside the allowed range for this purpose.',
    messageKey: 'upload.invalidSize',
  });
}

export function uploadStorageUnavailable(cause: unknown): ApplicationError {
  return new ApplicationError({
    category: 'DEPENDENCY_UNAVAILABLE',
    code: 'UPLOAD.STORAGE_UNAVAILABLE',
    message: 'Upload storage is temporarily unavailable.',
    messageKey: 'upload.storageUnavailable',
    retryable: true,
    cause,
  });
}

export function uploadRateLimited(retryAfterSeconds: number): ApplicationError {
  return new ApplicationError({
    category: 'RATE_LIMIT',
    code: 'UPLOAD.PRESIGN_RATE_LIMITED',
    message: 'Too many upload URL requests. Please try again later.',
    messageKey: 'upload.presignRateLimited',
    details: { retryAfter: retryAfterSeconds },
  });
}

export function uploadRateLimiterUnavailable(cause: unknown): ApplicationError {
  return new ApplicationError({
    category: 'DEPENDENCY_UNAVAILABLE',
    code: 'UPLOAD.RATE_LIMITER_UNAVAILABLE',
    message: 'Upload URL requests are temporarily unavailable.',
    messageKey: 'upload.rateLimiterUnavailable',
    retryable: true,
    cause,
  });
}
