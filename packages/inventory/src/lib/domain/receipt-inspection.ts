import { createHash } from 'node:crypto';
import { ApplicationError } from '@smartchain/shared';

export const QC_REASONS = [
  'NONE',
  'DAMAGED',
  'SHORT_SHELF_LIFE',
  'OTHER',
] as const;
export interface ReceiptInspectionInput {
  readonly operationKey: string;
  readonly expectedVersion: number;
  readonly acceptedQty: number;
  readonly quarantinedQty: number;
  readonly rejectedQty: number;
  readonly reasonCode: (typeof QC_REASONS)[number];
  readonly reason: string;
  readonly photoIds: readonly string[];
}
export function inspectionError(
  kind: 'INVALID' | 'NOT_FOUND' | 'FORBIDDEN' | 'CONFLICT',
  message: string,
): ApplicationError {
  return new ApplicationError({
    category:
      kind === 'INVALID'
        ? 'VALIDATION'
        : kind === 'NOT_FOUND'
          ? 'NOT_FOUND'
          : kind === 'FORBIDDEN'
            ? 'AUTHORIZATION'
            : 'CONFLICT',
    code: `INBOUND.QC_${kind}`,
    message,
    messageKey:
      kind === 'INVALID'
        ? 'inbound.qcInvalid'
        : kind === 'CONFLICT'
          ? 'inbound.qcConflict'
          : kind === 'NOT_FOUND'
            ? 'common.notFound'
            : 'common.forbidden',
  });
}
/** Receipt revisions do not change the identity of an uncertain retry. */
export function inspectionPayload(
  asnId: string,
  recordId: string,
  input: ReceiptInspectionInput,
) {
  const uuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (
    ![asnId, recordId, input.operationKey].every((value) => uuid.test(value)) ||
    !Number.isInteger(input.expectedVersion) ||
    input.expectedVersion < 1 ||
    input.expectedVersion >= 2147483647 ||
    ![input.acceptedQty, input.quarantinedQty, input.rejectedQty].every(
      (value) => Number.isInteger(value) && value >= 0 && value <= 1000000,
    ) ||
    !QC_REASONS.includes(input.reasonCode) ||
    typeof input.reason !== 'string' ||
    input.reason.trim().length > 1000 ||
    [...input.reason].some((character) => {
      const code = character.charCodeAt(0);
      return code === 127 || (code < 32 && ![9, 10, 13].includes(code));
    }) ||
    !Array.isArray(input.photoIds) ||
    input.photoIds.length > 10 ||
    !input.photoIds.every(
      (value) => typeof value === 'string' && uuid.test(value),
    ) ||
    new Set(input.photoIds.map((value) => value.toLowerCase())).size !==
      input.photoIds.length
  ) {
    throw inspectionError(
      'INVALID',
      'Enter valid QC quantities, a receipt revision, reason and confirmed photo references.',
    );
  }
  const reason = input.reason.trim();
  const exceptional = input.quarantinedQty + input.rejectedQty > 0;
  if (
    (exceptional && (input.reasonCode === 'NONE' || !reason)) ||
    (!exceptional && input.reasonCode !== 'NONE') ||
    (input.reasonCode === 'DAMAGED' && !input.photoIds.length)
  ) {
    throw inspectionError(
      'INVALID',
      'Explain quarantined or rejected units; damage requires a confirmed receipt photo.',
    );
  }
  const normalized = {
    asnId: asnId.toLowerCase(),
    recordId: recordId.toLowerCase(),
    acceptedQty: input.acceptedQty,
    quarantinedQty: input.quarantinedQty,
    rejectedQty: input.rejectedQty,
    reasonCode: input.reasonCode,
    reason,
    photoIds: input.photoIds.map((value) => value.toLowerCase()).sort(),
  };
  return {
    ...normalized,
    hash: createHash('sha256').update(JSON.stringify(normalized)).digest('hex'),
  };
}
export function validateInspectionDisposition(
  receivedQty: number,
  input: ReceiptInspectionInput,
  requiresQuarantine: boolean,
) {
  if (
    input.acceptedQty + input.quarantinedQty + input.rejectedQty !==
      receivedQty ||
    receivedQty <= 0
  )
    throw inspectionError(
      'INVALID',
      'QC classification must equal the physical quantity of this lot.',
    );
  if (requiresQuarantine && input.acceptedQty > 0)
    throw inspectionError(
      'INVALID',
      'This lot is ineligible for acceptance; classify it as quarantined or rejected.',
    );
}
