import { createHash } from 'node:crypto';
import { ApplicationError } from '@smartchain/shared';

export const RECEIPT_REVIEW_DECISIONS = ['APPROVE', 'RETURN'] as const;
export interface ReceiptReviewInput {
  readonly operationKey: string;
  readonly expectedVersion: number;
  readonly decision: (typeof RECEIPT_REVIEW_DECISIONS)[number];
  readonly reason: string;
  readonly inspectionIds: readonly string[];
  readonly discrepancyIds: readonly string[];
}
export function reviewError(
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
    code: `INBOUND.REVIEW_${kind}`,
    message,
    messageKey:
      kind === 'INVALID'
        ? 'inbound.reviewInvalid'
        : kind === 'CONFLICT'
          ? 'inbound.reviewConflict'
          : kind === 'NOT_FOUND'
            ? 'common.notFound'
            : 'common.forbidden',
  });
}
export function reviewPayload(asnId: string, input: ReceiptReviewInput) {
  const uuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const validIds = (ids: readonly string[], max: number) =>
    Array.isArray(ids) &&
    ids.length <= max &&
    ids.every((id) => typeof id === 'string' && uuid.test(id)) &&
    new Set(ids.map((id) => id.toLowerCase())).size === ids.length;
  if (
    ![asnId, input.operationKey].every(
      (id) => typeof id === 'string' && uuid.test(id),
    ) ||
    !Number.isInteger(input.expectedVersion) ||
    input.expectedVersion < 1 ||
    input.expectedVersion >= 2147483647 ||
    !RECEIPT_REVIEW_DECISIONS.includes(input.decision) ||
    typeof input.reason !== 'string' ||
    !input.reason.trim() ||
    input.reason.trim().length > 1000 ||
    [...input.reason].some(
      (c) =>
        c.charCodeAt(0) === 127 ||
        (c.charCodeAt(0) < 32 && ![9, 10, 13].includes(c.charCodeAt(0))),
    ) ||
    !validIds(input.inspectionIds, 5000) ||
    !validIds(input.discrepancyIds, 5100)
  )
    throw reviewError(
      'INVALID',
      'Select the current receipt evidence and explain the Manager decision.',
    );
  const normalized = {
    asnId: asnId.toLowerCase(),
    decision: input.decision,
    reason: input.reason.trim(),
    inspectionIds: input.inspectionIds.map((id) => id.toLowerCase()).sort(),
    discrepancyIds: input.discrepancyIds.map((id) => id.toLowerCase()).sort(),
  };
  return {
    ...normalized,
    hash: createHash('sha256').update(JSON.stringify(normalized)).digest('hex'),
  };
}
