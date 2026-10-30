import type { Prisma } from '@prisma/client';
import type {
  OperationsActor,
  OperationsRecoveryTarget,
  OperationsRetryJob,
} from './operations-recovery.port';

export interface OperationsAddressCorrection {
  readonly expectedOrderVersion: number;
  readonly recipientAddress: string;
  readonly toProvinceCode: string;
  readonly toWardCode: string;
}
export interface OperationsCorrectionSource {
  readonly exceptionVersion: number;
  readonly orderVersion: number;
  readonly recipientAddress: string;
  readonly toProvinceCode: string;
  readonly toWardCode: string;
}
export interface OperationsCorrectionLocation {
  readonly code: string;
  readonly name: string;
  readonly type: 'PROVINCE' | 'WARD';
  readonly parentCode: string | null;
}
export interface OperationsCorrectionPrepared {
  readonly job: OperationsRetryJob;
  readonly evidence: Prisma.InputJsonObject;
}
/** UC-114: address dictionary access stays outside database transactions. */
export abstract class OperationsCorrectionPort {
  abstract validate(input: OperationsAddressCorrection): Promise<void>;
  abstract locations(): Promise<readonly OperationsCorrectionLocation[]>;
  abstract read(
    tx: Prisma.TransactionClient,
    actor: OperationsActor,
    target: OperationsRecoveryTarget,
  ): Promise<OperationsCorrectionSource>;
  abstract apply(
    tx: Prisma.TransactionClient,
    actor: OperationsActor,
    target: OperationsRecoveryTarget,
    input: OperationsAddressCorrection,
    operationId: string,
  ): Promise<OperationsCorrectionPrepared>;
}
