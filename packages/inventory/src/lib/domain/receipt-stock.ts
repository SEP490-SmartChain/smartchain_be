import { ApplicationError } from '@orca/shared';

import { stableOperationKey } from './stable-operation-key';
export interface ReceiptStockInput {
  readonly operationKey: string;
  readonly expectedVersion: number;
  readonly binId: string;
  readonly quarantineBinId?: string;
}
export type AutoReceiptStockPendingReason =
  | 'NO_RECEIVING_BIN'
  | 'NO_QUARANTINE_BIN'
  | 'STOCK_REJECTED';
export interface AutoReceiptStockResult {
  readonly received: readonly {
    readonly receivingRecordId: string;
    readonly recognizedQty: number;
  }[];
  readonly pending: readonly {
    readonly receivingRecordId: string;
    readonly reason: AutoReceiptStockPendingReason;
  }[];
}
export function receiptStockError(
  kind:
    | 'INVALID'
    | 'NOT_FOUND'
    | 'FORBIDDEN'
    | 'CONFLICT'
    | 'CAPACITY_EXCEEDED',
  message: string,
  details?: unknown,
) {
  return new ApplicationError({
    category:
      kind === 'INVALID'
        ? 'VALIDATION'
        : kind === 'NOT_FOUND'
          ? 'NOT_FOUND'
          : kind === 'FORBIDDEN'
            ? 'AUTHORIZATION'
            : 'CONFLICT',
    code: `INBOUND.STOCK_${kind}`,
    message,
    details,
    messageKey:
      kind === 'INVALID'
        ? 'inbound.stockInvalid'
        : kind === 'CAPACITY_EXCEEDED'
          ? 'inbound.stockCapacityExceeded'
          : kind === 'CONFLICT'
            ? 'inbound.stockConflict'
            : kind === 'FORBIDDEN'
              ? 'common.forbidden'
              : 'common.notFound',
  });
}
/**
 * Stable UUIDv4-shaped operation key for automatic recognition, so a retried finalization
 * replays the same durable stock operation instead of creating a second one.
 */
export function autoReceiptOperationKey(recordId: string): string {
  return stableOperationKey('auto-receipt-stock', recordId);
}
export function receiptStockKey(
  record: string,
  actor: string,
  input: ReceiptStockInput,
) {
  const uuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (
    ![
      record,
      actor,
      input.operationKey,
      input.binId,
      ...(input.quarantineBinId ? [input.quarantineBinId] : []),
    ].every((v) => typeof v === 'string' && uuid.test(v)) ||
    !Number.isInteger(input.expectedVersion) ||
    input.expectedVersion < 1 ||
    input.expectedVersion >= 2147483647 ||
    input.quarantineBinId?.toLowerCase() === input.binId.toLowerCase()
  )
    throw receiptStockError(
      'INVALID',
      'Select distinct receiving/quarantine locations and the current receipt revision.',
    );
  return `receipt-stock:${record.toLowerCase()}:${actor.toLowerCase()}:${input.operationKey.toLowerCase()}`;
}
