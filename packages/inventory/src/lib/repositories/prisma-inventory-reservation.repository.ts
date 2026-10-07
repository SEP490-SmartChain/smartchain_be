import { Injectable } from '@nestjs/common';
import {
  InventoryReservationStatus,
  InventoryTransactionType,
  Prisma,
} from '@prisma/client';

import { type OrcaRlsContext, PrismaService } from '@smartchain/db';

import {
  reservationReleaseForbidden,
  reservationStockMismatch,
} from '../domain/inventory-reservation.errors';
import {
  RESERVATIONS_RELEASED_EVENT_TYPE,
  RESERVATIONS_RELEASED_EVENT_VERSION,
  type ActiveReservation,
  type ActiveReservationListFilter,
  type ActiveReservationPage,
  type ReleaseReservationsCommand,
  type ReleaseReservationsOutcome,
  type ReleasedReservation,
  type ReservationSummary,
  type ReservationsReleasedEventV1,
} from '../domain/inventory-reservation.types';
import { InventoryReservationRepository } from './inventory-reservation.repository';

/** `ref_type` của dòng ledger sinh ra khi nhả một reservation (`ref_id` = id reservation). */
const RESERVATION_LEDGER_REF_TYPE = 'inventory_reservation';
/** `aggregate_type` của outbox — db.md §outbox_events: `order` / `shipment` / `inventory`. */
const INVENTORY_AGGREGATE_TYPE = 'inventory';

interface ClaimedReservation {
  readonly id: string;
  readonly stockId: string | null;
  readonly productId: string;
  readonly warehouseId: string;
  readonly qty: number;
}

/** Reservation còn giữ hàng: `ACTIVE` và chưa quá hạn tại `now`. */
function activeReservationWhere(
  tenantId: string,
  now: Date,
  fulfillmentOrderId?: string,
): Prisma.InventoryReservationWhereInput {
  return {
    tenantId,
    status: InventoryReservationStatus.ACTIVE,
    assignedAt: null,
    consumedQty: 0,
    expiresAt: { gt: now },
    ...(fulfillmentOrderId === undefined ? {} : { fulfillmentOrderId }),
  };
}

/** So sánh UUID theo thứ tự byte như PostgreSQL — cố định thứ tự khoá để tránh deadlock. */
function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function stockKey(row: { warehouseId: string; productId: string }): string {
  return `${row.warehouseId}:${row.productId}`;
}

const ACTIVE_RESERVATION_SELECT = {
  id: true,
  fulfillmentOrderId: true,
  productId: true,
  warehouseId: true,
  qty: true,
  createdAt: true,
  expiresAt: true,
  product: { select: { sku: true, name: true } },
  warehouse: { select: { code: true, name: true } },
  fulfillmentOrder: {
    select: {
      sequenceNo: true,
      parentOrder: { select: { externalOrderCode: true } },
    },
  },
} satisfies Prisma.InventoryReservationSelect;

type ActiveReservationRecord = Prisma.InventoryReservationGetPayload<{
  select: typeof ACTIVE_RESERVATION_SELECT;
}>;

const MS_PER_SECOND = 1000;

/**
 * Lõi nhả hàng + read model màn "View Active Reservation" (SRS Report 3 §3.10.2). Cột
 * "Parent Order #" của SRS buộc read model CHỈ ĐỌC `orders.external_order_code` và
 * `fulfillment_orders.sequence_no` qua quan hệ Prisma — ngoại lệ read model của
 * CODE-CONVENTIONS §3; mọi thao tác ghi đơn hàng vẫn thuộc package `orders`.
 */
@Injectable()
export class PrismaInventoryReservationRepository extends InventoryReservationRepository {
  constructor(private readonly db: PrismaService) {
    super();
  }

  override async list(
    tenantId: string,
    filter: ActiveReservationListFilter,
    now: Date,
    context: OrcaRlsContext,
  ): Promise<ActiveReservationPage> {
    const run = async (tx: Prisma.TransactionClient) => {
      const records = await tx.inventoryReservation.findMany({
        where: activeReservationWhere(tenantId, now, filter.fulfillmentOrderId),
        select: ACTIVE_RESERVATION_SELECT,
        orderBy: [{ expiresAt: 'asc' }, { id: 'asc' }],
        ...(filter.cursor === undefined
          ? {}
          : { cursor: { id: filter.cursor }, skip: 1 }),
        take: filter.limit + 1,
      });
      const hasNext = records.length > filter.limit;
      const page = records.slice(0, filter.limit);

      return {
        items: page.map((record) => this.toActiveReservation(record, now)),
        pagination: {
          limit: filter.limit,
          hasNext,
          nextCursor: hasNext ? (page.at(-1)?.id ?? null) : null,
        },
      };
    };

    return this.db.withOrcaContext(context, run);
  }

