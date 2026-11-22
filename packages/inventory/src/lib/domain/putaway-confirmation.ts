import { createHash } from 'node:crypto';
import { ApplicationError } from '@orca/shared';
export interface PutawayAssignmentInput {
  readonly operationKey: string;
  readonly expectedVersion: number;
  readonly assigneeId: string;
}
/** Why Staff placed goods in a bin other than the suggested one. */
export const PUTAWAY_OVERRIDE_REASONS = [
  'BIN_FULL',
  'BIN_DAMAGED',
  'OTHER',
] as const;
export type PutawayOverrideReason = (typeof PUTAWAY_OVERRIDE_REASONS)[number];
export interface PutawayConfirmationInput {
  readonly operationKey: string;
  readonly expectedVersion: number;
  readonly fromBinScan?: string;
  readonly toBinScan: string;
  readonly skuScan?: string;
  readonly lotScan?: string;
  /** Units actually placed; defaults to the task quantity. Fewer units close the task partially. */
  readonly qty?: number;
  /** Required when the scanned bin differs from the suggested destination. */
  readonly overrideReason?: PutawayOverrideReason;
  readonly overrideNote?: string;
}
/** Stored bin-decision reason; OTHER needs a 3–300 character trimmed note. */
export function putawayOverrideReasonText(
  reason: PutawayOverrideReason,
  note: string | undefined,
): string {
  if (
    !PUTAWAY_OVERRIDE_REASONS.includes(reason) ||
    (note !== undefined &&
      (note !== note.trim() || note.length < 3 || note.length > 300)) ||
    (reason === 'OTHER' && note === undefined)
  )
    throw putawayError(
      'INVALID',
      'Choose why the bin changed; Other needs a short trimmed note.',
    );
  return note === undefined ? reason : `${reason}: ${note}`;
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
          overrideReason: input.overrideReason,
          overrideNote: input.overrideNote,
        };
  if (!('assigneeId' in input)) {
    const scans = [input.fromBinScan, input.skuScan, input.lotScan];
    const hasFullScan = scans.some((scan) => scan !== undefined);
    if (
      !validBinOrItemCode(input.toBinScan) ||
      (hasFullScan &&
        (!scans.every(validBinOrItemCode) || input.qty === undefined)) ||
      (input.qty !== undefined &&
        (!Number.isInteger(input.qty) ||
          input.qty < 1 ||
          input.qty >= 2147483647))
    )
      throw putawayError(
        'INVALID',
        'Confirm the storage bin and a placed quantity within the task, or provide the complete set of scans.',
      );
    if (input.overrideReason !== undefined)
      putawayOverrideReasonText(input.overrideReason, input.overrideNote);
    else if (input.overrideNote !== undefined)
      throw putawayError('INVALID', 'A note needs a bin change reason.');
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
