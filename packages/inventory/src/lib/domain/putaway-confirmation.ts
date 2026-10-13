import { createHash } from 'node:crypto';
import { ApplicationError } from '@smartchain/shared';
export interface PutawayAssignmentInput {
  readonly operationKey: string;
  readonly expectedVersion: number;
  readonly assigneeId: string;
}
export interface PutawayConfirmationInput {
  readonly operationKey: string;
  readonly expectedVersion: number;
  readonly fromBinScan: string;
  readonly toBinScan: string;
  readonly skuScan: string;
  readonly lotScan: string;
  readonly qty: number;
}
export function putawayError(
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
    code: `INBOUND.PUTAWAY_${kind}`,
    message,
    messageKey:
      kind === 'NOT_FOUND'
        ? 'common.notFound'
        : kind === 'FORBIDDEN'
          ? 'common.forbidden'
          : 'inbound.putawayConflict',
  });
}
export function putawayCommand(
  task: string,
  actor: string,
  input: PutawayAssignmentInput | PutawayConfirmationInput,
  kind: 'ASSIGN' | 'CONFIRM',
) {
  const uuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (
    ![
      task,
      actor,
      input.operationKey,
      ...('assigneeId' in input ? [input.assigneeId] : []),
    ].every((v) => typeof v === 'string' && uuid.test(v)) ||
    !Number.isInteger(input.expectedVersion) ||
    input.expectedVersion < 1 ||
    input.expectedVersion >= 2147483647
  )
    throw putawayError(
      'INVALID',
      'Use the current task revision and a stable operation UUID.',
    );
  const payload =
    'assigneeId' in input
      ? {
          assigneeId: input.assigneeId.toLowerCase(),
          expectedVersion: input.expectedVersion,
        }
      : {
          expectedVersion: input.expectedVersion,
          fromBinScan: input.fromBinScan,
          toBinScan: input.toBinScan,
          skuScan: input.skuScan,
          lotScan: input.lotScan,
          qty: input.qty,
        };
  if (
    !('assigneeId' in input) &&
    (![input.fromBinScan, input.toBinScan, input.skuScan, input.lotScan].every(
      (v) =>
        typeof v === 'string' &&
        v.trim() === v &&
        v.length > 0 &&
        v.length <= 128,
    ) ||
      !Number.isInteger(input.qty) ||
      input.qty < 1 ||
      input.qty >= 2147483647)
  )
    throw putawayError(
      'INVALID',
      'Scan both bins, SKU and lot and confirm a positive whole task quantity.',
    );
  if ((kind === 'ASSIGN') !== 'assigneeId' in input)
    throw putawayError('INVALID', 'Invalid putaway command.');
  return {
    key: `putaway-${kind.toLowerCase()}:${task.toLowerCase()}:${actor.toLowerCase()}:${input.operationKey.toLowerCase()}`,
    hash: createHash('sha256').update(JSON.stringify(payload)).digest('hex'),
  };
}