  override async summarize(
    tenantId: string,
    now: Date,
    context: OrcaRlsContext,
  ): Promise<ReservationSummary> {
    const run = async (tx: Prisma.TransactionClient) => ({
      activeReservations: await tx.inventoryReservation.count({
        where: activeReservationWhere(tenantId, now),
      }),
    });

    return this.db.withOrcaContext(context, run);
  }

  /**
   * Physical inventory mutation: RLS lets only a warehouse role with an active assignment write
   * `inventory`. The caller supplies the authenticated context (`inventory.update`); this method
   * must never invent one, because a Seller context here is denied by the database.
   */
  override async releaseActiveForFulfillmentOrder(
    command: ReleaseReservationsCommand,
    context: OrcaRlsContext,
  ): Promise<ReleaseReservationsOutcome> {
    return this.db.withOrcaContext(context, async (tx) => {
      const ownedCount = await tx.inventoryReservation.count({
        where: {
          tenantId: command.tenantId,
          fulfillmentOrderId: command.fulfillmentOrderId,
        },
      });
      if (ownedCount === 0) return { status: 'NOT_FOUND' };

      const claimed = await this.claimActiveReservations(tx, command);
      if (claimed.length === 0) return { status: 'NOT_ACTIVE' };

      const releasedReservations = await this.returnReservedStock(
        tx,
        command.tenantId,
        claimed,
        context,
      );
      await this.recordReleasedEvent(tx, command, releasedReservations);

      return { status: 'RELEASED', releasedReservations };
    });
  }

  /**
   * Claim có điều kiện theo thứ tự id. Request đến sau chờ khoá dòng reservation, đánh giá lại
   * `status = ACTIVE` sau khi request trước commit → `count = 0` → không trừ hàng lần hai.
   */
  private async claimActiveReservations(
    tx: Prisma.TransactionClient,
    command: ReleaseReservationsCommand,
  ): Promise<ClaimedReservation[]> {
    const where = activeReservationWhere(
      command.tenantId,
      command.now,
      command.fulfillmentOrderId,
    );
    const candidates = await tx.inventoryReservation.findMany({
      where,
      select: {
        id: true,
        stockId: true,
        productId: true,
        warehouseId: true,
        qty: true,
      },
      orderBy: { id: 'asc' },
    });

    const claimed: ClaimedReservation[] = [];
    for (const candidate of candidates) {
      const { count } = await tx.inventoryReservation.updateMany({
        where: { ...where, id: candidate.id },
        data: { status: InventoryReservationStatus.RELEASED },
      });
      if (count === 1) claimed.push(candidate);
    }
    if (claimed.length === 0 && candidates.length > 0) {
      // Every UPDATE matched nothing. A concurrent release leaves the rows non-ACTIVE; rows that
      // are still ACTIVE were never claimed by anyone, so RLS refused the write.
      const stillActive = await tx.inventoryReservation.count({
        where: { ...where, id: { in: candidates.map(({ id }) => id) } },
      });
      if (stillActive > 0) throw reservationReleaseForbidden();
    }
    return claimed;
  }

  /** Trừ `reserved_qty` theo thứ tự id dòng tồn và ghi một dòng ledger cho mỗi reservation. */
  private async returnReservedStock(
    tx: Prisma.TransactionClient,
    tenantId: string,
    claimed: readonly ClaimedReservation[],
    context: OrcaRlsContext,
  ): Promise<ReleasedReservation[]> {
    const stocks = await tx.inventoryStock.findMany({
      where: {
        tenantId,
        OR: claimed.map(({ stockId, warehouseId, productId }) => ({
          warehouseId,
          productId,
          ...(stockId === null
            ? { positionKind: 'LEGACY_UNMAPPED' as const }
            : { id: stockId, positionKind: 'LOT_BIN' as const }),
        })),
      },
      select: {
        id: true,
        warehouseId: true,
        productId: true,
        lotId: true,
        binId: true,
        positionKind: true,
      },
    });
    const steps = claimed
      .map((reservation) => {
        // Unmapped historical holds may only release their single historical position. Never
        // infer an ORCA lot/bin from warehouse × SKU when provenance is absent.
        const matches = stocks.filter(
          (stock) =>
            stockKey(stock) === stockKey(reservation) &&
            (reservation.stockId === null
              ? stock.positionKind === 'LEGACY_UNMAPPED'
              : stock.id === reservation.stockId),
        );
        const [stock] = matches;
        if (matches.length !== 1 || stock === undefined)
          throw reservationStockMismatch();
        return { reservation, stock, stockId: stock.id };
      })
      .sort(
        (a, b) =>
          compareIds(a.stockId, b.stockId) ||
          compareIds(a.reservation.id, b.reservation.id),
      );

    const released: ReleasedReservation[] = [];
    for (const { reservation, stock, stockId } of steps) {
      const after = await this.decrementReserved(
        tx,
        tenantId,
        stockId,
        reservation.qty,
      );
      await tx.inventoryTransaction.create({
        data: {
          tenantId,
          productId: reservation.productId,
          warehouseId: reservation.warehouseId,
          type: InventoryTransactionType.RELEASE,
          onHandDelta: 0,
          reservedDelta: -reservation.qty,
          onHandAfter: after.onHandQty,
          reservedAfter: after.reservedQty,
          refType: RESERVATION_LEDGER_REF_TYPE,
          refId: reservation.id,
          stockId,
          lotId: stock.lotId,
          binId: stock.binId,
          operationKey: `reservation-release:${reservation.id}`,
          actorScope: context.actorScope,
          ...(context.actorScope === 'PLATFORM'
            ? { actorPlatformUserId: context.platformUserId }
            : context.actorScope === 'TENANT'
              ? { actorUserId: context.sellerUserId }
              : { systemReference: context.jobId ?? context.systemJob }),
        },
      });
      released.push({
        reservationId: reservation.id,
        productId: reservation.productId,
        warehouseId: reservation.warehouseId,
        qty: reservation.qty,
        onHandQtyAfter: after.onHandQty,
        reservedQtyAfter: after.reservedQty,
        availableQtyAfter: after.availableQty,
      });
    }
    return released;
  }

