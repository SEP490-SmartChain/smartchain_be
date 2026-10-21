import { createHash } from 'node:crypto';

import { ApplicationError } from '@orca/shared';

export interface ReceiptCartonInput {
  readonly operationKey: string;
  readonly expectedVersion: number;
  readonly actualCartonCount: number;
  readonly reason: string;
}

export function cartonError(
  kind: 'INVALID' | 'NOT_FOUND' | 'FORBIDDEN' | 'CONFLICT',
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
    code: `INBOUND.CARTONS_${kind}`,
    message:
      kind === 'INVALID'
        ? 'Enter the actual whole carton count and a reason.'
        : kind === 'FORBIDDEN'
          ? 'Current assigned warehouse review access is required.'
          : kind === 'NOT_FOUND'
            ? 'The receipt is outside this assigned warehouse.'
            : 'Reload the approved receipt; preserve the original confirmation after an uncertain response.',
    messageKey:
      kind === 'INVALID'
        ? 'inbound.cartonsInvalid'
        : kind === 'CONFLICT'
          ? 'inbound.cartonsConflict'
          : kind === 'FORBIDDEN'
            ? 'common.forbidden'
            : 'common.notFound',
  });
}

export function cartonPayload(
  asnId: string,
  input: ReceiptCartonInput,
): { reason: string; hash: string } {
  const uuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (
    ![asnId, input.operationKey].every(
      (id) => typeof id === 'string' && uuid.test(id),
    ) ||
    !Number.isInteger(input.expectedVersion) ||
    input.expectedVersion < 1 ||
    input.expectedVersion >= 2147483647 ||
    !Number.isInteger(input.actualCartonCount) ||
    input.actualCartonCount < 0 ||
    input.actualCartonCount > 1000000 ||
    typeof input.reason !== 'string' ||
    input.reason.trim().length < 3 ||
    input.reason.trim().length > 1000 ||
    [...input.reason].some(
      (c) =>
        c.charCodeAt(0) === 127 ||
        (c.charCodeAt(0) < 32 && ![9, 10, 13].includes(c.charCodeAt(0))),
    )
  )
    throw cartonError('INVALID');
  const reason = input.reason.trim();
  return {
    reason,
    hash: createHash('sha256')
      .update(
        JSON.stringify({
          asnId: asnId.toLowerCase(),
          actualCartonCount: input.actualCartonCount,
          reason,
        }),
      )
      .digest('hex'),
  };
}
