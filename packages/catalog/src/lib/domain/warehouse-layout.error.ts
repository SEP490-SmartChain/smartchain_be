import { ApplicationError } from '@orca/shared';

export function layoutError(
  reason: 'NOT_FOUND' | 'STALE' | 'INVALID' | 'DUPLICATE' | 'IN_USE',
): ApplicationError {
  return new ApplicationError({
    category:
      reason === 'NOT_FOUND'
        ? 'NOT_FOUND'
        : reason === 'INVALID'
          ? 'VALIDATION'
          : 'CONFLICT',
    code: `WAREHOUSE.LAYOUT_${reason}`,
    message: `Warehouse layout operation rejected: ${reason}.`,
    messageKey: `warehouse.layout${reason}`,
  });
}
