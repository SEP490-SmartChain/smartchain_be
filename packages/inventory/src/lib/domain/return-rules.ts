import { inventoryError } from './inventory-operation.errors';
export const RETURN_WINDOW_DAYS = 7;
export const RETURN_QC_HOURS = 48;
export function assertReturnWindow(
  deliveredAt: Date | null,
  now: Date,
  days = RETURN_WINDOW_DAYS,
): void {
  if (
    !deliveredAt ||
    deliveredAt > now ||
    now.getTime() - deliveredAt.getTime() > days * 86400000
  )
    throw inventoryError(
      'RETURN_WINDOW_CLOSED',
      'The delivered parcel is outside the return window.',
    );
}
export function assertReturnQuantity(
  requested: number,
  picked: number,
  alreadyRequested: number,
): void {
  if (
    !Number.isSafeInteger(requested) ||
    requested < 1 ||
    requested + alreadyRequested > picked
  )
    throw inventoryError(
      'RETURN_QUANTITY_EXCEEDED',
      'Return quantity exceeds the original picked quantity remaining.',
    );
}
