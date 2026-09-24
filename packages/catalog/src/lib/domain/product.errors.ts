import { ApplicationError } from '@smartchain/shared';

export function productNotFound(id: string): ApplicationError {
  return new ApplicationError({
    category: 'NOT_FOUND',
    code: 'CATALOG.PRODUCT_NOT_FOUND',
    message: 'Product was not found in this workspace.',
    messageKey: 'catalog.productNotFound',
    details: { id },
  });
}

export function productModifiedConcurrently(id: string): ApplicationError {
  return new ApplicationError({
    category: 'CONFLICT',
    code: 'CATALOG.PRODUCT_MODIFIED_CONCURRENTLY',
    message: 'Product was modified by another session.',
    messageKey: 'catalog.productModifiedConcurrently',
    details: { id },
  });
}

export function productSyncRateLimited(
  retryAfterSeconds: number,
): ApplicationError {
  return new ApplicationError({
    category: 'RATE_LIMIT',
    code: 'CATALOG.SYNC_RATE_LIMITED',
    message: 'Too many catalog sync requests. Please try again later.',
    messageKey: 'catalog.syncRateLimited',
    details: { retryAfter: retryAfterSeconds },
  });
}

export function productSyncRateLimiterUnavailable(
  cause: unknown,
): ApplicationError {
  return new ApplicationError({
    category: 'DEPENDENCY_UNAVAILABLE',
    code: 'CATALOG.SYNC_RATE_LIMITER_UNAVAILABLE',
    message: 'Catalog sync is temporarily unavailable.',
    messageKey: 'catalog.syncRateLimiterUnavailable',
    retryable: true,
    cause,
  });
}