  /**
   * Update nguyên tử kèm điều kiện `reserved_qty >= qty`: không read-modify-write, không bao giờ
   * ghi `available_qty` (cột sinh tự động). Không khớp → dữ liệu lệch → rollback toàn bộ.
   */
  private async decrementReserved(
    tx: Prisma.TransactionClient,
    tenantId: string,
    stockId: string,
    qty: number,
  ): Promise<{ onHandQty: number; reservedQty: number; availableQty: number }> {
    try {
      return await tx.inventoryStock.update({
        where: { id: stockId, tenantId, reservedQty: { gte: qty } },
        data: { reservedQty: { decrement: qty } },
        select: { onHandQty: true, reservedQty: true, availableQty: true },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2025'
      ) {
        throw reservationStockMismatch(error);
      }
      throw error;
    }
  }

  private async recordReleasedEvent(
    tx: Prisma.TransactionClient,
    command: ReleaseReservationsCommand,
    released: readonly ReleasedReservation[],
  ): Promise<void> {
    const payload: ReservationsReleasedEventV1 = {
      version: RESERVATIONS_RELEASED_EVENT_VERSION,
      tenantId: command.tenantId,
      actorUserId: command.actorUserId,
      fulfillmentOrderId: command.fulfillmentOrderId,
      reason: command.reason,
      reservations: released.map(
        ({ reservationId, productId, warehouseId, qty }) => ({
          reservationId,
          productId,
          warehouseId,
          qty,
        }),
      ),
      timestamp: command.now.toISOString(),
    };
    // A fulfillment order is bound to a single warehouse (composite FK on its reservations), so every
    // released reservation shares it. The outbox policy resolves warehouse scope from this column.
    const [first] = released;
    if (first === undefined) throw reservationStockMismatch();
    // createMany = INSERT without RETURNING: the producer may write outbox but RLS denies reading it back.
    await tx.outboxEvent.createMany({
      data: [
        {
          tenantId: command.tenantId,
          ownerScope: 'TENANT',
          warehouseId: first.warehouseId,
          aggregateType: INVENTORY_AGGREGATE_TYPE,
          aggregateId: command.fulfillmentOrderId,
          type: RESERVATIONS_RELEASED_EVENT_TYPE,
          // Prisma JSON input không nhận interface (không có index signature) — cùng cách iam ghi outbox.
          payload: payload as unknown as Prisma.InputJsonValue,
        },
      ],
    });
  }

  private toActiveReservation(
    record: ActiveReservationRecord,
    now: Date,
  ): ActiveReservation {
    // ACTIVE query and DB constraint require expiry; PICK_ASSIGNED is not in this read model.
    const expiresAt = record.expiresAt;
    if (expiresAt === null) {
      throw new Error('Active reservation is missing its required expiry.');
    }
    return {
      id: record.id,
      fulfillmentOrderId: record.fulfillmentOrderId,
      parentOrderCode: record.fulfillmentOrder.parentOrder.externalOrderCode,
      fulfillmentSequenceNo: record.fulfillmentOrder.sequenceNo,
      productId: record.productId,
      sku: record.product.sku,
      productName: record.product.name,
      warehouseId: record.warehouseId,
      warehouseCode: record.warehouse.code,
      warehouseName: record.warehouse.name,
      qty: record.qty,
      createdAt: record.createdAt,
      expiresAt,
      ttlRemainingSeconds: Math.max(
        0,
        Math.floor((expiresAt.getTime() - now.getTime()) / MS_PER_SECOND),
      ),
    };
  }
}
