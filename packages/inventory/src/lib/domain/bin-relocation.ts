import { createHash } from 'node:crypto';
import { ApplicationError } from '@smartchain/shared';
export interface BinRelocationInput {
  readonly operationKey: string;
  readonly expectedVersion: number;
  readonly toBinId: string;
  readonly fromBinScan: string;
  readonly toBinScan: string;
  readonly skuScan: string;
  readonly lotScan: string;
  readonly qty: number;
  readonly reason: string;
}
export function relocationError(
  kind: 'INVALID' | 'FORBIDDEN' | 'NOT_FOUND' | 'CONFLICT',
  message: string,
) {
  return new ApplicationError({
    category:
      kind === 'INVALID'
        ? 'VALIDATION'
        : kind === 'FORBIDDEN'
          ? 'AUTHORIZATION'
          : kind,
    code: `INBOUND.RELOCATION_${kind}`,
    message,
    messageKey:
      kind === 'FORBIDDEN'
        ? 'common.forbidden'
        : kind === 'NOT_FOUND'
          ? 'common.notFound'
          : 'inbound.relocationConflict',
  });
}
export function relocationCommand(
  stock: string,
  actor: string,
  input: BinRelocationInput,
) {
  const uuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (
    ![stock, actor, input.operationKey, input.toBinId].every(
      (v) => typeof v === 'string' && uuid.test(v),
    ) ||
    ![input.qty, input.expectedVersion].every(
      (v) => Number.isInteger(v) && v > 0 && v < 2147483647,
    ) ||
    ![input.fromBinScan, input.toBinScan, input.skuScan, input.lotScan].every(
      (v) =>
        typeof v === 'string' &&
        v.length > 0 &&
        v.length <= 128 &&
        v.trim() === v,
    ) ||
    typeof input.reason !== 'string' ||
    input.reason.trim() !== input.reason ||
    input.reason.length < 3 ||
    input.reason.length > 500
  )
    throw relocationError(
      'INVALID',
      'Scan source/destination, SKU and lot; enter current stock version, observed quantity and a reason.',
    );
  const { operationKey } = input;
  return {
    key: `relocate:${stock.toLowerCase()}:${actor.toLowerCase()}:${operationKey.toLowerCase()}`,
    hash: createHash('sha256')
      .update(
        JSON.stringify([
          input.expectedVersion,
          input.toBinId.toLowerCase(),
          input.fromBinScan,
          input.toBinScan,
          input.skuScan,
          input.lotScan,
          input.qty,
          input.reason,
        ]),
      )
      .digest('hex'),
  };
}
