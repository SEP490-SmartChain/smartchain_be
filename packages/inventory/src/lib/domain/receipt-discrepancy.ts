import { createHash } from 'node:crypto';
import { ApplicationError } from '@smartchain/shared';

export const DISCREPANCY_TYPES = [
  'SHORT',
  'OVER',
  'DAMAGED',
  'SHORT_SHELF_LIFE',
  'OTHER',
] as const;
export interface ReceiptDiscrepancyInput {
  readonly operationKey: string;
  readonly expectedVersion: number;
  readonly inboundLineId: string;
  readonly receivingRecordId?: string;
  readonly discrepancyType: (typeof DISCREPANCY_TYPES)[number];
  readonly reason: string;
}
export function discrepancyError(
  kind: 'INVALID' | 'NOT_FOUND' | 'FORBIDDEN' | 'CONFLICT',
  message: string,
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
    code: `INBOUND.DISCREPANCY_${kind}`,
    message,
    messageKey:
      kind === 'INVALID'
        ? 'inbound.discrepancyInvalid'
        : kind === 'CONFLICT'
          ? 'inbound.discrepancyConflict'
          : kind === 'NOT_FOUND'
            ? 'common.notFound'
            : 'common.forbidden',
  });
}
/** Quantities and photo references are derived from immutable count/QC, never the command. */
export function discrepancyPayload(
  asnId: string,
  input: ReceiptDiscrepancyInput,
) {
  const uuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const quantity = ['SHORT', 'OVER'].includes(input.discrepancyType);
  if (
    ![asnId, input.operationKey, input.inboundLineId].every(
      (v) => typeof v === 'string' && uuid.test(v),
    ) ||
    !Number.isInteger(input.expectedVersion) ||
    input.expectedVersion < 1 ||
    input.expectedVersion >= 2147483647 ||
    !DISCREPANCY_TYPES.includes(input.discrepancyType) ||
    (quantity
      ? input.receivingRecordId !== undefined
      : !input.receivingRecordId || !uuid.test(input.receivingRecordId)) ||
    typeof input.reason !== 'string' ||
    !input.reason.trim() ||
    input.reason.trim().length > 1000 ||
    [...input.reason].some(
      (c) =>
        c.charCodeAt(0) === 127 ||
        (c.charCodeAt(0) < 32 && ![9, 10, 13].includes(c.charCodeAt(0))),
    )
  )
    throw discrepancyError(
      'INVALID',
      'Select a physical discrepancy and explain it.',
    );
  const normalized = {
    asnId: asnId.toLowerCase(),
    inboundLineId: input.inboundLineId.toLowerCase(),
    receivingRecordId: input.receivingRecordId?.toLowerCase() ?? null,
    discrepancyType: input.discrepancyType,
    reason: input.reason.trim(),
  };
  return {
    ...normalized,
    hash: createHash('sha256').update(JSON.stringify(normalized)).digest('hex'),
  };
}
