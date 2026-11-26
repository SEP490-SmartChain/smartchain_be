import { ApplicationError } from '@orca/shared';
import type { AsnSubmitCheck } from './asn.types';

export function asnError(
  reason:
    | 'NOT_FOUND'
    | 'SERVICE_NOT_ACTIVE'
    | 'INVALID_STATE'
    | 'WAREHOUSE_NOT_FOUND'
    | 'WAREHOUSE_NOT_SELECTED'
    | 'WAREHOUSE_SELECTION_INVALID'
    | 'WAREHOUSE_LIMIT_EXCEEDED'
    | 'WAREHOUSE_QUOTA_UNAVAILABLE'
    | 'WAREHOUSE_UNAVAILABLE'
    | 'VERSION_CONFLICT'
    | 'INVALID_LINE'
    | 'DUPLICATE',
  message: string,
  quota?: Pick<
    AsnSubmitCheck,
    'warehouseAllowance' | 'occupiedWarehouseCount' | 'projectedWarehouseCount'
  >,
): ApplicationError {
  return new ApplicationError({
    category:
      reason === 'NOT_FOUND' || reason === 'WAREHOUSE_NOT_FOUND'
        ? 'NOT_FOUND'
        : reason === 'SERVICE_NOT_ACTIVE'
          ? 'AUTHORIZATION'
          : reason === 'INVALID_STATE' ||
              reason === 'WAREHOUSE_NOT_SELECTED' ||
              reason === 'WAREHOUSE_SELECTION_INVALID' ||
              reason === 'WAREHOUSE_LIMIT_EXCEEDED' ||
              reason === 'WAREHOUSE_QUOTA_UNAVAILABLE' ||
              reason === 'WAREHOUSE_UNAVAILABLE' ||
              reason === 'VERSION_CONFLICT' ||
              reason === 'DUPLICATE'
            ? 'CONFLICT'
            : 'VALIDATION',
    code: `INBOUND.ASN_${reason}`,
    message,
    messageArgs: quota,
    details: quota,
    messageKey: {
      NOT_FOUND: 'inbound.asnNotFound',
      SERVICE_NOT_ACTIVE: 'inbound.asnServiceNotActive',
      INVALID_STATE: 'inbound.asnInvalidState',
      WAREHOUSE_NOT_FOUND: 'inbound.asnWarehouseNotFound',
      WAREHOUSE_NOT_SELECTED: 'inbound.asnWarehouseNotSelected',
      WAREHOUSE_SELECTION_INVALID: 'inbound.asnWarehouseSelectionInvalid',
      WAREHOUSE_LIMIT_EXCEEDED: 'inbound.asnWarehouseLimitExceeded',
      WAREHOUSE_QUOTA_UNAVAILABLE: 'inbound.asnWarehouseQuotaUnavailable',
      WAREHOUSE_UNAVAILABLE: 'inbound.asnWarehouseUnavailable',
      VERSION_CONFLICT: 'inbound.asnVersionConflict',
      INVALID_LINE: 'inbound.asnInvalidLine',
      DUPLICATE: 'inbound.asnDuplicate',
    }[reason],
  });
}
