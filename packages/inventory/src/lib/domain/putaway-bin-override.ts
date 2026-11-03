import { createHash } from 'node:crypto';

import { putawayError } from './putaway-confirmation';

export interface PutawayBinOverrideInput {
  readonly operationKey: string;
  readonly expectedVersion: number;
  readonly toBinId: string;
  readonly reason: string;
}

export function putawayBinOverrideCommand(
  taskId: string,
  actorId: string,
  input: PutawayBinOverrideInput,
): { key: string; hash: string } {
  const uuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (
    ![taskId, actorId, input.operationKey, input.toBinId].every(
      (value) => typeof value === 'string' && uuid.test(value),
    ) ||
    !Number.isInteger(input.expectedVersion) ||
    input.expectedVersion < 1 ||
    input.expectedVersion >= 2147483647 ||
    typeof input.reason !== 'string' ||
    input.reason !== input.reason.trim() ||
    input.reason.length < 3 ||
    input.reason.length > 500
  ) {
    throw putawayError(
      'INVALID',
      'Use a current task revision, a storage bin and a trimmed 3–500 character reason.',
    );
  }
  return {
    key: `putaway-override:${taskId.toLowerCase()}:${actorId.toLowerCase()}:${input.operationKey.toLowerCase()}`,
    hash: createHash('sha256')
      .update(
        JSON.stringify({
          expectedVersion: input.expectedVersion,
          toBinId: input.toBinId.toLowerCase(),
          reason: input.reason,
        }),
      )
      .digest('hex'),
  };
}
