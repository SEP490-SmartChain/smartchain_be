import { createHash } from 'node:crypto';
import { ApplicationError } from '@orca/shared';
export interface PutawayAssignmentInput {
  readonly operationKey: string;
  readonly expectedVersion: number;
  readonly assigneeId: string;
}
export interface PutawayConfirmationInput {
  readonly operationKey: string;
  readonly expectedVersion: number;
  readonly fromBinScan?: string;
  readonly toBinScan: string;
  readonly skuScan?: string;
  readonly lotScan?: string;
  readonly qty?: number;
  readonly reason?: string;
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
          reason: input.reason,
        };
  if (!('assigneeId' in input)) {
    const scans = [input.fromBinScan, input.skuScan, input.lotScan];
    if (
      !validBinOrItemCode(input.toBinScan) ||
      (scans.some((scan) => scan !== undefined) &&
        !scans.every(validBinOrItemCode)) ||
      (input.qty !== undefined &&
        (!Number.isInteger(input.qty) ||
          input.qty < 1 ||
          input.qty >= 2147483647)) ||
      (input.reason !== undefined &&
        (typeof input.reason !== 'string' ||
          input.reason.trim() !== input.reason ||
          input.reason.length < 3 ||
          input.reason.length > 500))
    )
      throw putawayError(
        'INVALID',
        'Provide a storage bin scan, a valid quantity and any complete set of source, SKU and lot scans.',
      );
  }
  if ((kind === 'ASSIGN') !== 'assigneeId' in input)
    throw putawayError('INVALID', 'Invalid putaway command.');
  return {
    key: `putaway-${kind.toLowerCase()}:${task.toLowerCase()}:${actor.toLowerCase()}:${input.operationKey.toLowerCase()}`,
    hash: createHash('sha256').update(JSON.stringify(payload)).digest('hex'),
  };
}

function validBinOrItemCode(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim() === value &&
    value.length > 0 &&
    value.length <= 128
  );
}
