import type { Prisma } from '@prisma/client';
import { ApplicationError } from '../errors';

export interface OperationsActor {
  readonly actorScope: 'PLATFORM';
  readonly platformUserId: string;
  readonly warehouseId?: string;
  readonly tenantId?: string;
  readonly action: 'exception.update';
}
export interface OperationsRecoveryTarget {
  readonly id: string;
  readonly tenantId: string | null;
  readonly warehouseId: string | null;
  readonly aggregateType: string;
  readonly aggregateId: string;
  readonly orderId: string | null;
  readonly reasonCode: string;
}
export type OperationsRetryJob =
  | {
      readonly kind: 'NORMALIZE' | 'ALLOCATE';
      readonly tenantId: string;
      readonly orderId: string;
    }
  | {
      readonly kind: 'DISPATCH';
      readonly tenantId: string;
      readonly packageId: string;
    }
  | { readonly kind: 'PICK_WAVE'; readonly requestId: string };

export abstract class OperationsRecoveryPort {
  abstract recover(
    tx: Prisma.TransactionClient,
    actor: OperationsActor,
    target: OperationsRecoveryTarget,
  ): Promise<OperationsRetryJob>;
}

/** Validates the private domain gateway contract; never exposes raw DB errors. */
export function operationsRecoveryResult(value: unknown): OperationsRetryJob {
  const data =
    typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const { error, kind, tenantId, orderId, packageId, requestId } = data;
  if (typeof error === 'string' && /^[A-Z_]{1,60}$/.test(error))
    throw new ApplicationError({
      category: error === 'FORBIDDEN' ? 'AUTHORIZATION' : 'CONFLICT',
      code: `OPERATIONS.${error}`,
      message:
        'The source cannot be retried in its current business state. Refresh and investigate its evidence.',
    });
  const validId = (input: unknown): input is string =>
    typeof input === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      input,
    );
  if (
    (kind === 'NORMALIZE' || kind === 'ALLOCATE') &&
    validId(tenantId) &&
    validId(orderId)
  )
    return { kind, tenantId, orderId };
  if (kind === 'DISPATCH' && validId(tenantId) && validId(packageId))
    return {
      kind: 'DISPATCH',
      tenantId,
      packageId,
    };
  if (kind === 'PICK_WAVE' && validId(requestId))
    return { kind: 'PICK_WAVE', requestId };
  throw new ApplicationError({
    category: 'DEPENDENCY_RESPONSE',
    code: 'OPERATIONS.INVALID_RECOVERY_RESULT',
    message: 'The recovery owner returned an invalid result.',
  });
}
