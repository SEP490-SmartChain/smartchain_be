import { ApplicationError } from '@smartchain/shared';

export function asnError(
  reason:
    | 'NOT_FOUND'
    | 'INVALID_STATE'
    | 'VERSION_CONFLICT'
    | 'INVALID_LINE'
    | 'DUPLICATE',
  message: string,
): ApplicationError {
  return new ApplicationError({
    category:
      reason === 'NOT_FOUND'
        ? 'NOT_FOUND'
        : reason === 'INVALID_STATE' ||
            reason === 'VERSION_CONFLICT' ||
            reason === 'DUPLICATE'
          ? 'CONFLICT'
          : 'VALIDATION',
    code: `INBOUND.ASN_${reason}`,
    message,
    messageKey: {
      NOT_FOUND: 'inbound.asnNotFound',
      INVALID_STATE: 'inbound.asnInvalidState',
      VERSION_CONFLICT: 'inbound.asnVersionConflict',
      INVALID_LINE: 'inbound.asnInvalidLine',
      DUPLICATE: 'inbound.asnDuplicate',
    }[reason],
  });
}
