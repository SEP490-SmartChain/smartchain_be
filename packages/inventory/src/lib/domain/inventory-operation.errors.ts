import { ApplicationError } from '@orca/shared';

export function inventoryError(
  reason: string,
  message: string,
  details?: Readonly<Record<string, unknown>>,
): ApplicationError {
  return new ApplicationError({
    category:
      reason === 'WAREHOUSE_REQUIRED'
        ? 'VALIDATION'
        : reason === 'FORBIDDEN'
          ? 'AUTHORIZATION'
          : reason === 'NOT_FOUND'
            ? 'NOT_FOUND'
            : 'CONFLICT',
    code: `INVENTORY.${reason}`,
    message,
    details,
    retryable: reason === 'CONTENTION',
  });
}
