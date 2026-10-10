import { ApplicationError } from '@smartchain/shared';

export function inventoryError(
  reason: string,
  message: string,
): ApplicationError {
  return new ApplicationError({
    category:
      reason === 'FORBIDDEN'
        ? 'AUTHORIZATION'
        : reason === 'NOT_FOUND'
          ? 'NOT_FOUND'
          : 'CONFLICT',
    code: `INVENTORY.${reason}`,
    message,
  });
}
