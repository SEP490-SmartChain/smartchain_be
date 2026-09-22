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
