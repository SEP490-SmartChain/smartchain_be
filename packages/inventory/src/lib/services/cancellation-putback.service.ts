import { Injectable } from '@nestjs/common';

import { PrismaService, type OrcaDatabaseContext } from '@orca/db';

import { InventoryClock } from '../adapters/inventory-clock';
import { inventoryError } from '../domain/inventory-operation.errors';
import { isAllocatable } from '../domain/fefo-plan';
import type { StockEffect } from '../domain/inventory-facade.types';
import type { CancellationPutbackDto } from '../dto/cancellation-putback.dto';
import { PrismaInventoryFacade } from './prisma-inventory-facade';

@Injectable()
export class CancellationPutbackService extends PrismaInventoryFacade {
  constructor(
    db: PrismaService,
    private readonly putbackClock: InventoryClock,
  ) {
    super(db, putbackClock);
  }

  async list(context: OrcaDatabaseContext, cursor?: string, sellerId?: string) {
    return this.db.withOrcaActor(context, async (tx) => {
      await this.authorize(tx, context);
      const tasks = await tx.putawayTask.findMany({
        where: {
          warehouseId: context.warehouseId,
          ...(sellerId ? { tenantId: sellerId } : {}),
          taskKind: 'PUTBACK',
          status: { in: ['OPEN', 'ASSIGNED'] },
          ...(cursor ? { id: { gt: cursor } } : {}),
        },
        select: {
          id: true,
          qty: true,
          version: true,
          lotId: true,
          toBinId: true,
          orcaLot: {
            select: { lotCode: true, orcaProduct: { select: { sku: true } } },
          },
          orcaToBin: { select: { code: true } },
        },
        orderBy: { id: 'asc' },
        take: 101,
      });
      return {
        items: tasks.slice(0, 100).map((t) => ({
          id: t.id,
          qty: t.qty,
          version: t.version,
          lotCode: t.orcaLot.lotCode,
          sku: t.orcaLot.orcaProduct.sku,
          binCode: t.orcaToBin.code,
        })),
        nextCursor: tasks.length > 100 ? (tasks[99]?.id ?? null) : null,
      };
    });
  }

