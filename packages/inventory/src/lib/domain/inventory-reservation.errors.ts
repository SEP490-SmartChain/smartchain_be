import { ApplicationError } from '@smartchain/shared';

export function reservationNotFound(): ApplicationError {
  return new ApplicationError({
    category: 'NOT_FOUND',
    code: 'INVENTORY.RESERVATION_NOT_FOUND',
    message:
      'No stock reservation was found for this fulfillment order in this workspace.',
    messageKey: 'inventory.reservationNotFound',
  });
}

export function reservationNotActive(): ApplicationError {
  return new ApplicationError({
    category: 'CONFLICT',
    code: 'INVENTORY.RESERVATION_NOT_ACTIVE',
    message: 'The reservation has already expired or been converted.',
    messageKey: 'inventory.reservationNotActive',
  });
}

/**
 * Dữ liệu lệch: reservation ACTIVE mà dòng tồn không còn đủ `reserved_qty` (hoặc không tồn
 * tại). Không phải lỗi của client — transaction rollback, filter trả 500 đã sanitize.
 */
export function reservationStockMismatch(cause?: unknown): ApplicationError {
  return new ApplicationError({
    category: 'UNEXPECTED',
    code: 'INVENTORY.RESERVATION_STOCK_MISMATCH',
    message:
      'Reserved stock does not cover an active reservation; the release was rolled back.',
    cause,
  });
}

/**
 * Reservation vẫn ACTIVE nhưng UPDATE không khớp dòng nào: không phải request khác đã claim mà
 * RLS từ chối ghi tồn kho vật lý (chỉ role kho có assignment được ghi). Không thay đổi gì.
 */
export function reservationReleaseForbidden(): ApplicationError {
  return new ApplicationError({
    category: 'AUTHORIZATION',
    code: 'AUTH.FORBIDDEN',
    message:
      'The authenticated principal may not release stock reservations in this warehouse.',
    messageKey: 'common.forbidden',
  });
}
