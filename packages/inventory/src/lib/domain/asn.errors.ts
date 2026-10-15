import { ApplicationError } from '@orca/shared';

export function asnError(
  reason:
    | 'NOT_FOUND'
    | 'SERVICE_NOT_ACTIVE'
    | 'INVALID_STATE'
    | 'WAREHOUSE_UNAVAILABLE'
    | 'VERSION_CONFLICT'
    | 'INVALID_LINE'
    | 'DUPLICATE',
  message: string,
): ApplicationError {
  return new ApplicationError({
    category:
      reason === 'NOT_FOUND'
        ? 'NOT_FOUND'
        : reason === 'SERVICE_NOT_ACTIVE'
          ? 'AUTHORIZATION'
          : reason === 'INVALID_STATE' ||
              reason === 'WAREHOUSE_UNAVAILABLE' ||
              reason === 'VERSION_CONFLICT' ||
              reason === 'DUPLICATE'
            ? 'CONFLICT'
            : 'VALIDATION',
    code: `INBOUND.ASN_${reason}`,
    message,
    messageKey: {
      NOT_FOUND: 'inbound.asnNotFound',
      SERVICE_NOT_ACTIVE: 'inbound.asnServiceNotActive',
      INVALID_STATE: 'inbound.asnInvalidState',
      WAREHOUSE_UNAVAILABLE: 'inbound.asnWarehouseUnavailable',
      VERSION_CONFLICT: 'inbound.asnVersionConflict',
      INVALID_LINE: 'inbound.asnInvalidLine',
      DUPLICATE: 'inbound.asnDuplicate',
    }[reason],
  });
}