  async confirm(
    context: OrcaDatabaseContext,
    id: string,
    input: CancellationPutbackDto,
  ): Promise<readonly StockEffect[]> {
    if (
      context.actorScope !== 'PLATFORM' ||
      !context.warehouseId ||
      context.action !== 'inventory.update'
    )
      throw inventoryError(
        'FORBIDDEN',
        'Warehouse Staff inventory scope required.',
      );
    return this.transaction(context, async (tx) => {
      await this.authorize(tx, context, true);
      await tx.$queryRaw`SELECT id FROM putaway_tasks WHERE id=${id}::uuid AND warehouse_id=${context.warehouseId}::uuid FOR UPDATE`;
      const task = await tx.putawayTask.findFirst({
        where: { id, warehouseId: context.warehouseId, taskKind: 'PUTBACK' },
        include: {
          orcaPickConfirmation: {
            include: {
              orcaFulfillmentItemLot: {
                include: {
                  orcaFulfillmentItem: {
                    select: { fulfillmentOrder: { select: { status: true } } },
                  },
                },
              },
            },
          },
          orcaSourceStock: {
            include: {
              orcaLot: { include: { orcaProduct: true } },
              warehouse: { select: { timeZone: true } },
            },
          },
        },
      });
      if (!task?.orcaSourceStock || !task.orcaPickConfirmation)
        throw inventoryError(
          'NOT_FOUND',
          'Cancellation putback task not found.',
        );
      const command = {
        tenantId: task.tenantId,
        warehouseId: task.warehouseId,
        operationKey: `putback:${input.operationId}`,
        taskId: id,
        ...input,
      };
      return this.operation('putback', command, context, tx, async (client) => {
        if (
          task.status === 'COMPLETED' ||
          task.version !== input.expectedVersion ||
          task.qty !== input.qty ||
          task.confirmedQty !== 0 ||
          task.orcaPickConfirmation?.qty !== task.qty ||
          task.orcaPickConfirmation.orcaFulfillmentItemLot.orcaFulfillmentItem
            .fulfillmentOrder.status !== 'CANCELLED'
        )
          throw inventoryError(
            'STALE_PUTBACK',
            'Reload the current cancelled pick task.',
          );
        const source = task.orcaSourceStock;
        if (!source?.lotId || !source.orcaLot || !source.binId)
          throw inventoryError(
            'INVALID_SOURCE',
            'Original picked position is required.',
          );
        if (
          source.orcaLot.orcaProduct.sku !== input.sku ||
          source.orcaLot.lotCode !== input.lotCode
        )
          throw inventoryError(
            'SCAN_MISMATCH',
            'Scan the original SKU and lot.',
          );
        const destination = await client.binLocation.findFirst({
          where: {
            warehouseId: task.warehouseId,
            code: input.binCode,
            isActive: true,
          },
          select: { id: true },
        });
        if (!destination)
          throw inventoryError(
            'INVALID_BIN',
            'Scan an active assigned-warehouse bin.',
          );
        const bins = await this.lockBins(client, task.warehouseId, [
          source.binId,
          destination.id,
        ]);
        const targetBin = bins.find((b) => b.id === destination.id);
        await client.$queryRaw`SELECT l.id FROM product_lots l JOIN products p ON p.id=l.product_id AND p.tenant_id=l.tenant_id WHERE l.id=${source.lotId}::uuid AND l.tenant_id=${task.tenantId}::uuid FOR SHARE OF l,p`;
        const currentLot = await client.productLot.findFirst({
          where: { id: source.lotId, tenantId: task.tenantId },
          include: { orcaProduct: true },
        });
        if (!currentLot)
          throw inventoryError(
            'INVALID_SOURCE',
            'Original lot is unavailable.',
          );
        const date = new Intl.DateTimeFormat('en-CA', {
          timeZone: source.warehouse.timeZone,
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        }).format(this.putbackClock.now());
        const eligible = isAllocatable({
          id: source.id,
          lotId: source.lotId,
          binId: source.binId,
          availableQty: input.qty,
          expiresOn: currentLot.expiresOn?.toISOString().slice(0, 10) ?? null,
          firstReceivedAt: currentLot.firstReceivedAt,
          trackExpiry: currentLot.orcaProduct.trackExpiry,
          lotStatus: currentLot.status,
          stockState: 'SELLABLE',
          activePosition: true,
          storageZone: true,
          minOutboundDays: currentLot.orcaProduct.minOutboundDays,
          localDate: date,
        });
        if (
          !targetBin ||
          (eligible
            ? destination.id !== task.toBinId ||
              targetBin.zoneType !== 'STORAGE'
            : targetBin.zoneType !== 'QUARANTINE')
        )
          throw inventoryError(
            'INVALID_BIN',
            eligible
              ? 'Return eligible goods to the planned original bin.'
              : 'Blocked or expired goods require a quarantine bin.',
          );
        const target = await this.position(
          client,
          command,
          source.productId,
          source.lotId,
          destination.id,
          eligible ? 'SELLABLE' : 'QUARANTINE',
          source.unitWeightG,
          source.unitVolumeM3,
        );
        await client.putawayTask.update({
          where: { id },
          data: {
            status: 'COMPLETED',
            confirmedQty: input.qty,
            toBinId: destination.id,
            version: { increment: 1 },
          },
        });
        await this.assertBinSpace(
          client,
          task.warehouseId,
          destination.id,
          input.qty,
          target.unitWeightG,
          target.unitVolumeM3,
        );
        const after = await client.inventoryStock.update({
          where: { id: target.id },
          data: {
            onHandQty: { increment: input.qty },
            version: { increment: 1 },
          },
        });
        await this.ledger(
          client,
          command,
          context,
          after,
          'PUTBACK',
          input.qty,
          0,
          'putaway_task',
          id,
          'physical',
        );
        return [
          {
            stockId: after.id,
            onHandQty: after.onHandQty,
            reservedQty: after.reservedQty,
          },
        ];
      });
    });
  }

  private async authorize(
    tx: Parameters<Parameters<PrismaService['withOrcaActor']>[1]>[0],
    context: OrcaDatabaseContext,
    write = false,
  ): Promise<void> {
    if (context.actorScope !== 'PLATFORM' || !context.warehouseId)
      throw inventoryError('FORBIDDEN', 'Assigned warehouse required.');
    const [row] = await tx.$queryRaw<
      { allowed: boolean }[]
    >`SELECT public.orca_warehouse_allowed(${context.warehouseId}::uuid) AND public.orca_has_platform_role(${write ? ['WAREHOUSE_STAFF'] : ['WAREHOUSE_STAFF', 'WAREHOUSE_MANAGER']}::text[]) AS allowed`;
    if (!row?.allowed)
      throw inventoryError(
        'FORBIDDEN',
        'Live assigned warehouse action required.',
      );
  }
}
