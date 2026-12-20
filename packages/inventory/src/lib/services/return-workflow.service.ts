import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService, type OrcaRlsContext } from '@orca/db';
import {
  EvidenceStorage,
  RealtimeEventBusPort,
  shipmentLabelKey,
} from '@orca/shared';
import { InventoryClock } from '../adapters/inventory-clock';
import { inventoryError } from '../domain/inventory-operation.errors';
import { matchesReturnParcelScan } from '../domain/return-parcel-scan';
import {
  assertReturnQuantity,
  assertReturnWindow,
  RETURN_QC_HOURS,
} from '../domain/return-rules';
import {
  estimateReverseParcel,
  type ReverseParcel,
} from '../domain/reverse-parcel-estimate';
import {
  assertWorkflowVersion,
  workflowEvidenceObject,
  workflowJournal,
  workflowReason,
  workflowRole,
  workflowStorage,
} from '../domain/workflow-command';
import { WorkflowEvidenceDto } from '../dto/inventory-workflow.dto';
import {
  ReturnAuthorizeDto,
  ReturnCancelDto,
  ReturnArrivalDto,
  ReturnInspectDto,
  ReturnPickupDto,
  ReturnRequestDto,
  ReturnReviewDto,
} from '../dto/return-workflow.dto';

const INCLUDE = {
  orcaReturnLineReturnOrderId: {
    include: {
      orcaFulfillmentItemLot: {
        select: {
          lotId: true,
          productId: true,
          orcaLot: { select: { lotCode: true } },
          orcaProduct: { select: { sku: true } },
        },
      },
    },
  },
  orcaShipmentReturnOrderId: {
    orderBy: [{ active: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
    select: {
      id: true,
      active: true,
      direction: true,
      labelUrl: true,
      trackingNumber: true,
      bookingState: true,
      status: true,
      carrier: { select: { code: true } },
    },
  },
} satisfies Prisma.ReturnOrderInclude;

function returnPdfId(
  tenantId: string,
  shipment?: Prisma.ShipmentGetPayload<
    typeof INCLUDE.orcaShipmentReturnOrderId
  >,
) {
  if (
    !shipment?.active ||
    shipment.direction !== 'RETURN' ||
    shipment.status === 'CANCELLED'
  )
    return null;
  return shipment.labelUrl === shipmentLabelKey(tenantId, shipment.id, 'pdf')
    ? shipment.id
    : null;
}
@Injectable()
export class ReturnWorkflowService {
  constructor(
    private readonly db: PrismaService,
    private readonly clock: InventoryClock,
    @Optional() private readonly storage?: EvidenceStorage,
    @Optional()
    @Inject(RealtimeEventBusPort)
    private readonly realtime?: RealtimeEventBusPort,
  ) {}

  private run<T>(
    context: OrcaRlsContext,
    action: string,
    roles: readonly string[],
    work: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    if (context.action !== action)
      throw inventoryError('FORBIDDEN', 'The return action is not authorized.');
    return this.db.withOrcaContext(context, async (tx) => {
      await workflowRole(tx, context, roles);
      return work(tx);
    });
  }
  private async locked(
    tx: Prisma.TransactionClient,
    id: string,
    context: OrcaRlsContext,
  ) {
    await tx.$queryRaw`SELECT id FROM return_orders WHERE id=${id}::uuid AND origin_warehouse_id=${context.warehouseId}::uuid FOR UPDATE`;
    const row = await tx.returnOrder.findFirst({
      where: {
        id,
        originWarehouseId: context.warehouseId,
        ...(context.actorScope === 'TENANT'
          ? { tenantId: context.tenantId }
          : {}),
      },
      include: INCLUDE,
    });
    if (!row)
      throw inventoryError(
        'NOT_FOUND',
        'Return unavailable in the current scope.',
      );
    return row;
  }
  private async emit(
    tx: Prisma.TransactionClient,
    tenantId: string,
    wh: string,
    id: string,
    type: string,
  ): Promise<void> {
    await tx.outboxEvent.createMany({
      data: [
        {
          id: randomUUID(),
          tenantId,
          warehouseId: wh,
          ownerScope: 'TENANT',
          aggregateType: 'return',
          aggregateId: id,
          type,
          payload: { version: 1, returnOrderId: id },
        },
      ],
    });
  }
  async sellerWarehouses(context: OrcaRlsContext): Promise<{
    items: Array<{ id: string; code: string; name: string }>;
  }> {
    if (context.actorScope !== 'TENANT' || !context.tenantId) {
      throw inventoryError('FORBIDDEN', 'A seller scope is required.');
    }
    const tenantId = context.tenantId;
    return this.run(context, 'returns.read', ['SELLER_OWNER'], async (tx) => {
      const now = this.clock.now();
      const windowStart = new Date(now.getTime() - 7 * 86400000);
      const [returnOrigins, eligibleOrigins] = await Promise.all([
        tx.returnOrder.findMany({
          where: { tenantId },
          select: { originWarehouseId: true },
          distinct: ['originWarehouseId'],
        }),
        tx.fulfillmentOrder.findMany({
          where: {
            tenantId,
            shipments: {
              some: {
                tenantId,
                direction: 'OUTBOUND',
                deliveredAt: { gte: windowStart, lte: now },
              },
            },
          },
          select: { warehouseId: true },
          distinct: ['warehouseId'],
        }),
      ]);
      const ids = Array.from(
        new Set([
          ...returnOrigins.map((r) => r.originWarehouseId),
          ...eligibleOrigins.map((r) => r.warehouseId),
        ]),
      );
      if (ids.length === 0) {
        return { items: [] };
      }
      const items = await tx.warehouse.findMany({
        where: {
          id: { in: ids },
          ownershipScope: 'PLATFORM',
          deletedAt: null,
        },
        select: { id: true, code: true, name: true },
        orderBy: [{ code: 'asc' }, { id: 'asc' }],
      });
      return { items };
    });
  }
  async returnLabelKey(
    context: OrcaRlsContext,
    returnId: string,
    shipmentId: string,
  ) {
    return this.run(context, 'returns.read', ['SELLER_OWNER'], async (tx) => {
      if (
        context.actorScope !== 'TENANT' ||
        !context.tenantId ||
        !context.warehouseId
      )
        throw inventoryError(
          'FORBIDDEN',
          'Seller and warehouse scope required.',
        );
      const key = shipmentLabelKey(context.tenantId, shipmentId, 'pdf');
      const shipment = await tx.shipment.findFirst({
        where: {
          id: shipmentId,
          tenantId: context.tenantId,
          warehouseId: context.warehouseId,
          returnOrderId: returnId,
          direction: 'RETURN',
          active: true,
          status: { not: 'CANCELLED' },
          labelUrl: key,
        },
        select: { id: true },
      });
      if (!shipment)
        throw inventoryError('NOT_FOUND', 'Return label unavailable.');
      return key;
    });
  }

  async list(context: OrcaRlsContext, cursor?: string) {
    return this.run(
      context,
      'returns.read',
      [
        'SELLER_OWNER',
        'OPS_DISPATCHER',
        'WAREHOUSE_MANAGER',
        'WAREHOUSE_STAFF',
      ],
      async (tx) => {
        const rows = await tx.returnOrder.findMany({
          where: {
            originWarehouseId: context.warehouseId,
            ...(context.actorScope === 'TENANT'
              ? { tenantId: context.tenantId }
              : {}),
            ...(cursor ? { id: { gt: cursor } } : {}),
          },
          orderBy: { id: 'asc' },
          take: 51,
          include: INCLUDE,
        });
        const movements = await tx.inventoryTransaction.findMany({
          where: {
            type: 'RETURN',
            refType: 'return_line',
            refId: {
              in: rows
                .slice(0, 50)
                .flatMap((r) => r.orcaReturnLineReturnOrderId.map((l) => l.id)),
            },
          },
          select: { refId: true, stockId: true },
          take: 5000,
        });
        const noticeStates = await tx.$queryRaw<
          { returnId: string; state: string }[]
        >`SELECT * FROM public.orca_warehouse_return_notice_states(${rows.slice(0, 50).map((r) => r.id)}::uuid[])`;
        const notices = new Map(noticeStates.map((n) => [n.returnId, n.state]));
        const targets = new Map(movements.map((m) => [m.refId, m.stockId]));
        return {
          items: rows.slice(0, 50).map((r) => ({
            id: r.id,
            version: r.version,
            fulfillmentOrderId: r.fulfillmentOrderId,
            kind: r.returnKind,
            status: r.status,
            reason: r.reason,
            requestedAt: r.requestedAt.toISOString(),
            arrivedAt: r.arrivedAt?.toISOString() ?? null,
            inspectionDueAt: r.inspectionDueAt?.toISOString() ?? null,
            inspectionOverdue:
              !!r.inspectionDueAt &&
              r.inspectionDueAt < this.clock.now() &&
              r.orcaReturnLineReturnOrderId.some((l) => !l.inspectedAt),
            reverseBookingState:
              r.orcaShipmentReturnOrderId[0]?.bookingState ?? null,
            reverseTrackingNumber:
              r.orcaShipmentReturnOrderId[0]?.trackingNumber ?? null,
            reverseCarrierCode:
              r.orcaShipmentReturnOrderId[0]?.carrier.code ?? null,
            reverseLabelShipmentId:
              context.actorScope === 'TENANT'
                ? returnPdfId(r.tenantId, r.orcaShipmentReturnOrderId[0])
                : null,
            reverseShipmentStatus:
              r.orcaShipmentReturnOrderId[0]?.status ?? null,
            warehouseNoticeStatus: notices.get(r.id) ?? null,
            lines: r.orcaReturnLineReturnOrderId.map((l) => ({
              id: l.id,
              sourceId: l.fulfillmentItemLotId,
              lotId: l.orcaFulfillmentItemLot.lotId,
              sku: l.orcaFulfillmentItemLot.orcaProduct.sku,
              lotCode: l.orcaFulfillmentItemLot.orcaLot.lotCode,
              requestedQty: l.requestedQty,
              receivedQty: l.receivedQty,
              restockedQty: l.restockedQty,
              quarantinedQty: l.quarantinedQty,
              classification: l.classification,
              reviewed: !!l.reviewedAt,
              hasEvidence: !!l.evidenceKey,
              targetStockId: targets.get(l.id) ?? null,
              reviewReason: l.reviewReason,
            })),
          })),
          nextCursor: rows.length > 50 ? rows[49]?.id : null,
        };
      },
    );
  }
  async bins(context: OrcaRlsContext) {
    return this.run(
      context,
      'returns.read',
      ['WAREHOUSE_STAFF', 'WAREHOUSE_MANAGER'],
      async (tx) => {
        const items = await tx.binLocation.findMany({
          where: {
            warehouseId: context.warehouseId,
            isActive: true,
            orcaZone: {
              isActive: true,
              zoneType: { in: ['STORAGE', 'QUARANTINE'] },
            },
          },
          orderBy: [{ code: 'asc' }, { id: 'asc' }],
          take: 501,
          select: {
            id: true,
            code: true,
            orcaZone: { select: { zoneType: true } },
          },
        });
        return {
          items: items.slice(0, 500).map((b) => ({
            id: b.id,
            code: b.code,
            zoneType: b.orcaZone.zoneType,
          })),
          truncated: items.length > 500,
        };
      },
    );
  }
  async eligible(context: OrcaRlsContext, cursor?: string) {
    return this.run(
      context,
      'returns.create',
      ['SELLER_OWNER', 'OPS_DISPATCHER'],
      async (tx) => {
        const rows = await tx.fulfillmentItemLot.findMany({
          where: {
            warehouseId: context.warehouseId,
            pickedQty: { gt: 0 },
            ...(context.actorScope === 'TENANT'
              ? { tenantId: context.tenantId }
              : {}),
            ...(cursor ? { id: { gt: cursor } } : {}),
            orcaFulfillmentItem: {
              fulfillmentOrder: {
                shipments: {
                  some: {
                    direction: 'OUTBOUND',
                    deliveredAt: {
                      gte: new Date(this.clock.now().getTime() - 7 * 86400000),
                      lte: this.clock.now(),
                    },
                  },
                },
              },
            },
          },
          orderBy: { id: 'asc' },
          take: 51,
          select: {
            id: true,
            pickedQty: true,
            orcaLot: { select: { lotCode: true } },
            orcaProduct: { select: { sku: true, name: true } },
            orcaFulfillmentItem: {
              select: {
                fulfillmentOrderId: true,
                fulfillmentOrder: {
                  select: {
                    sequenceNo: true,
                    parentOrder: { select: { externalOrderCode: true } },
                    shipments: {
                      where: {
                        direction: 'OUTBOUND',
                        deliveredAt: { not: null },
                      },
                      orderBy: { deliveredAt: 'desc' },
                      take: 1,
                      select: { deliveredAt: true },
                    },
                  },
                },
              },
            },
            orcaReturnLineFulfillmentItemLotId: {
              // A cancelled request releases its quantity back to the original parcel.
              where: { orcaReturnOrder: { status: { not: 'CANCELLED' } } },
              select: { requestedQty: true },
            },
          },
        });
        return {
          items: rows.slice(0, 50).map((l) => ({
            id: l.id,
            fulfillmentOrderId: l.orcaFulfillmentItem.fulfillmentOrderId,
            orderCode:
              l.orcaFulfillmentItem.fulfillmentOrder.parentOrder
                .externalOrderCode,
            parcelSequenceNo: l.orcaFulfillmentItem.fulfillmentOrder.sequenceNo,
            deliveredAt:
              l.orcaFulfillmentItem.fulfillmentOrder.shipments[0]?.deliveredAt?.toISOString() ??
              null,
            sku: l.orcaProduct.sku,
            productName: l.orcaProduct.name,
            lotCode: l.orcaLot.lotCode,
            remainingQty:
              l.pickedQty -
              l.orcaReturnLineFulfillmentItemLotId.reduce(
                (n, r) => n + r.requestedQty,
                0,
              ),
          })),
          nextCursor: rows.length > 50 ? rows[49]?.id : null,
        };
      },
    );
  }
  /**
   * BR-47: the buyer usually hands the return over where the parcel was delivered, so
   * the request form starts from the original recipient. Served one parcel at a time,
   * only inside the open return window, never in the eligible list.
   */
  async pickupDefault(
    context: OrcaRlsContext,
    fulfillmentOrderId: string,
  ): Promise<ReturnPickupDto> {
    return this.run(
      context,
      'returns.create',
      ['SELLER_OWNER', 'OPS_DISPATCHER'],
      async (tx) => {
        const child = await tx.fulfillmentOrder.findFirst({
          where: {
            id: fulfillmentOrderId,
            warehouseId: context.warehouseId,
            ...(context.actorScope === 'TENANT'
              ? { tenantId: context.tenantId }
              : {}),
          },
          select: {
            shipments: {
              where: { direction: 'OUTBOUND', deliveredAt: { not: null } },
              orderBy: { deliveredAt: 'desc' },
              take: 1,
              select: { deliveredAt: true },
            },
            parentOrder: {
              select: {
                recipientName: true,
                recipientPhone: true,
                recipientAddress: true,
                toProvinceCode: true,
                toWardCode: true,
              },
            },
          },
        });
        if (!child)
          throw inventoryError('NOT_FOUND', 'Original parcel unavailable.');
        assertReturnWindow(
          child.shipments[0]?.deliveredAt ?? null,
          this.clock.now(),
        );
        const o = child.parentOrder;
        return {
          name: o.recipientName,
          phone: o.recipientPhone,
          address: o.recipientAddress,
          provinceCode: o.toProvinceCode,
          wardCode: o.toWardCode,
        };
      },
    );
  }
  async request(input: ReturnRequestDto, context: OrcaRlsContext) {
    workflowReason(input.reason);
    if (
      !input.lines?.length ||
      input.lines.length > 100 ||
      new Set(input.lines.map((l) => l.fulfillmentItemLotId)).size !==
        input.lines.length
    )
      throw inventoryError(
        'INVALID_SOURCE',
        'Choose each original item-lot once.',
      );
    const res = await this.run(
      context,
      'returns.create',
      ['SELLER_OWNER', 'OPS_DISPATCHER'],
      async (tx) => {
        const child = await tx.fulfillmentOrder.findFirst({
          where: {
            id: input.fulfillmentOrderId,
            warehouseId: context.warehouseId,
            ...(context.actorScope === 'TENANT'
              ? { tenantId: context.tenantId }
              : {}),
          },
          select: {
            id: true,
            tenantId: true,
            warehouseId: true,
            parentOrderId: true,
          },
        });
        if (!child)
          throw inventoryError('NOT_FOUND', 'Original parcel unavailable.');
        return workflowJournal(
          tx,
          context,
          child.tenantId,
          child.warehouseId,
          'return.request',
          input,
          async () => {
            await tx.$queryRaw`SELECT id FROM orders WHERE id=${child.parentOrderId}::uuid FOR UPDATE`;
            await tx.$queryRaw`SELECT id FROM fulfillment_orders WHERE id=${child.id}::uuid FOR UPDATE`;
            const delivered = await tx.shipment.findFirst({
              where: {
                tenantId: child.tenantId,
                fulfillmentOrderId: child.id,
                direction: 'OUTBOUND',
                deliveredAt: { not: null },
              },
              orderBy: { deliveredAt: 'desc' },
              select: { deliveredAt: true },
            });
            assertReturnWindow(
              delivered?.deliveredAt ?? null,
              this.clock.now(),
            );
            const id = randomUUID();
            const requestedUnits: { productId: string; qty: number }[] = [];
            for (const l of [...input.lines].sort((a, b) =>
              a.fulfillmentItemLotId.localeCompare(b.fulfillmentItemLotId),
            )) {
              await tx.$queryRaw`SELECT id FROM fulfillment_item_lots WHERE id=${l.fulfillmentItemLotId}::uuid AND tenant_id=${child.tenantId}::uuid FOR UPDATE`;
              const source = await tx.fulfillmentItemLot.findFirst({
                where: {
                  id: l.fulfillmentItemLotId,
                  tenantId: child.tenantId,
                  warehouseId: child.warehouseId,
                  orcaFulfillmentItem: { fulfillmentOrderId: child.id },
                },
              });
              if (!source)
                throw inventoryError(
                  'INVALID_SOURCE',
                  'Return lines must belong to the original parcel.',
                );
              const prior = await tx.returnLine.aggregate({
                where: {
                  tenantId: child.tenantId,
                  fulfillmentItemLotId: source.id,
                  orcaReturnOrder: { status: { not: 'CANCELLED' } },
                },
                _sum: { requestedQty: true },
              });
              assertReturnQuantity(
                l.qty,
                source.pickedQty,
                prior._sum.requestedQty ?? 0,
              );
              requestedUnits.push({ productId: source.productId, qty: l.qty });
            }
            const parcel = await this.reverseParcelEstimate(
              tx,
              child.tenantId,
              child.id,
              requestedUnits,
            );
            const requestedAt = this.clock.now();
            await tx.returnOrder.create({
              data: {
                id,
                tenantId: child.tenantId,
                fulfillmentOrderId: child.id,
                originWarehouseId: child.warehouseId,
                returnKind: 'POST_DELIVERY',
                status: parcel ? 'AUTHORIZED' : 'REQUESTED',
                requestedAt,
                reason: input.reason,
                pickupAddress: { ...input.pickup },
                externalReturnRef: `post:${input.operationId}`,
                ...(parcel
                  ? {
                      reverseParcel: { ...parcel },
                      autoAuthorizedAt: requestedAt,
                    }
                  : {}),
              },
            });
            for (const l of input.lines)
              await tx.returnLine.create({
                data: {
                  id: randomUUID(),
                  tenantId: child.tenantId,
                  warehouseId: child.warehouseId,
                  returnOrderId: id,
                  fulfillmentItemLotId: l.fulfillmentItemLotId,
                  requestedQty: l.qty,
                  receivedQty: 0,
                  restockedQty: 0,
                  quarantinedQty: 0,
                  disposedQty: 0,
                  classification: 'PENDING',
                  operationKey: `return:${id}:${l.fulfillmentItemLotId}`,
                },
              });
            await this.emit(
              tx,
              child.tenantId,
              child.warehouseId,
              id,
              'return.requested',
            );
            if (parcel)
              await this.emit(
                tx,
                child.tenantId,
                child.warehouseId,
                id,
                'return.reverse_requested',
              );
            return {
              id,
              version: 1,
              status: parcel ? 'AUTHORIZED' : 'REQUESTED',
            };
          },
        );
      },
    );
    void this.realtime?.publishWakeup('outbox_realtime').catch(() => undefined);
    if (res.status === 'AUTHORIZED') {
      void this.realtime
        ?.publishWakeup('dispatch_relay')
        .catch(() => undefined);
    }
    return res;
  }
  /** Declared reverse-parcel measurements from the packed original or catalog units. */
  private async reverseParcelEstimate(
    tx: Prisma.TransactionClient,
    tenantId: string,
    fulfillmentOrderId: string,
    requestedUnits: readonly { productId: string; qty: number }[],
  ): Promise<ReverseParcel | null> {
    // Sequential: queries share one interactive transaction connection.
    const packing = await tx.packingRecord.findFirst({
      where: { tenantId, fulfillmentOrderId },
      orderBy: { packedAt: 'desc' },
      select: {
        actualWeightG: true,
        actualLengthCm: true,
        actualWidthCm: true,
        actualHeightCm: true,
      },
    });
    const picked = await tx.fulfillmentItemLot.aggregate({
      where: {
        tenantId,
        orcaFulfillmentItem: { fulfillmentOrderId },
      },
      _sum: { pickedQty: true },
    });
    const products = await tx.product.findMany({
      where: {
        tenantId,
        id: { in: [...new Set(requestedUnits.map((u) => u.productId))] },
      },
      select: {
        id: true,
        weightG: true,
        lengthCm: true,
        widthCm: true,
        heightCm: true,
      },
    });
    const byId = new Map(products.map((p) => [p.id, p]));
    return estimateReverseParcel({
      parcelUnits: picked._sum.pickedQty ?? 0,
      packed: packing
        ? {
            weightG: packing.actualWeightG,
            lengthCm: packing.actualLengthCm.toNumber(),
            widthCm: packing.actualWidthCm.toNumber(),
            heightCm: packing.actualHeightCm.toNumber(),
          }
        : null,
      lines: requestedUnits.map((u) => {
        const product = byId.get(u.productId);
        return {
          qty: u.qty,
          unit: product
            ? {
                weightG: product.weightG,
                lengthCm: product.lengthCm.toNumber(),
                widthCm: product.widthCm.toNumber(),
                heightCm: product.heightCm.toNumber(),
              }
            : null,
        };
      }),
    });
  }
  async authorize(
    id: string,
    input: ReturnAuthorizeDto,
    context: OrcaRlsContext,
  ) {
    const res = await this.run(
      context,
      'returns.update',
      ['OPS_DISPATCHER'],
      async (tx) => {
        const r = await this.locked(tx, id, context);
        return workflowJournal(
          tx,
          context,
          r.tenantId,
          r.originWarehouseId,
          'return.authorize',
          { ...input, id },
          async () => {
            assertWorkflowVersion(r.version, input.expectedVersion);
            if (r.status !== 'REQUESTED' || context.actorScope !== 'PLATFORM')
              throw inventoryError(
                'INVALID_STATE',
                'An open request requires Ops authorization.',
              );
            const result = await tx.returnOrder.update({
              where: { id },
              data: {
                status: 'AUTHORIZED',
                reverseParcel: { ...input.parcel },
                authorizedByPlatformUserId: context.platformUserId,
                version: { increment: 1 },
              },
              select: { id: true, version: true, status: true },
            });
            await this.emit(
              tx,
              r.tenantId,
              r.originWarehouseId,
              id,
              'return.reverse_requested',
            );
            return result;
          },
        );
      },
    );
    void this.realtime?.publishWakeup('outbox_realtime').catch(() => undefined);
    void this.realtime?.publishWakeup('dispatch_relay').catch(() => undefined);
    return res;
  }
  /**
   * Seller withdrawal of an unreceived request. No operation-journal row is written: that table is
   * inventory-scoped and a seller may not write it. The row lock, expectedVersion and the one-way
   * transition to CANCELLED make a repeated or stale cancellation fail instead of double-applying.
   */
  async cancel(id: string, input: ReturnCancelDto, context: OrcaRlsContext) {
    return this.run(context, 'returns.update', ['SELLER_OWNER'], async (tx) => {
      const r = await this.locked(tx, id, context);
      assertWorkflowVersion(r.version, input.expectedVersion);
      if (
        !['REQUESTED', 'AUTHORIZED'].includes(r.status) ||
        r.arrivedAt ||
        context.actorScope !== 'TENANT'
      )
        throw inventoryError(
          'INVALID_STATE',
          'Only a request that has not arrived can be cancelled.',
        );
      const booked = await tx.shipment.count({
        where: { returnOrderId: id, direction: 'RETURN' },
      });
      if (booked > 0)
        throw inventoryError(
          'INVALID_STATE',
          'A reverse waybill is already booked for this return.',
        );
      return tx.returnOrder.update({
        where: { id },
        data: { status: 'CANCELLED', version: { increment: 1 } },
        select: { id: true, version: true, status: true },
      });
    });
  }
  async arrive(id: string, input: ReturnArrivalDto, context: OrcaRlsContext) {
    let scopeMeta: { tenantId: string; warehouseId: string } | null = null;
    const res = await this.run(
      context,
      'return_receipt.update',
      ['WAREHOUSE_STAFF'],
      async (tx) => {
        const r = await this.locked(tx, id, context);
        scopeMeta = { tenantId: r.tenantId, warehouseId: r.originWarehouseId };
        return workflowJournal(
          tx,
          context,
          r.tenantId,
          r.originWarehouseId,
          'return.arrive',
          { ...input, id },
          async () => {
            assertWorkflowVersion(r.version, input.expectedVersion);
            if (!['AUTHORIZED', 'IN_TRANSIT'].includes(r.status) || r.arrivedAt)
              throw inventoryError(
                'INVALID_STATE',
                'An expected parcel is required.',
              );
            const original = await tx.shipment.findFirst({
              where: {
                tenantId: r.tenantId,
                fulfillmentOrderId: r.fulfillmentOrderId,
                direction: 'OUTBOUND',
              },
              orderBy: { createdAt: 'desc' },
              select: { trackingNumber: true },
            });
            const reverseTrackingNumbers = r.orcaShipmentReturnOrderId.flatMap(
              (s) => (s.trackingNumber ? [s.trackingNumber] : []),
            );
            if (
              !matchesReturnParcelScan(input.parcelScan, {
                returnOrderId: r.id,
                reverseTrackingNumbers,
                originalTrackingNumber: original?.trackingNumber ?? null,
                isFailedDelivery: r.returnKind === 'FAILED_DELIVERY',
              })
            )
              throw inventoryError(
                'SCAN_MISMATCH',
                'Scan the expected return reference or waybill.',
              );
            const now = this.clock.now();
            return tx.returnOrder.update({
              where: { id },
              data: {
                status: 'ARRIVED',
                arrivedAt: now,
                inspectionDueAt: new Date(
                  now.getTime() + RETURN_QC_HOURS * 3600000,
                ),
                version: { increment: 1 },
              },
              select: { id: true, version: true, status: true },
            });
          },
        );
      },
    );
    const meta = scopeMeta as { tenantId: string; warehouseId: string } | null;
    if (meta) {
      void this.realtime
        ?.emitDomainSignal({
          dedupKey: `return-arrived:${id}`,
          topic: 'return.arrived',
          tenantId: meta.tenantId,
          warehouseId: meta.warehouseId,
          payload: {
            returnOrderId: id,
            status: res.status,
          },
        })
        .catch(() => undefined);
      void this.realtime
        ?.publishWakeup('outbox_realtime')
        .catch(() => undefined);
    }
    return res;
  }
  async evidence(
    id: string,
    lineId: string,
    input: WorkflowEvidenceDto,
    context: OrcaRlsContext,
  ) {
    await this.run(
      context,
      'return_qc.update',
      ['WAREHOUSE_STAFF'],
      async (tx) => {
        const r = await this.locked(tx, id, context);
        if (
          !r.arrivedAt ||
          !r.orcaReturnLineReturnOrderId.some(
            (l) =>
              l.id === lineId &&
              !l.reviewedAt &&
              !l.restockedQty &&
              !l.quarantinedQty,
          )
        )
          throw inventoryError(
            'INVALID_STATE',
            'An unreviewed received return line is required.',
          );
      },
    );
    return workflowStorage(this.storage).signUpload(
      workflowEvidenceObject(
        context.warehouseId ?? '',
        lineId,
        context.platformUserId ?? '',
        input,
      ),
    );
  }
  async inspect(id: string, input: ReturnInspectDto, context: OrcaRlsContext) {
    // Recheck live scope before the external evidence verification and again before commit.
    await this.run(context, 'return_qc.update', ['WAREHOUSE_STAFF'], (tx) =>
      this.locked(tx, id, context),
    );
    const evidence = workflowEvidenceObject(
      context.warehouseId ?? '',
      input.lineId,
      context.platformUserId ?? '',
      input.evidence,
    );
    await workflowStorage(this.storage).verify(evidence);
    let inspectMeta: { tenantId: string; warehouseId: string } | null = null;
    const res = await this.run(
      context,
      'return_qc.update',
      ['WAREHOUSE_STAFF'],
      async (tx) => {
        const r = await this.locked(tx, id, context);
        inspectMeta = {
          tenantId: r.tenantId,
          warehouseId: r.originWarehouseId,
        };
        return workflowJournal(
          tx,
          context,
          r.tenantId,
          r.originWarehouseId,
          'return.inspect',
          { ...input, id },
          async () => {
            assertWorkflowVersion(r.version, input.expectedVersion);
            const l = r.orcaReturnLineReturnOrderId.find(
              (l) => l.id === input.lineId,
            );
            if (
              !r.arrivedAt ||
              !l ||
              l.reviewedAt ||
              l.restockedQty ||
              l.quarantinedQty ||
              !['ARRIVED', 'INSPECTING', 'REVIEW_PENDING'].includes(r.status)
            )
              throw inventoryError(
                'INVALID_STATE',
                'Received, unreviewed return required.',
              );
            assertReturnQuantity(input.receivedQty, l.requestedQty, 0);
            await tx.returnLine.update({
              where: { id: l.id },
              data: {
                receivedQty: input.receivedQty,
                classification: input.classification,
                inspectedByPlatformUserId: context.platformUserId,
                inspectedAt: this.clock.now(),
                evidenceKey: evidence.objectKey,
                evidenceMetadata: { ...evidence },
                reviewReason: null,
              },
            });
            return tx.returnOrder.update({
              where: { id },
              data: { status: 'REVIEW_PENDING', version: { increment: 1 } },
              select: { id: true, version: true, status: true },
            });
          },
        );
      },
    );
    const meta = inspectMeta as {
      tenantId: string;
      warehouseId: string;
    } | null;
    if (meta) {
      void this.realtime
        ?.emitDomainSignal({
          dedupKey: `return-inspected:${id}:${input.lineId}`,
          topic: 'return.inspected',
          tenantId: meta.tenantId,
          warehouseId: meta.warehouseId,
          payload: {
            returnOrderId: id,
            lineId: input.lineId,
            classification: input.classification,
            status: res.status,
          },
        })
        .catch(() => undefined);
    }
    return res;
  }
  async review(id: string, input: ReturnReviewDto, context: OrcaRlsContext) {
    workflowReason(input.reason);
    let reviewMeta: { tenantId: string; warehouseId: string } | null = null;
    const res = await this.run(
      context,
      'return_review.update',
      ['WAREHOUSE_MANAGER'],
      async (tx) => {
        const r = await this.locked(tx, id, context);
        reviewMeta = { tenantId: r.tenantId, warehouseId: r.originWarehouseId };
        return workflowJournal(
          tx,
          context,
          r.tenantId,
          r.originWarehouseId,
          'return.review',
          { ...input, id },
          async () => {
            assertWorkflowVersion(r.version, input.expectedVersion);
            const l = r.orcaReturnLineReturnOrderId.find(
              (l) => l.id === input.lineId,
            );
            if (
              !l?.inspectedAt ||
              !l.evidenceKey ||
              l.classification === 'PENDING' ||
              l.reviewedAt ||
              l.restockedQty ||
              l.quarantinedQty ||
              l.inspectedByPlatformUserId === context.platformUserId
            )
              throw inventoryError(
                'APPROVAL_REQUIRED',
                'Independent Manager review of evidenced inspection is required.',
              );
            await tx.returnLine.update({
              where: { id: l.id },
              data:
                input.decision === 'APPROVE'
                  ? {
                      reviewedAt: this.clock.now(),
                      reviewedByPlatformUserId: context.platformUserId,
                      reviewReason: input.reason,
                    }
                  : {
                      classification: 'PENDING',
                      inspectedAt: null,
                      reviewReason: input.reason,
                    },
            });
            return tx.returnOrder.update({
              where: { id },
              data: { version: { increment: 1 } },
              select: { id: true, version: true, status: true },
            });
          },
        );
      },
    );
    const meta = reviewMeta as { tenantId: string; warehouseId: string } | null;
    if (meta) {
      void this.realtime
        ?.emitDomainSignal({
          dedupKey: `return-reviewed:${id}:${input.lineId}:${res.version}`,
          topic: 'return.reviewed',
          tenantId: meta.tenantId,
          warehouseId: meta.warehouseId,
          payload: {
            returnOrderId: id,
            lineId: input.lineId,
            decision: input.decision,
            status: res.status,
          },
        })
        .catch(() => undefined);
    }
    return res;
  }
  async download(id: string, lineId: string, context: OrcaRlsContext) {
    const object = await this.run(
      context,
      'returns.read',
      [
        'SELLER_OWNER',
        'OPS_DISPATCHER',
        'WAREHOUSE_MANAGER',
        'WAREHOUSE_STAFF',
      ],
      async (tx) => {
        const r = await this.locked(tx, id, context),
          l = r.orcaReturnLineReturnOrderId.find((l) => l.id === lineId);
        if (!l?.evidenceMetadata || !l.inspectedByPlatformUserId)
          throw inventoryError(
            'NOT_FOUND',
            'Private inspection evidence unavailable.',
          );
        const meta = l.evidenceMetadata;
        if (
          typeof meta !== 'object' ||
          Array.isArray(meta) ||
          (meta['contentType'] !== 'image/png' &&
            meta['contentType'] !== 'image/jpeg' &&
            meta['contentType'] !== 'image/webp') ||
          typeof meta['sha256'] !== 'string' ||
          typeof meta['fileSizeBytes'] !== 'number'
        )
          throw inventoryError(
            'INVALID_EVIDENCE',
            'Evidence metadata is invalid.',
          );
        const object = workflowEvidenceObject(
          r.originWarehouseId,
          l.id,
          l.inspectedByPlatformUserId,
          {
            contentType: meta['contentType'],
            sha256: meta['sha256'],
            fileSizeBytes: meta['fileSizeBytes'],
          },
        );
        if (object.objectKey !== l.evidenceKey)
          throw inventoryError(
            'INVALID_EVIDENCE',
            'Evidence identity differs from its recorded source.',
          );
        return object;
      },
    );
    return workflowStorage(this.storage).signDownload(object.objectKey);
  }
}
