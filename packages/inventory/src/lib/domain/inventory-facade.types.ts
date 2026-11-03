import type { Prisma } from '@prisma/client';

import type { OrcaRlsContext } from '@orca/db';

export interface InventoryOperation {
  readonly tenantId: string;
  readonly warehouseId: string;
  /** Durable business reference: retries must preserve this key and the payload. */
  readonly operationKey: string;
}
export interface ReceiveStockCommand extends InventoryOperation {
  readonly receivingRecordId: string;
  readonly binId: string;
  readonly quarantineBinId?: string;
}
export interface MoveStockCommand extends InventoryOperation {
  readonly stockId: string;
  readonly toBinId: string;
  readonly qty: number;
  readonly putawayTaskId?: string;
}
export interface AdjustStockCommand extends InventoryOperation {
  readonly stockId: string;
  readonly cycleCountLineId: string;
}
export interface ReserveFefoCommand extends InventoryOperation {
  /** P4 worker only: renew the exact unassigned hold already released by TTL. */
  readonly expiredReservationId?: string;
  /** UC-79: must match the persisted WITHDRAWAL parent, never a caller-chosen override. */
  readonly requestedLotId?: string;
  /** UC-84 only: authorized Manager replaces the unpicked remainder of this hold. */
  readonly replacementReservationId?: string;
  readonly substitutionApprovalRef?: string;
  readonly fulfillmentOrderId: string;
  readonly fulfillmentItemId: string;
  readonly productId: string;
  readonly qty: number;
}
export interface ConsumeStockCommand extends InventoryOperation {
  readonly reservationId: string;
  readonly pickConfirmationId: string;
}
export interface ReleaseStockCommand extends InventoryOperation {
  readonly reservationId: string;
  readonly reason: 'CANCEL' | 'EXPIRED';
}
export interface StockEffect {
  readonly stockId: string;
  readonly onHandQty: number;
  readonly reservedQty: number;
}
export interface ReservedLot extends StockEffect {
  readonly reservationId: string;
  readonly fulfillmentItemLotId: string;
  readonly lotId: string;
  readonly binId: string;
  readonly qty: number;
  readonly expiresAt: Date | null;
}

/** A caller-owned transaction must already carry the same authenticated ORCA context.
 * P2/P4 may share it across all lines so insufficient stock rolls back the whole plan.
 * These are internal APIs; transport must authorize the initiating business action.
 */
export abstract class InventoryFacade {
  abstract transaction<T>(
    context: OrcaRlsContext,
    work: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T>;
  abstract receive(
    command: ReceiveStockCommand,
    context: OrcaRlsContext,
    tx?: Prisma.TransactionClient,
  ): Promise<readonly StockEffect[]>;
  abstract move(
    command: MoveStockCommand,
    context: OrcaRlsContext,
    tx?: Prisma.TransactionClient,
  ): Promise<readonly StockEffect[]>;
  abstract adjust(
    command: AdjustStockCommand,
    context: OrcaRlsContext,
    tx?: Prisma.TransactionClient,
  ): Promise<readonly StockEffect[]>;
  abstract reserveFefo(
    command: ReserveFefoCommand,
    context: OrcaRlsContext,
    tx?: Prisma.TransactionClient,
  ): Promise<readonly ReservedLot[]>;
  abstract consume(
    command: ConsumeStockCommand,
    context: OrcaRlsContext,
    tx?: Prisma.TransactionClient,
  ): Promise<readonly StockEffect[]>;
  abstract release(
    command: ReleaseStockCommand,
    context: OrcaRlsContext,
    tx?: Prisma.TransactionClient,
  ): Promise<readonly StockEffect[]>;
}
