import { readAsnReceiptPolicy } from '../domain/asn-receipt-policy';
import { createHash, randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import {
  Prisma,
  type InventoryStock,
  type InventoryTransactionType,
  type StockState,
} from '@prisma/client';

import { PrismaService, type OrcaRlsContext } from '@orca/db';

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
import {
  planFefo,
  isAllocatable,
  meetsInboundShelfLife,
  type AllocationCandidate,
} from '../domain/fefo-plan';
import { InventoryClock } from '../adapters/inventory-clock';
import {
  readReceivingBins,
  receivingBinBlocker,
} from './receiving-bin-capacity';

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
  constructor(
    protected readonly db: PrismaService,
    private readonly clock: InventoryClock,
  ) {
    super();
  }

  override async reserveFefo(
    command: ReserveFefoCommand,
    context: OrcaRlsContext,
    tx?: Prisma.TransactionClient,
  ): Promise<readonly ReservedLot[]> {
    return this.operation(
      'reserve',
      command,
      context,
      tx,
      async (client) => {
        this.quantity(command.qty);
        // Serialize concurrent attempts for one parcel line, including different operation keys.
        await client.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${command.tenantId + ':allocation:' + command.fulfillmentItemId}, 0))`;
        const item = await client.fulfillmentOrderItem.findFirst({
          where: {
            id: command.fulfillmentItemId,
            tenantId: command.tenantId,
            fulfillmentOrderId: command.fulfillmentOrderId,
            warehouseId: command.warehouseId,
            productId: command.productId,
          },
          select: {
            qty: true,
            parentOrderItemId: true,
            fulfillmentOrder: {
              select: {
                status: true,
                parentOrderId: true,
              },
            },
          },
        });
        const replacement = command.replacementReservationId
          ? await client.inventoryReservation.findFirst({
              where: {
                id: command.replacementReservationId,
                tenantId: command.tenantId,
                warehouseId: command.warehouseId,
                fulfillmentOrderId: command.fulfillmentOrderId,
                productId: command.productId,
                status: 'PICK_ASSIGNED',
              },
            })
          : null;
        const expired = command.expiredReservationId
          ? await client.inventoryReservation.findFirst({
              where: {
                id: command.expiredReservationId,
                tenantId: command.tenantId,
                warehouseId: command.warehouseId,
                fulfillmentOrderId: command.fulfillmentOrderId,
                productId: command.productId,
                status: 'EXPIRED',
                assignedAt: null,
                consumedQty: 0,
                orcaFulfillmentItemLot: {
                  fulfillmentItemId: command.fulfillmentItemId,
                },
              },
            })
          : null;
        if (
          command.expiredReservationId &&
          (!expired ||
            !item ||
            command.replacementReservationId ||
            context.actorScope !== 'SYSTEM' ||
            context.systemJob !== 'order_allocation' ||
            context.jobId !== item?.fulfillmentOrder.parentOrderId ||
            context.tenantId !== command.tenantId ||
            command.operationKey !== `renew:${expired.id}` ||
            command.qty !== expired.qty ||
            item.fulfillmentOrder.status !== 'STOCK_RESERVED')
        )
          throw inventoryError(
            'FORBIDDEN',
            'Only the scoped allocation worker may renew an expired, unassigned hold.',
          );
        const [parent] = await client.$queryRaw<
          { kind: string; requestedLotId: string | null }[]
        >`SELECT * FROM public.orca_inventory_order_lot(${command.fulfillmentItemId}::uuid,${command.tenantId}::uuid,${command.warehouseId}::uuid)`;
        if (
          command.requestedLotId &&
          (parent?.kind !== 'WITHDRAWAL' ||
            parent.requestedLotId !== command.requestedLotId)
        )
          throw inventoryError(
            'INVALID_ALLOCATION',
            'Requested lot must match the persisted withdrawal order.',
          );
        if (parent?.kind === 'WITHDRAWAL' && !parent.requestedLotId)
          throw inventoryError(
            'INVALID_ALLOCATION',
            'Withdrawal reservation must preserve the requested lot.',
          );
        if (command.replacementReservationId) {
          if (
            !replacement?.fulfillmentItemLotId ||
            !command.substitutionApprovalRef
          )
            throw inventoryError(
              'FORBIDDEN',
              'A mapped short reservation and approval are required.',
            );
          const [manager] = await client.$queryRaw<
            { allowed: boolean }[]
          >`SELECT public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER']) AS allowed`;
          const approval = await client.operationalException.findFirst({
            where: {
              id: command.substitutionApprovalRef,
              tenantId: command.tenantId,
              warehouseId: command.warehouseId,
              aggregateType: 'pick_line',
              aggregateId: replacement.fulfillmentItemLotId,
              reasonCode: 'PICK_SHORT',
              status: 'OPEN',
            },
          });
          if (
            context.actorScope !== 'PLATFORM' ||
            !manager?.allowed ||
            !replacement ||
            !approval ||
            !replacement.stockId ||
            command.qty !== replacement.qty - replacement.consumedQty ||
            command.qty < 1
          )
            throw inventoryError(
              'FORBIDDEN',
              'Manager approval of the exact short reservation is required.',
            );
        }
        if (
          !item?.parentOrderItemId ||
          (!replacement && !expired && item.qty !== command.qty) ||
          (!replacement &&
            !expired &&
            item.fulfillmentOrder.status !== 'CREATED')
        )
          throw inventoryError(
            'INVALID_ALLOCATION',
            'A mapped, unallocated fulfillment line with matching quantity is required.',
          );
        const held = await client.inventoryReservation.count({
          where: {
            tenantId: command.tenantId,
            fulfillmentOrderId: command.fulfillmentOrderId,
            productId: command.productId,
            status: { in: ['ACTIVE', 'PICK_ASSIGNED', 'CONSUMED'] },
          },
        });
        if (held && !replacement && !expired)
          throw inventoryError(
            'ALREADY_RESERVED',
            'This fulfillment line already has a hold.',
          );
        if (expired) {
          const live = await client.inventoryReservation.aggregate({
            where: {
              tenantId: command.tenantId,
              fulfillmentOrderId: command.fulfillmentOrderId,
              productId: command.productId,
              status: { in: ['ACTIVE', 'PICK_ASSIGNED', 'CONSUMED'] },
              orcaFulfillmentItemLot: {
                fulfillmentItemId: command.fulfillmentItemId,
              },
            },
            _sum: { qty: true },
          });
          if ((live._sum.qty ?? 0) + command.qty > item.qty)
            throw inventoryError(
              'INVALID_ALLOCATION',
              'Renewal cannot exceed the original fulfillment quantity.',
            );
        }
        const product = await client.product.findFirst({
          where: {
            id: command.productId,
            tenantId: command.tenantId,
            isActive: true,
            deletedAt: null,
          },
          select: { trackExpiry: true },
        });
        if (!product)
          throw inventoryError(
            'INVALID_PRODUCT',
            'Active seller SKU is required.',
          );
        const positions = await client.inventoryStock.findMany({
          where: {
            tenantId: command.tenantId,
            warehouseId: command.warehouseId,
            productId: command.productId,
            positionKind: 'LOT_BIN',
            binId: { not: null },
          },
          select: { binId: true },
        });
        const ids = positions.flatMap((row) => (row.binId ? [row.binId] : []));
        if (!ids.length)
          throw inventoryError(
            'INSUFFICIENT_STOCK',
            'No mapped eligible stock.',
          );
        // Occupancy triggers also lock bins: all effects use bin -> stock order.
        const bins = await this.lockBins(client, command.warehouseId, ids);
        if (!bins.length)
          throw inventoryError(
            'INSUFFICIENT_STOCK',
            'No active storage positions.',
          );
        const now = this.clock.now();
        if (replacement?.stockId) {
          const changed = await client.inventoryStock.updateMany({
            where: {
              id: replacement.stockId,
              tenantId: command.tenantId,
              warehouseId: command.warehouseId,
              reservedQty: { gte: command.qty },
            },
            data: {
              reservedQty: { decrement: command.qty },
              version: { increment: 1 },
            },
          });
          if (changed.count !== 1)
            throw inventoryError(
              'SOURCE_MISMATCH',
              'The short source reservation changed.',
            );
          await client.inventoryReservation.update({
            where: { id: replacement.id },
            data: { status: 'RELEASED', version: { increment: 1 } },
          });
          const after = await client.inventoryStock.findUniqueOrThrow({
            where: { id: replacement.stockId },
          });
          await this.ledger(
            client,
            command,
            context,
            after,
            'RELEASE',
            0,
            -command.qty,
            'inventory_reservation',
            replacement.id,
            'substitute',
          );
        }
        const candidates = await client.$queryRaw<
          AllocationCandidate[]
        >(Prisma.sql`
        SELECT s.id,s.lot_id AS "lotId",s.bin_id AS "binId",s.available_qty AS "availableQty",
          l.expires_on::text AS "expiresOn",l.first_received_at AS "firstReceivedAt",p.track_expiry AS "trackExpiry",
          l.status::text AS "lotStatus",s.stock_state::text AS "stockState",p.min_outbound_days AS "minOutboundDays",
          (${now}::timestamptz AT TIME ZONE w.time_zone)::date::text AS "localDate",
          (p.is_active AND p.deleted_at IS NULL AND w.status='ACTIVE' AND w.deleted_at IS NULL AND b.is_active AND z.is_active) AS "activePosition",
          (z.zone_type='STORAGE') AS "storageZone"
        FROM inventory_stocks s JOIN product_lots l ON l.id=s.lot_id AND l.tenant_id=s.tenant_id
        JOIN products p ON p.id=s.product_id AND p.tenant_id=s.tenant_id
        JOIN warehouses w ON w.id=s.warehouse_id JOIN bin_locations b ON b.id=s.bin_id
        JOIN warehouse_zones z ON z.id=b.zone_id
        WHERE s.tenant_id=${command.tenantId}::uuid AND s.warehouse_id=${command.warehouseId}::uuid
          AND s.product_id=${command.productId}::uuid AND s.bin_id IN (${Prisma.join(bins.map((b) => Prisma.sql`${b.id}::uuid`))})
          AND s.position_kind='LOT_BIN' AND s.available_qty>0
          AND (${parent?.kind === 'WITHDRAWAL' ? parent.requestedLotId : null}::uuid IS NULL OR s.lot_id=${parent?.kind === 'WITHDRAWAL' ? parent.requestedLotId : null}::uuid)
          AND public.orca_stock_pickable(s.id,s.tenant_id,s.warehouse_id)
          AND (${replacement?.stockId ?? null}::uuid IS NULL OR s.id<>${replacement?.stockId ?? null}::uuid)
        ORDER BY CASE WHEN p.track_expiry THEN l.expires_on END ASC NULLS LAST,l.first_received_at,l.id,s.id
        FOR UPDATE OF s FOR SHARE OF l,p
      `);
        const plan = planFefo(
          candidates.filter(isAllocatable),
          command.qty,
          candidates[0]?.trackExpiry ?? false,
        );
        const expiresAt = new Date(now.getTime() + 30 * 60 * 1000);
        const result: ReservedLot[] = [];
        for (const row of plan) {
          const changed = await client.inventoryStock.updateMany({
            where: {
              id: row.id,
              availableQty: { gte: row.qty },
              stockState: 'SELLABLE',
            },
            data: {
              reservedQty: { increment: row.qty },
              version: { increment: 1 },
            },
          });
          if (changed.count !== 1)
            throw inventoryError(
              'INSUFFICIENT_STOCK',
              'Stock changed before the hold.',
            );
          const stock = await client.inventoryStock.findUniqueOrThrow({
            where: { id: row.id },
          });
          const allocated = await client.fulfillmentItemLot.create({
            data: {
              id: randomUUID(),
              tenantId: command.tenantId,
              warehouseId: command.warehouseId,
              productId: command.productId,
              fulfillmentItemId: command.fulfillmentItemId,
              stockId: row.id,
              lotId: row.lotId,
              binId: row.binId,
              allocatedQty: row.qty,
              pickedQty: 0,
              returnedQty: 0,
            },
          });
          const reservation = await client.inventoryReservation.create({
            data: {
              id: randomUUID(),
              tenantId: command.tenantId,
              warehouseId: command.warehouseId,
              fulfillmentOrderId: command.fulfillmentOrderId,
              productId: command.productId,
              stockId: row.id,
              fulfillmentItemLotId: allocated.id,
              qty: row.qty,
              status: replacement ? 'PICK_ASSIGNED' : 'ACTIVE',
              assignedAt: replacement ? now : null,
              expiresAt: replacement ? null : expiresAt,
              operationKey: `${command.operationKey}:${row.id}`,
            },
          });
          await this.ledger(
            client,
            command,
            context,
            stock,
            'RESERVE',
            0,
            row.qty,
            'inventory_reservation',
            reservation.id,
            row.id,
          );
          result.push({
            ...effect(stock),
            reservationId: reservation.id,
            fulfillmentItemLotId: allocated.id,
            lotId: row.lotId,
            binId: row.binId,
            qty: row.qty,
            expiresAt: replacement ? null : expiresAt,
          });
        }
        return result;
      },
      this.decodeReserved,
    );
  }
  override async consume(
    command: ConsumeStockCommand,
    context: OrcaRlsContext,
    tx?: Prisma.TransactionClient,
  ): Promise<readonly StockEffect[]> {
    return this.operation('consume', command, context, tx, async (client) => {
      await client.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${command.tenantId + ':pick:' + command.pickConfirmationId}, 0))`;
      const reservation = await this.lockReservation(client, command);
      if (
        reservation.status !== 'PICK_ASSIGNED' ||
        !reservation.assignedAt ||
        !reservation.fulfillmentItemLotId
      )
        throw inventoryError(
          'PICK_ASSIGNMENT_REQUIRED',
          'Only assigned source reservations can be picked.',
        );
      const proof = await client.pickConfirmation.findFirst({
        where: {
          id: command.pickConfirmationId,
          tenantId: command.tenantId,
          warehouseId: command.warehouseId,
          fulfillmentItemLotId: reservation.fulfillmentItemLotId,
        },
      });
      if (
        !proof ||
        context.actorScope !== 'PLATFORM' ||
        proof.pickedByPlatformUserId !== context.platformUserId
      )
        throw inventoryError(
          'PICK_CONFIRMATION_REQUIRED',
          'Matching physical confirmation by this picker is required.',
        );
      if (
        await client.inventoryTransaction.count({
          where: {
            tenantId: command.tenantId,
            type: 'PICK',
            refType: 'pick_confirmation',
            refId: proof.id,
          },
        })
      )
        throw inventoryError(
          'ALREADY_PICKED',
          'This physical pick was already posted.',
        );
      this.quantity(proof.qty);
      if (proof.qty > reservation.qty - reservation.consumedQty)
        throw inventoryError(
          'INVALID_QUANTITY',
          'Pick exceeds the remaining source reservation.',
        );
      const allocated = await client.fulfillmentItemLot.findUniqueOrThrow({
        where: { id: reservation.fulfillmentItemLotId },
      });
      if (allocated.pickedQty !== reservation.consumedQty)
        throw inventoryError(
          'SOURCE_MISMATCH',
          'Picked counters differ from the source reservation.',
        );
      const stockId = reservation.stockId;
      if (!stockId)
        throw inventoryError(
          'INVALID_SOURCE',
          'Mapped reservation is required.',
        );
      const [eligibility] = await client.$queryRaw<{ eligible: boolean }[]>(
        Prisma.sql`SELECT (p.is_active AND p.deleted_at IS NULL AND w.status='ACTIVE' AND w.deleted_at IS NULL
          AND b.is_active AND z.is_active AND z.zone_type='STORAGE' AND s.position_kind='LOT_BIN'
          AND s.stock_state='SELLABLE' AND l.status IN ('SELLABLE','NEAR_EXPIRY')
          AND public.orca_stock_pickable(s.id,s.tenant_id,s.warehouse_id)
          AND (NOT p.track_expiry OR (l.expires_on IS NOT NULL
            AND l.expires_on>((${this.clock.now()}::timestamptz AT TIME ZONE w.time_zone)::date)
            AND l.expires_on>=(${this.clock.now()}::timestamptz AT TIME ZONE w.time_zone)::date+p.min_outbound_days))) AS eligible
        FROM inventory_stocks s JOIN product_lots l ON l.id=s.lot_id AND l.tenant_id=s.tenant_id
        JOIN products p ON p.id=s.product_id AND p.tenant_id=s.tenant_id
        JOIN warehouses w ON w.id=s.warehouse_id JOIN bin_locations b ON b.id=s.bin_id
        JOIN warehouse_zones z ON z.id=b.zone_id
        WHERE s.id=${stockId}::uuid AND s.tenant_id=${command.tenantId}::uuid AND s.warehouse_id=${command.warehouseId}::uuid
        FOR SHARE OF l,p`,
      );
      if (!eligibility?.eligible || reservation.reallocationRequiredAt)
        throw inventoryError(
          'LIVE_EXPIRY_BLOCK',
          'The reserved lot is no longer eligible for outbound picking.',
        );
      const changed = await client.inventoryStock.updateMany({
        where: {
          id: stockId,
          tenantId: command.tenantId,
          warehouseId: command.warehouseId,
          reservedQty: { gte: proof.qty },
          onHandQty: { gte: proof.qty },
        },
        data: {
          onHandQty: { decrement: proof.qty },
          reservedQty: { decrement: proof.qty },
          version: { increment: 1 },
        },
      });
      if (changed.count !== 1)
        throw inventoryError(
          'SOURCE_MISMATCH',
          'Held physical stock is unavailable.',
        );
      const consumedQty = reservation.consumedQty + proof.qty;
      await client.inventoryReservation.update({
        where: { id: reservation.id },
        data: {
          consumedQty,
          status:
            consumedQty === reservation.qty ? 'CONSUMED' : 'PICK_ASSIGNED',
          version: { increment: 1 },
        },
      });
      await client.fulfillmentItemLot.update({
        where: { id: allocated.id },
        data: { pickedQty: consumedQty, version: { increment: 1 } },
      });
      const after = await client.inventoryStock.findUniqueOrThrow({
        where: { id: stockId },
      });
      await this.ledger(
        client,
        command,
        context,
        after,
        'PICK',
        -proof.qty,
        -proof.qty,
        'pick_confirmation',
        proof.id,
        proof.id,
      );
      return [effect(after)];
    });
  }
  override async release(
    command: ReleaseStockCommand,
    context: OrcaRlsContext,
    tx?: Prisma.TransactionClient,
  ): Promise<readonly StockEffect[]> {
    if (
      context.actorScope === 'SYSTEM' &&
      !(
        context.systemJob === 'order_cancellation' &&
        command.reason === 'CANCEL' &&
        context.tenantId === command.tenantId
      ) &&
      (context.systemJob !== 'reservation_sweep' ||
        context.jobId !== command.reservationId ||
        context.tenantId !== command.tenantId ||
        command.reason !== 'EXPIRED')
    )
      throw inventoryError(
        'FORBIDDEN',
        'Expiry worker must be scoped to this reservation.',
      );
    return this.operation('release', command, context, tx, async (client) => {
      const reservation = await this.lockReservation(client, command);
      if (['RELEASED', 'EXPIRED', 'CONSUMED'].includes(reservation.status))
        return [];
      if (command.reason === 'EXPIRED') {
        // Assignment and partial consumption are absolute exclusions, even after the TTL.
        if (
          reservation.status !== 'ACTIVE' ||
          reservation.assignedAt ||
          reservation.consumedQty !== 0 ||
          !reservation.expiresAt ||
          reservation.expiresAt > this.clock.now()
        )
          return [];
      } else if (command.reason === 'CANCEL') {
        const order = await client.fulfillmentOrder.findFirst({
          where: {
            id: reservation.fulfillmentOrderId,
            tenantId: command.tenantId,
            warehouseId: command.warehouseId,
            status: 'CANCELLED',
          },
          select: { id: true },
        });
        if (!order)
          throw inventoryError(
            'CANCELLATION_REQUIRED',
            'P4 must confirm parcel cancellation before releasing its unpicked hold.',
          );
      } else throw inventoryError('INVALID_REASON', 'Unknown release reason.');
      if (!reservation.stockId)
        throw inventoryError(
          'INVALID_SOURCE',
          'Mapped reservation is required.',
        );
      const qty = reservation.qty - reservation.consumedQty;
      if (qty <= 0) return [];
      const changed = await client.inventoryStock.updateMany({
        where: {
          id: reservation.stockId,
          tenantId: command.tenantId,
          warehouseId: command.warehouseId,
          reservedQty: { gte: qty },
        },
        data: { reservedQty: { decrement: qty }, version: { increment: 1 } },
      });
      if (changed.count !== 1)
        throw inventoryError(
          'SOURCE_MISMATCH',
          'Reserved source balance is inconsistent.',
        );
      await client.inventoryReservation.update({
        where: { id: reservation.id },
        data: {
          status: command.reason === 'EXPIRED' ? 'EXPIRED' : 'RELEASED',
          version: { increment: 1 },
        },
      });
      const after = await client.inventoryStock.findUniqueOrThrow({
        where: { id: reservation.stockId },
      });
      await this.ledger(
        client,
        command,
        context,
        after,
        'RELEASE',
        0,
        -qty,
        'inventory_reservation',
        reservation.id,
        'release',
      );
      return [effect(after)];
    });
  }

  private async lockReservation(
    client: Prisma.TransactionClient,
    command: ReleaseStockCommand | ConsumeStockCommand,
  ) {
    const prior = await client.inventoryReservation.findFirst({
      where: {
        id: command.reservationId,
        tenantId: command.tenantId,
        warehouseId: command.warehouseId,
      },
      select: { stockId: true },
    });
    if (!prior?.stockId)
      throw inventoryError('NOT_FOUND', 'Mapped reservation is unavailable.');
    const stock = await client.inventoryStock.findFirst({
      where: {
        id: prior.stockId,
        tenantId: command.tenantId,
        warehouseId: command.warehouseId,
      },
      select: { binId: true },
    });
    if (!stock?.binId)
      throw inventoryError(
        'INVALID_SOURCE',
        'Mapped reservation source is unavailable.',
      );
    const bins = await this.lockBins(client, command.warehouseId, [
      stock.binId,
    ]);
    if (!bins.length)
      throw inventoryError('INVALID_BIN', 'Source bin is unavailable.');
    await client.$queryRaw`SELECT id FROM inventory_stocks WHERE id=${prior.stockId}::uuid AND tenant_id=${command.tenantId}::uuid AND warehouse_id=${command.warehouseId}::uuid FOR UPDATE`;
    await client.$queryRaw`SELECT id FROM inventory_reservations WHERE id=${command.reservationId}::uuid AND tenant_id=${command.tenantId}::uuid FOR UPDATE`;
    return client.inventoryReservation.findFirstOrThrow({
      where: {
        id: command.reservationId,
        tenantId: command.tenantId,
        warehouseId: command.warehouseId,
      },
    });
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
        include: {
          orcaInboundLine: { select: { inboundShipmentId: true } },
          orcaLot: { include: { orcaProduct: true } },
        },
      });
      if (
        !receipt ||
        receipt.qcState !== 'APPROVED' ||
        !receipt.evidenceKey ||
        !receipt.approvedByPlatformUserId
      )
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
      const bin = await this.lockBins(client, command.warehouseId, [
        command.binId,
        ...(command.quarantineBinId ? [command.quarantineBinId] : []),
      ]);
      await this.lockLotMetadata(client, command.tenantId, receipt.lotId);
      const lot = await client.productLot.findUniqueOrThrow({
        where: { id: receipt.lotId },
        include: { orcaProduct: true },
      });
      const product = lot.orcaProduct;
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
      const policy = await readAsnReceiptPolicy(
        client,
        receipt.orcaInboundLine.inboundShipmentId,
        lot.productId,
      );
      if (policy.trackExpiry) {
        const [day] = await client.$queryRaw<
          { localDate: string }[]
        >`SELECT (${receipt.receivedAt}::timestamptz AT TIME ZONE time_zone)::date::text AS "localDate" FROM warehouses WHERE id=${command.warehouseId}::uuid`;
        if (!day)
          throw inventoryError(
            'INVALID_RECEIPT',
            'Receipt warehouse is unavailable.',
          );
        if (
          !meetsInboundShelfLife({
            expiresOn: lot.expiresOn,
            manufacturedOn: lot.manufacturedOn,
            shelfLifeDays: policy.shelfLifeDays,
            localDate: day.localDate,
            minimumPct: policy.minInboundShelfLifePct,
          })
        ) {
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
      await this.receivingCapacity(
        client,
        command,
        stock,
        accepted || quarantine,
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
        await this.receivingCapacity(client, command, quarantined, quarantine);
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
            fromBinId: source.binId,
            taskKind: 'INBOUND',
            sourceStockId: null,
            receivingRecordId: { not: null },
          },
        });
        const planned = task?.operationKey.startsWith('putaway-plan:');
        const placement =
          planned && task && context.actorScope === 'PLATFORM'
            ? await client.putawayAction.findFirst({
                where: {
                  tenantId: task.tenantId,
                  warehouseId: task.warehouseId,
                  taskId: task.id,
                  kind: 'CONFIRM',
                  operationKey: command.operationKey,
                  actorId: context.platformUserId,
                  expectedVersion: task.version - 1,
                  destinationBinId: command.toBinId,
                  resultConfirmedQty: task.confirmedQty,
                  qty: command.qty,
                },
                select: { id: true },
              })
            : null;
        if (
          !task ||
          (planned
            ? !placement
            : task.status !== 'COMPLETED' ||
              task.toBinId !== command.toBinId ||
              task.confirmedQty !== command.qty) ||
          task.sourceRefType !== 'receiving_record' ||
          task.sourceRefId !== task.receivingRecordId ||
          !(await client.inventoryTransaction.findFirst({
            where: {
              tenantId: command.tenantId,
              stockId: source.id,
              type: 'RECEIVE',
              refType: 'receiving_record',
              refId: task.receivingRecordId,
            },
            select: { id: true },
          }))
        )
          throw inventoryError(
            'PUTAWAY_REQUIRED',
            'Confirmed putaway quantity must match this movement.',
          );
        if (
          !planned &&
          (await client.inventoryTransaction.count({
            where: {
              tenantId: command.tenantId,
              refType: 'putaway_task',
              refId: task.id,
              type: 'PUTAWAY',
            },
          }))
        )
          throw inventoryError(
            'ALREADY_PUTAWAY',
            'This physical putaway has already been posted.',
          );
        await this.lockLotMetadata(client, command.tenantId, source.lotId);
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
      if (command.putawayTaskId && state === source.stockState)
        throw inventoryError(
          'PUTAWAY_REQUIRED',
          'A putaway task requires receiving stock and a storage destination.',
        );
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
    // UC-59: a reviewed count is posted by the Manager under its own narrow action.
    return this.operation(
      'adjust',
      command,
      context,
      tx,
      async (client) => {
        await client.$queryRaw`SELECT l.id FROM cycle_count_lines l JOIN cycle_counts c ON c.id=l.cycle_count_id AND c.warehouse_id=l.warehouse_id WHERE l.id=${command.cycleCountLineId}::uuid AND l.tenant_id=${command.tenantId}::uuid FOR SHARE OF c FOR UPDATE OF l`;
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
      },
      undefined,
      ['inventory.update', 'count_adjustment.create'],
    );
  }

  protected async operation<T extends StockEffect = StockEffect>(
    kind: string,
    command: InventoryOperation,
    context: OrcaRlsContext,
    tx: Prisma.TransactionClient | undefined,
    work: (client: Prisma.TransactionClient) => Promise<readonly T[]>,
    decode?: (value: Prisma.JsonValue) => T[],
    /** Method-specific authority allowlist; never a generic inventory/count action wildcard. */
    actions: readonly OrcaRlsContext['action'][] = ['inventory.update'],
  ): Promise<readonly T[]> {
    if (
      context.actorScope === 'TENANT' ||
      !actions.includes(context.action) ||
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
        {
          scope: string;
          action: string;
          actor: string;
          tenant: string;
          warehouse: string;
          jobId: string;
        }[]
      >`SELECT current_setting('app.actor_scope',true) AS scope, current_setting('app.orca_action',true) AS action, current_setting('app.current_tenant',true) AS tenant, current_setting('app.warehouse',true) AS warehouse, current_setting('app.job_id',true) AS "jobId", CASE WHEN current_setting('app.actor_scope',true)='PLATFORM' THEN current_setting('app.platform_user',true) ELSE current_setting('app.system_job',true) END AS actor`;
      const actor =
        context.actorScope === 'PLATFORM'
          ? context.platformUserId
          : context.systemJob;
      if (
        !settings ||
        settings.scope !== context.actorScope ||
        settings.action !== context.action ||
        settings.actor !== actor ||
        settings.tenant !== (context.tenantId ?? '') ||
        settings.warehouse !==
          (context.actorScope === 'PLATFORM'
            ? (context.warehouseId ?? '')
            : '') ||
        settings.jobId !==
          (context.actorScope === 'SYSTEM' ? (context.jobId ?? '') : '')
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
        return decode
          ? decode(prior.result)
          : (this.decodeEffects(prior.result) as T[]);
      }
      const result = await work(client);
      // A raced assignment/not-yet-due/terminal hold has no physical effect to journal.
      // Do not freeze a no-op under the TTL key: it may become due later.
      if (!result.length) return result;
      await client.inventoryOperationRecord.create({
        data: {
          tenantId: command.tenantId,
          warehouseId: command.warehouseId,
          operationKey: command.operationKey,
          requestHash,
          result: JSON.parse(JSON.stringify(result)) as Prisma.InputJsonValue,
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
    try {
      return await (tx ? run(tx) : this.transaction(context, run));
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        (error.code === 'P2034' ||
          error.code === 'P2028' ||
          (error.code === 'P2010' &&
            ['55P03', '40P01', '40001'].includes(String(error.meta?.['code']))))
      )
        throw inventoryError(
          'CONTENTION',
          'Inventory is busy; retry with the same operation key.',
        );
      throw error;
    }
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

  private readonly decodeReserved = (
    value: Prisma.JsonValue,
  ): ReservedLot[] => {
    const effects = this.decodeEffects(value);
    if (!Array.isArray(value))
      throw inventoryError('INVALID_REPLAY', 'Stored hold is invalid.');
    return value.map((row, index) => {
      const base = effects[index];
      if (
        !base ||
        !row ||
        typeof row !== 'object' ||
        Array.isArray(row) ||
        typeof row['reservationId'] !== 'string' ||
        typeof row['fulfillmentItemLotId'] !== 'string' ||
        typeof row['lotId'] !== 'string' ||
        typeof row['binId'] !== 'string' ||
        typeof row['qty'] !== 'number' ||
        (row['expiresAt'] !== null &&
          (typeof row['expiresAt'] !== 'string' ||
            !Number.isFinite(Date.parse(row['expiresAt']))))
      )
        throw inventoryError('INVALID_REPLAY', 'Stored hold is invalid.');
      return {
        ...base,
        reservationId: row['reservationId'],
        fulfillmentItemLotId: row['fulfillmentItemLotId'],
        lotId: row['lotId'],
        binId: row['binId'],
        qty: row['qty'],
        expiresAt:
          typeof row['expiresAt'] === 'string'
            ? new Date(row['expiresAt'])
            : null,
      };
    });
  };

  protected quantity(qty: number): void {
    if (!Number.isSafeInteger(qty) || qty <= 0)
      throw inventoryError(
        'INVALID_QUANTITY',
        'Quantity must be a positive integer.',
      );
  }

  private async lockLotMetadata(
    tx: Prisma.TransactionClient,
    tenantId: string,
    lotId: string,
  ): Promise<void> {
    await tx.$queryRaw`SELECT l.id FROM product_lots l JOIN products p ON p.id=l.product_id AND p.tenant_id=l.tenant_id WHERE l.id=${lotId}::uuid AND l.tenant_id=${tenantId}::uuid FOR SHARE OF l,p`;
  }

  private async receivingCapacity(
    tx: Prisma.TransactionClient,
    command: ReceiveStockCommand,
    stock: InventoryStock,
    quantity: number,
  ): Promise<void> {
    if (
      !stock.binId ||
      stock.unitWeightG === null ||
      stock.unitVolumeM3 === null
    )
      throw inventoryError(
        'INVALID_RECEIPT',
        'Physical unit measurements are required.',
      );
    // receive() already holds this bin and the lot/product metadata locks.
    const [bin] = await readReceivingBins(
      tx,
      command.warehouseId,
      command.tenantId,
      Prisma.sql`AND b.id=${stock.binId}::uuid`,
    );
    if (!bin)
      throw inventoryError(
        'INVALID_BIN',
        'The receiving bin is no longer available.',
      );
    const blocker = receivingBinBlocker(
      bin,
      stock.unitWeightG,
      stock.unitVolumeM3,
      quantity,
      stock.stockState === 'QUARANTINE',
    );
    if (blocker === 'WEIGHT' || blocker === 'VOLUME')
      throw inventoryError(
        'BIN_CAPACITY_EXCEEDED',
        'The selected receiving bin has insufficient weight or volume capacity.',
        {
          binId: bin.id,
          binCode: bin.code,
          reason: blocker,
          requiredWeightG: new Prisma.Decimal(stock.unitWeightG)
            .mul(quantity)
            .toFixed(0),
          requiredVolumeM3: stock.unitVolumeM3.mul(quantity).toFixed(6),
          availableWeightG: bin.availableWeightG,
          availableVolumeM3: bin.availableVolumeM3,
        },
      );
    if (blocker)
      throw inventoryError(
        'INVALID_BIN',
        'The selected bin is not compatible with this receipt.',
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

  /** Check available capacity after acquiring the destination lock and converting any hold. */
  protected async assertBinSpace(
    tx: Prisma.TransactionClient,
    warehouseId: string,
    binId: string,
    qty: number,
    weight: number | null,
    volume: Prisma.Decimal | null,
  ): Promise<void> {
    const [result] = await tx.$queryRaw<{ fits: boolean | null }[]>`
      SELECT free_weight>=${qty}::numeric*${weight}::numeric
         AND free_volume>=${qty}::numeric*${volume}::numeric AS fits
      FROM public.orca_operational_bin_space(${warehouseId}::uuid,${binId}::uuid)
    `;
    if (!result?.fits) {
      throw inventoryError(
        'BIN_CAPACITY_EXCEEDED',
        'The destination bin does not have enough weight and volume capacity.',
      );
    }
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
