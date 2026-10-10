import { createHash, randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import {
  Prisma,
  type InventoryStock,
  type InventoryTransactionType,
  type StockState,
} from '@prisma/client';

import { PrismaService, type OrcaRlsContext } from '@smartchain/db';

import {
  InventoryFacade,
  type ConsumeStockCommand,
  type ReleaseStockCommand,
  type ReserveFefoCommand,
  type ReservedLot,
  AdjustStockCommand,
  InventoryOperation,
  MoveStockCommand,
  ReceiveStockCommand,
  StockEffect,
} from '../domain/inventory-facade.types';
import { inventoryError } from '../domain/inventory-operation.errors';
import { UnavailableInventoryFacade } from './unavailable-inventory-facade';

function effect(stock: InventoryStock): StockEffect {
  return {
    stockId: stock.id,
    onHandQty: stock.onHandQty,
    reservedQty: stock.reservedQty,
  };
}

/** SS-1117 physical effects. Caller owns receipt/QC/putaway/count workflows and authorization. */
@Injectable()
export class PrismaInventoryFacade extends InventoryFacade {
  constructor(protected readonly db: PrismaService) {
    super();
  }

  override async reserveFefo(
    _command: ReserveFefoCommand,
    _context: OrcaRlsContext,
    _tx?: Prisma.TransactionClient,
  ): Promise<readonly ReservedLot[]> {
    return new UnavailableInventoryFacade().reserveFefo();
  }
  override async consume(
    _command: ConsumeStockCommand,
    _context: OrcaRlsContext,
    _tx?: Prisma.TransactionClient,
  ): Promise<readonly StockEffect[]> {
    return new UnavailableInventoryFacade().consume();
  }
  override async release(
    _command: ReleaseStockCommand,
    _context: OrcaRlsContext,
    _tx?: Prisma.TransactionClient,
  ): Promise<readonly StockEffect[]> {
    return new UnavailableInventoryFacade().release();
  }

  override transaction<T>(
    context: OrcaRlsContext,
    work: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    return this.db.withOrcaContext(context, async (tx) => {
      await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;
      return work(tx);
    });
  }

  override receive(
    command: ReceiveStockCommand,
    context: OrcaRlsContext,
    tx?: Prisma.TransactionClient,
  ): Promise<readonly StockEffect[]> {
    return this.operation('receive', command, context, tx, async (client) => {
      await client.$queryRaw`SELECT id FROM receiving_records WHERE id=${command.receivingRecordId}::uuid AND tenant_id=${command.tenantId}::uuid FOR UPDATE`;
      const receipt = await client.receivingRecord.findFirst({
        where: {
          id: command.receivingRecordId,
          tenantId: command.tenantId,
          warehouseId: command.warehouseId,
        },
        include: { orcaLot: { include: { orcaProduct: true } } },
      });
      if (!receipt || receipt.qcState !== 'APPROVED' || !receipt.evidenceKey)
        throw inventoryError(
          'INVALID_RECEIPT',
          'Reviewed actual receipt evidence is required.',
        );
      const recognized = await client.inventoryTransaction.count({
        where: {
          tenantId: command.tenantId,
          refType: 'receiving_record',
          refId: receipt.id,
          type: 'RECEIVE',
        },
      });
      if (recognized)
        throw inventoryError(
          'ALREADY_RECEIVED',
          'This actual receipt has already been recognized.',
        );
      const lot = receipt.orcaLot;
      const product = lot.orcaProduct;
      const bin = await this.lockBins(client, command.warehouseId, [
        command.binId,
        ...(command.quarantineBinId ? [command.quarantineBinId] : []),
      ]);
      const destination = bin.find((row) => row.id === command.binId);
      if (
        !destination ||
        !['RECEIVING', 'QUARANTINE'].includes(destination.zoneType)
      )
        throw inventoryError(
          'INVALID_BIN',
          'Receipt must enter a receiving or quarantine bin.',
        );
      // Below inbound shelf-life threshold stays quarantined; review does not make it allocatable.
      let accepted = receipt.acceptedQty;
      let quarantine = receipt.quarantinedQty;
      if (product.trackExpiry) {
        if (!lot.expiresOn || !lot.manufacturedOn)
          throw inventoryError(
            'MISSING_EXPIRY',
            'Expiry-controlled receipt needs manufacturing and expiry dates.',
          );
        const total = lot.expiresOn.getTime() - lot.manufacturedOn.getTime();
        const [day] = await client.$queryRaw<
          { localDate: string }[]
        >`SELECT (${receipt.receivedAt}::timestamptz AT TIME ZONE time_zone)::date::text AS "localDate" FROM warehouses WHERE id=${command.warehouseId}::uuid`;
        if (!day)
          throw inventoryError(
            'INVALID_RECEIPT',
            'Receipt warehouse is unavailable.',
          );
        const remaining =
          lot.expiresOn.getTime() - new Date(day.localDate).getTime();
        if (remaining * 100 < total * Number(product.minInboundShelfLifePct)) {
          quarantine += accepted;
          accepted = 0;
        }
      }
      if (
        quarantine > 0 &&
        accepted > 0 &&
        (!command.quarantineBinId || command.quarantineBinId === command.binId)
      )
        throw inventoryError(
          'QUARANTINE_BIN_REQUIRED',
          'Mixed actual receipt requires a separate quarantine bin.',
        );
      const qty = accepted + quarantine;
      if (qty <= 0)
        throw inventoryError(
          'INVALID_QUANTITY',
          'No accepted or quarantined actual quantity to receive.',
        );
      const stockState: StockState = accepted > 0 ? 'RECEIVING' : 'QUARANTINE';
      if (stockState === 'QUARANTINE' && destination.zoneType !== 'QUARANTINE')
        throw inventoryError(
          'INVALID_BIN',
          'Quarantined receipt needs a quarantine bin.',
        );
      const stock = await this.position(
        client,
        command,
        product.id,
        lot.id,
        command.binId,
        stockState,
        product.weightG,
        new Prisma.Decimal(product.lengthCm)
          .mul(product.widthCm)
          .mul(product.heightCm)
          .div(1_000_000),
      );
      const after = await client.inventoryStock.update({
        where: { id: stock.id },
        data: {
          onHandQty: { increment: accepted || quarantine },
          version: { increment: 1 },
        },
      });
      await this.ledger(
        client,
        command,
        context,
        after,
        'RECEIVE',
        accepted || quarantine,
        0,
        'receiving_record',
        receipt.id,
        'receive',
      );
      const result = [effect(after)];
      if (accepted > 0 && quarantine > 0 && command.quarantineBinId) {
        const quarantineBin = bin.find(
          (row) => row.id === command.quarantineBinId,
        );
        if (quarantineBin?.zoneType !== 'QUARANTINE')
          throw inventoryError(
            'INVALID_BIN',
            'Quarantined receipt needs a quarantine bin.',
          );
        const quarantined = await this.position(
          client,
          command,
          product.id,
          lot.id,
          command.quarantineBinId,
          'QUARANTINE',
          product.weightG,
          new Prisma.Decimal(product.lengthCm)
            .mul(product.widthCm)
            .mul(product.heightCm)
            .div(1_000_000),
        );
        const updated = await client.inventoryStock.update({
          where: { id: quarantined.id },
          data: {
            onHandQty: { increment: quarantine },
            version: { increment: 1 },
          },
        });
        await this.ledger(
          client,
          command,
          context,
          updated,
          'RECEIVE',
          quarantine,
          0,
          'receiving_record',
          receipt.id,
          'quarantine',
        );
        result.push(effect(updated));
      }
      return result;
    });
  }

  override move(
    command: MoveStockCommand,
    context: OrcaRlsContext,
    tx?: Prisma.TransactionClient,
  ): Promise<readonly StockEffect[]> {
    return this.operation('move', command, context, tx, async (client) => {
      this.quantity(command.qty);
      if (command.putawayTaskId) {
        await client.$queryRaw`SELECT id FROM putaway_tasks WHERE id=${command.putawayTaskId}::uuid AND tenant_id=${command.tenantId}::uuid FOR UPDATE`;
        if (
          await client.inventoryTransaction.count({
            where: {
              tenantId: command.tenantId,
              refType: 'putaway_task',
              refId: command.putawayTaskId,
              type: 'PUTAWAY',
            },
          })
        )
          throw inventoryError(
            'ALREADY_PUTAWAY',
            'This physical putaway has already been posted.',
          );
      }
      const source = await client.inventoryStock.findFirst({
        where: {
          id: command.stockId,
          tenantId: command.tenantId,
          warehouseId: command.warehouseId,
        },
      });
      if (
        !source ||
        !source.lotId ||
        !source.binId ||
        source.binId === command.toBinId
      )
        throw inventoryError(
          'INVALID_SOURCE',
          'A mapped source and different destination in the same warehouse are required.',
        );
      const bins = await this.lockBins(client, command.warehouseId, [
        source.binId,
        command.toBinId,
      ]);
      const destination = bins.find((bin) => bin.id === command.toBinId);
      if (!destination || bins.length !== 2)
        throw inventoryError('INVALID_BIN', 'Destination is unavailable.');
      await client.$queryRaw`SELECT id FROM inventory_stocks WHERE id=${source.id}::uuid FOR UPDATE`;
      let state = source.stockState;
      if (
        source.stockState === 'RECEIVING' &&
        destination.zoneType === 'STORAGE'
      ) {
        if (!command.putawayTaskId)
          throw inventoryError(
            'PUTAWAY_REQUIRED',
            'Physical putaway confirmation is required.',
          );
        const task = await client.putawayTask.findFirst({
          where: {
            id: command.putawayTaskId,
            tenantId: command.tenantId,
            warehouseId: command.warehouseId,
            lotId: source.lotId,
            toBinId: command.toBinId,
            taskKind: 'INBOUND',
            status: 'COMPLETED',
            sourceStockId: source.id,
          },
        });
        if (!task || task.confirmedQty !== command.qty)
          throw inventoryError(
            'PUTAWAY_REQUIRED',
            'Confirmed putaway quantity must match this movement.',
          );
        const lot = await client.productLot.findFirst({
          where: {
            id: source.lotId,
            tenantId: command.tenantId,
            status: { in: ['SELLABLE', 'NEAR_EXPIRY'] },
          },
        });
        if (!lot)
          throw inventoryError(
            'BLOCKED_LOT',
            'Blocked lot cannot become sellable.',
          );
        state = 'SELLABLE';
      }
      if (state === 'SELLABLE' && destination.zoneType !== 'STORAGE')
        throw inventoryError(
          'INVALID_BIN',
          'Sellable relocation requires a storage bin.',
        );
      if (state === 'QUARANTINE' && destination.zoneType !== 'QUARANTINE')
        throw inventoryError(
          'INVALID_BIN',
          'Quarantined stock must remain in quarantine.',
        );
      const target = await this.position(
        client,
        command,
        source.productId,
        source.lotId,
        command.toBinId,
        state,
        source.unitWeightG,
        source.unitVolumeM3,
      );
      const { count } = await client.inventoryStock.updateMany({
        where: {
          id: source.id,
          tenantId: command.tenantId,
          lotId: source.lotId,
          binId: source.binId,
          stockState: source.stockState,
          availableQty: { gte: command.qty },
        },
        data: {
          onHandQty: { decrement: command.qty },
          version: { increment: 1 },
        },
      });
      if (count !== 1)
        throw inventoryError(
          'INSUFFICIENT_STOCK',
          'Only unreserved stock can be moved.',
        );
      const afterSource = await client.inventoryStock.findUniqueOrThrow({
        where: { id: source.id },
      });
      const afterTarget = await client.inventoryStock.update({
        where: { id: target.id },
        data: {
          onHandQty: { increment: command.qty },
          version: { increment: 1 },
        },
      });
      const reference = command.putawayTaskId ?? source.id;
      const type = state !== source.stockState ? 'PUTAWAY' : 'RELOCATE';
      await this.ledger(
        client,
        command,
        context,
        afterSource,
        type,
        -command.qty,
        0,
        command.putawayTaskId ? 'putaway_task' : 'stock_move',
        reference,
        'source',
      );
      await this.ledger(
        client,
        command,
        context,
        afterTarget,
        type,
        command.qty,
        0,
        command.putawayTaskId ? 'putaway_task' : 'stock_move',
        reference,
        'destination',
      );
      return [effect(afterSource), effect(afterTarget)];
    });
  }

  override adjust(
    command: AdjustStockCommand,
    context: OrcaRlsContext,
    tx?: Prisma.TransactionClient,
  ): Promise<readonly StockEffect[]> {
    return this.operation('adjust', command, context, tx, async (client) => {
      await client.$queryRaw`SELECT id FROM cycle_count_lines WHERE id=${command.cycleCountLineId}::uuid AND tenant_id=${command.tenantId}::uuid FOR UPDATE`;
      const line = await client.cycleCountLine.findFirst({
        where: {
          id: command.cycleCountLineId,
          tenantId: command.tenantId,
          warehouseId: command.warehouseId,
          stockId: command.stockId,
        },
        include: { orcaCycleCount: true },
      });
      if (
        !line ||
        line.reviewStatus !== 'APPROVED' ||
        !line.evidenceKey ||
        line.observedQty === null ||
        !line.orcaCycleCount.approvedByPlatformUserId ||
        line.orcaCycleCount.status !== 'APPROVED'
      )
        throw inventoryError(
          'COUNT_APPROVAL_REQUIRED',
          'Reviewed physical count evidence is required.',
        );
      if (
        await client.inventoryTransaction.count({
          where: {
            tenantId: command.tenantId,
            type: 'COUNT_ADJUST',
            refType: 'cycle_count_line',
            refId: line.id,
          },
        })
      )
        throw inventoryError(
          'ALREADY_ADJUSTED',
          'Count has already been posted.',
        );
      const stock = await client.inventoryStock.findFirst({
        where: {
          id: command.stockId,
          tenantId: command.tenantId,
          warehouseId: command.warehouseId,
        },
      });
      if (!stock || !stock.binId)
        throw inventoryError(
          'INVALID_SOURCE',
          'Count requires a mapped position.',
        );
      await this.lockBins(client, command.warehouseId, [stock.binId]);
      if (
        await client.inventoryTransaction.count({
          where: {
            tenantId: command.tenantId,
            stockId: stock.id,
            createdAt: { gt: line.orcaCycleCount.snapshotAt },
          },
        })
      )
        throw inventoryError(
          'STALE_COUNT',
          'Stock moved after the count snapshot.',
        );
      const { count } = await client.inventoryStock.updateMany({
        where: {
          id: stock.id,
          onHandQty: line.expectedQty,
          reservedQty: { lte: line.observedQty },
        },
        data: { onHandQty: line.observedQty, version: { increment: 1 } },
      });
      if (count !== 1)
        throw inventoryError(
          'STALE_COUNT',
          'Stock changed after the count snapshot or falls below reservations.',
        );
      const after = await client.inventoryStock.findUniqueOrThrow({
        where: { id: stock.id },
      });
      await this.ledger(
        client,
        command,
        context,
        after,
        'COUNT_ADJUST',
        line.observedQty - line.expectedQty,
        0,
        'cycle_count_line',
        line.id,
        'adjust',
      );
      return [effect(after)];
    });
  }

  protected async operation(
    kind: string,
    command: InventoryOperation,
    context: OrcaRlsContext,
    tx: Prisma.TransactionClient | undefined,
    work: (client: Prisma.TransactionClient) => Promise<readonly StockEffect[]>,
  ): Promise<readonly StockEffect[]> {
    if (
      context.actorScope === 'TENANT' ||
      context.action !== 'inventory.update' ||
      (context.tenantId && context.tenantId !== command.tenantId) ||
      (context.actorScope === 'PLATFORM' &&
        context.warehouseId !== command.warehouseId)
    )
      throw inventoryError(
        'FORBIDDEN',
        'Authorized inventory operation context is required.',
      );
    if (!command.operationKey.trim() || command.operationKey.length > 160)
      throw inventoryError(
        'INVALID_OPERATION_KEY',
        'A bounded durable operation key is required.',
      );
    const requestHash = createHash('sha256')
      .update(
        JSON.stringify([
          kind,
          Object.entries(command).sort(([a], [b]) => a.localeCompare(b)),
        ]),
      )
      .digest('hex');
    const run = async (client: Prisma.TransactionClient) => {
      await client.$executeRaw`SET LOCAL lock_timeout = '3s'`;
      const [settings] = await client.$queryRaw<
        { scope: string; action: string; actor: string }[]
      >`SELECT current_setting('app.actor_scope',true) AS scope, current_setting('app.orca_action',true) AS action, CASE WHEN current_setting('app.actor_scope',true)='PLATFORM' THEN current_setting('app.platform_user',true) ELSE current_setting('app.system_job',true) END AS actor`;
      const actor =
        context.actorScope === 'PLATFORM'
          ? context.platformUserId
          : context.systemJob;
      if (
        !settings ||
        settings.scope !== context.actorScope ||
        settings.action !== context.action ||
        settings.actor !== actor
      )
        throw inventoryError(
          'FORBIDDEN',
          'Transaction context differs from the authorized inventory caller.',
        );
      await client.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${command.tenantId + ':' + command.operationKey}, 0))`;
      const prior = await client.inventoryOperationRecord.findUnique({
        where: {
          tenantId_operationKey: {
            tenantId: command.tenantId,
            operationKey: command.operationKey,
          },
        },
      });
      if (prior) {
        if (
          prior.requestHash !== requestHash ||
          prior.warehouseId !== command.warehouseId
        )
          throw inventoryError(
            'IDEMPOTENCY_CONFLICT',
            'Operation key was used with a different payload.',
          );
        return this.decodeEffects(prior.result);
      }
      const result = await work(client);
      await client.inventoryOperationRecord.create({
        data: {
          tenantId: command.tenantId,
          warehouseId: command.warehouseId,
          operationKey: command.operationKey,
          requestHash,
          result: result.map((row) => ({ ...row })),
        },
      });
      await client.outboxEvent.createMany({
        data: [
          {
            id: randomUUID(),
            ownerScope: 'TENANT',
            tenantId: command.tenantId,
            warehouseId: command.warehouseId,
            aggregateType: 'inventory',
            aggregateId: command.warehouseId,
            type: `inventory.${kind}_committed`,
            payload: {
              version: 1,
              operationKey: command.operationKey,
              stockIds: result.map((row) => row.stockId),
            },
          },
        ],
      });
      return result;
    };
    return tx ? run(tx) : this.transaction(context, run);
  }

  protected decodeEffects(value: Prisma.JsonValue): StockEffect[] {
    if (!Array.isArray(value))
      throw inventoryError(
        'INVALID_REPLAY',
        'Stored inventory effect is invalid.',
      );
    return value.map((row) => {
      if (
        !row ||
        typeof row !== 'object' ||
        Array.isArray(row) ||
        typeof row['stockId'] !== 'string' ||
        typeof row['onHandQty'] !== 'number' ||
        typeof row['reservedQty'] !== 'number'
      )
        throw inventoryError(
          'INVALID_REPLAY',
          'Stored inventory effect is invalid.',
        );
      return {
        stockId: row['stockId'],
        onHandQty: row['onHandQty'],
        reservedQty: row['reservedQty'],
      };
    });
  }

  protected quantity(qty: number): void {
    if (!Number.isSafeInteger(qty) || qty <= 0)
      throw inventoryError(
        'INVALID_QUANTITY',
        'Quantity must be a positive integer.',
      );
  }

  protected async lockBins(
    tx: Prisma.TransactionClient,
    warehouseId: string,
    ids: readonly string[],
  ): Promise<{ id: string; zoneType: string }[]> {
    return tx.$queryRaw(
      Prisma.sql`SELECT b.id,z.zone_type::text AS "zoneType" FROM bin_locations b JOIN warehouse_zones z ON z.id=b.zone_id JOIN warehouses w ON w.id=b.warehouse_id WHERE b.warehouse_id=${warehouseId}::uuid AND b.id IN (${Prisma.join([...new Set(ids)].sort().map((id) => Prisma.sql`${id}::uuid`))}) AND b.is_active AND z.is_active AND w.ownership_scope='PLATFORM' ORDER BY b.id FOR UPDATE OF b`,
    );
  }

  protected async position(
    tx: Prisma.TransactionClient,
    command: InventoryOperation,
    productId: string,
    lotId: string,
    binId: string,
    state: StockState,
    weight: number | null,
    volume: Prisma.Decimal | null,
  ): Promise<InventoryStock> {
    const prior = await tx.inventoryStock.findUnique({
      where: {
        tenantId_productId_lotId_binId: {
          tenantId: command.tenantId,
          productId,
          lotId,
          binId,
        },
      },
    });
    if (prior) {
      if (prior.stockState !== state)
        throw inventoryError(
          'STATE_CONFLICT',
          'Destination position has a different stock state.',
        );
      return prior;
    }
    return tx.inventoryStock.create({
      data: {
        tenantId: command.tenantId,
        warehouseId: command.warehouseId,
        productId,
        lotId,
        binId,
        stockState: state,
        unitWeightG: weight,
        unitVolumeM3: volume,
      },
    });
  }

  protected async ledger(
    tx: Prisma.TransactionClient,
    command: InventoryOperation,
    context: OrcaRlsContext,
    stock: InventoryStock,
    type: InventoryTransactionType,
    onHandDelta: number,
    reservedDelta: number,
    refType: string,
    refId: string,
    component: string,
  ): Promise<void> {
    await tx.inventoryTransaction.create({
      data: {
        tenantId: command.tenantId,
        warehouseId: command.warehouseId,
        productId: stock.productId,
        stockId: stock.id,
        lotId: stock.lotId,
        binId: stock.binId,
        type,
        onHandDelta,
        reservedDelta,
        onHandAfter: stock.onHandQty,
        reservedAfter: stock.reservedQty,
        refType,
        refId,
        operationKey: `${command.operationKey}:${component}`,
        actorScope: context.actorScope,
        ...(context.actorScope === 'PLATFORM'
          ? { actorPlatformUserId: context.platformUserId }
          : context.actorScope === 'SYSTEM'
            ? { systemReference: context.jobId ?? context.systemJob }
            : { actorUserId: context.sellerUserId }),
      },
    });
  }
}
