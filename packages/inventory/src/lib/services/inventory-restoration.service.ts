import { Injectable } from '@nestjs/common';
import type { Prisma, StockState } from '@prisma/client';
import { PrismaService, type OrcaRlsContext } from '@orca/db';
import { InventoryClock } from '../adapters/inventory-clock';
import { PrismaInventoryFacade } from './prisma-inventory-facade';
import type { InventoryOperation } from '../domain/inventory-facade.types';
import { assertWorkflowVersion } from '../domain/workflow-command';
import { inventoryError } from '../domain/inventory-operation.errors';

export interface PutbackSource {
  tenantId: string;
  lineId: string;
  stockId: string;
  lotId: string;
  productId: string;
  binId: string;
  qty: number;
}
/** Physical mutations share InventoryFacade's lock, ledger and durable effect boundary. */
@Injectable()
export class InventoryRestorationService extends PrismaInventoryFacade {
  constructor(db: PrismaService, clock: InventoryClock) {
    super(db, clock);
  }
  async putback(
    command: InventoryOperation & { taskId: string; expectedVersion: number },
    context: OrcaRlsContext,
    tx: Prisma.TransactionClient,
  ) {
    return this.operation('putback', command, context, tx, async (client) => {
      let task = await client.putawayTask.findFirstOrThrow({
        where: {
          id: command.taskId,
          taskKind: 'PUTBACK',
          tenantId: command.tenantId,
          warehouseId: command.warehouseId,
        },
      });
      if (
        task.status !== 'ASSIGNED' ||
        task.confirmedQty !== 0 ||
        !task.pickConfirmationId ||
        task.assignedToPlatformUserId !== context.platformUserId
      )
        throw inventoryError(
          'INVALID_SOURCE',
          'Assigned unconfirmed putback required.',
        );
      const [source] = await client.$queryRaw<
        PutbackSource[]
      >`SELECT * FROM public.orca_putback_source(${task.pickConfirmationId}::uuid,${command.warehouseId}::uuid)`;
      if (!source || source.tenantId !== command.tenantId)
        throw inventoryError(
          'INVALID_SOURCE',
          'Cancelled picked source is no longer eligible.',
        );
      await client.$queryRaw`SELECT id FROM putaway_tasks WHERE id=${command.taskId}::uuid FOR UPDATE`;
      task = await client.putawayTask.findFirstOrThrow({
        where: {
          id: command.taskId,
          taskKind: 'PUTBACK',
          tenantId: command.tenantId,
          warehouseId: command.warehouseId,
        },
      });
      assertWorkflowVersion(task.version, command.expectedVersion);
      if (
        task.status !== 'ASSIGNED' ||
        task.confirmedQty !== 0 ||
        task.assignedToPlatformUserId !== context.platformUserId
      )
        throw inventoryError(
          'INVALID_SOURCE',
          'Putback assignment changed; reload.',
        );
      await client.$queryRaw`SELECT id FROM product_lots WHERE id=${source.lotId}::uuid AND tenant_id=${source.tenantId}::uuid FOR SHARE`;
      const pending = await client.putawayTask.aggregate({
        where: {
          pickConfirmationId: task.pickConfirmationId,
          taskKind: 'PUTBACK',
          status: { not: 'CANCELLED' },
        },
        _sum: { qty: true },
      });
      if ((pending._sum.qty ?? 0) > source.qty)
        throw inventoryError(
          'INVALID_QUANTITY',
          'Putback exceeds confirmed picking evidence.',
        );
      const lot = await client.productLot.findFirstOrThrow({
        where: { id: source.lotId, tenantId: source.tenantId },
      });
      const [bin] = await this.lockBins(client, command.warehouseId, [
        task.toBinId,
      ]);
      const original = await client.inventoryStock.findFirstOrThrow({
        where: { id: source.stockId, tenantId: source.tenantId },
      });
      const [date] = await client.$queryRaw<
        { today: Date }[]
      >`SELECT (transaction_timestamp() AT TIME ZONE w.time_zone)::date AS today FROM warehouses w WHERE w.id=${command.warehouseId}::uuid`;
      const blocked =
        !['SELLABLE', 'NEAR_EXPIRY'].includes(lot.status) ||
        (lot.expiresOn !== null && (!date || lot.expiresOn <= date.today));
      const state: StockState = blocked ? 'QUARANTINE' : 'SELLABLE';
      if (!bin || bin.zoneType !== (blocked ? 'QUARANTINE' : 'STORAGE'))
        throw inventoryError(
          'INVALID_DESTINATION',
          'Current lot eligibility requires the matching storage or quarantine zone.',
        );
      const target = await this.position(
        client,
        command,
        source.productId,
        source.lotId,
        task.toBinId,
        state,
        original.unitWeightG,
        original.unitVolumeM3,
      );
      await client.putawayTask.update({
        where: { id: task.id },
        data: {
          status: 'COMPLETED',
          confirmedQty: task.qty,
          version: { increment: 1 },
        },
      });
      await this.assertBinSpace(
        client,
        task.warehouseId,
        task.toBinId,
        task.qty,
        target.unitWeightG,
        target.unitVolumeM3,
      );
      const after = await client.inventoryStock.update({
        where: { id: target.id },
        data: { onHandQty: { increment: task.qty }, version: { increment: 1 } },
      });
      const updated =
        await client.$executeRaw`UPDATE fulfillment_item_lots SET returned_qty=returned_qty+${task.qty},version=version+1 WHERE id=${source.lineId}::uuid AND tenant_id=${source.tenantId}::uuid AND returned_qty+${task.qty}<=picked_qty`;
      if (updated !== 1)
        throw inventoryError(
          'INVALID_QUANTITY',
          'Returned quantity exceeds picked provenance.',
        );
      await this.ledger(
        client,
        command,
        context,
        after,
        'PUTBACK',
        task.qty,
        0,
        'putaway_task',
        task.id,
        'restore',
      );
      return [
        {
          stockId: after.id,
          onHandQty: after.onHandQty,
          reservedQty: after.reservedQty,
        },
      ];
    });
  }
  async dispose(
    command: InventoryOperation & { requestId: string },
    context: OrcaRlsContext,
    tx: Prisma.TransactionClient,
  ) {
    return this.operation('dispose', command, context, tx, async (client) => {
      const request = await client.stockDispositionRequest.findFirstOrThrow({
        where: {
          id: command.requestId,
          tenantId: command.tenantId,
          warehouseId: command.warehouseId,
        },
      });
      if (
        request.status !== 'APPROVED' ||
        !request.stockId ||
        !request.approvedByPlatformUserId ||
        request.executedQty !== 0
      )
        throw inventoryError(
          'APPROVAL_REQUIRED',
          'Unexecuted approved disposal required.',
        );
      const stock = await client.inventoryStock.findFirstOrThrow({
        where: {
          id: request.stockId,
          tenantId: command.tenantId,
          warehouseId: command.warehouseId,
        },
      });
      if (!stock.binId)
        throw inventoryError('INVALID_SOURCE', 'Mapped lot stock required.');
      await this.lockBins(client, command.warehouseId, [stock.binId]);
      const changed = await client.inventoryStock.updateMany({
        where: {
          id: stock.id,
          version: stock.version,
          availableQty: { gte: request.requestedQty },
        },
        data: {
          onHandQty: { decrement: request.requestedQty },
          version: { increment: 1 },
        },
      });
      if (changed.count !== 1)
        throw inventoryError(
          'INSUFFICIENT_STOCK',
          'Unreserved physical stock changed; reload.',
        );
      const after = await client.inventoryStock.findUniqueOrThrow({
        where: { id: stock.id },
      });
      await this.ledger(
        client,
        command,
        context,
        after,
        'DISPOSE',
        -request.requestedQty,
        0,
        'stock_disposition',
        request.id,
        'dispose',
      );
      return [
        {
          stockId: after.id,
          onHandQty: after.onHandQty,
          reservedQty: after.reservedQty,
        },
      ];
    });
  }
}
