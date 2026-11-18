import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

import { PrismaService, type OrcaDatabaseContext } from '@orca/db';
import { OrderAddressDirectory } from '@orca/catalog';
import { ApplicationError } from '@orca/shared';

import { orderIntakeError } from '../domain/order-intake.errors';
import type {
  SellerOrderDetail,
  SellerOrderPage,
  SellerOrderSummary,
} from '../domain/seller-order.types';
import type { OrderListQueryDto } from '../dto/order-list-query.dto';

const ORDER_SELECT = {
  kind: true,
  id: true,
  externalOrderCode: true,
  sourceChannel: true,
  status: true,
  createdAt: true,
  updatedAt: true,
  holdReason: true,
  version: true,
} as const satisfies Prisma.OrderSelect;
const MONEY_SELECT = {
  collectionMode: true,
  discountAmount: true,
  goodsPaidAmount: true,
  shippingChargeAmount: true,
  shippingPaidAmount: true,
  codAmount: true,
  totalAmount: true,
  declaredValue: true,
  customerShippingFee: true,
  shippingFeePayer: true,
  deliveryTier: true,
} as const satisfies Prisma.OrderSelect;

function summary(
  record: Prisma.OrderGetPayload<{
    select: typeof ORDER_SELECT & typeof MONEY_SELECT;
  }>,
  includeMoney: boolean,
): SellerOrderSummary {
  let paymentBreakdown: SellerOrderSummary['paymentBreakdown'] = null;
  if (includeMoney && record.discountAmount != null) {
    if (
      record.goodsPaidAmount == null ||
      record.shippingChargeAmount == null ||
      record.shippingPaidAmount == null
    )
      throw new Error('Incomplete persisted order payment snapshot.');
    paymentBreakdown = {
      discountAmount: record.discountAmount.toString(),
      goodsPaidAmount: record.goodsPaidAmount.toString(),
      shippingChargeAmount: record.shippingChargeAmount.toString(),
      shippingPaidAmount: record.shippingPaidAmount.toString(),
    };
  }
  return {
    kind: record.kind,
    id: record.id,
    externalOrderCode: record.externalOrderCode,
    sourceChannel: record.sourceChannel,
    status: record.status,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    holdReason: record.holdReason,
    version: record.version,
    ...(includeMoney
      ? {
          codAmount: record.codAmount.toString(),
          ...(record.collectionMode === 'DIRECT'
            ? { collectionMode: 'DIRECT' as const }
            : {}),
          totalAmount: record.totalAmount.toString(),
          declaredValue: record.declaredValue.toString(),
          customerShippingFee: record.customerShippingFee.toString(),
          shippingFeePayer: record.shippingFeePayer,
          deliveryTier: record.deliveryTier as
            | 'ECONOMY'
            | 'BALANCED'
            | 'EXPRESS',
          paymentBreakdown,
        }
      : {}),
  };
}

@Injectable()
export class SellerOrdersService {
  constructor(
    private readonly db: PrismaService,
    private readonly directory: OrderAddressDirectory,
  ) {}

  async list(
    context: OrcaDatabaseContext,
    query: OrderListQueryDto,
    includeMoney: boolean,
  ): Promise<SellerOrderPage> {
    const from = query.from ? new Date(query.from) : undefined;
    const to = query.to ? new Date(query.to) : undefined;
    if (from && to && from > to)
      throw orderIntakeError(
        'ORDERS.INVALID_DATE_RANGE',
        'VALIDATION',
        'The start date must precede the end date.',
      );
    return this.db.withOrcaActor(context, async (tx) => {
      const where: Prisma.OrderWhereInput = {
        tenantId: context.tenantId,
        ...(query.status ? { status: query.status } : {}),
        ...(query.channel ? { sourceChannel: query.channel } : {}),
        ...(query.q?.trim()
          ? {
              externalOrderCode: {
                contains: query.q.trim(),
                mode: 'insensitive' as const,
              },
            }
          : {}),
        ...(from || to ? { createdAt: { gte: from, lte: to } } : {}),
      };
      if (query.cursor) {
        const cursor = await tx.order.findFirst({
          where: { ...where, id: query.cursor },
          select: { id: true },
        });
        if (!cursor)
          throw orderIntakeError(
            'ORDERS.INVALID_CURSOR',
            'VALIDATION',
            'Reload the order list before continuing.',
          );
      }
      const records = await tx.order.findMany({
        where,
        select: { ...ORDER_SELECT, ...(includeMoney ? MONEY_SELECT : {}) },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: query.limit + 1,
        ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
      });
      const items = records
        .slice(0, query.limit)
        .map((record) => summary(record, includeMoney));
      const hasNext = records.length > query.limit;
      return {
        items,
        pagination: {
          limit: query.limit,
          hasNext,
          nextCursor: hasNext ? (items.at(-1)?.id ?? null) : null,
        },
      };
    });
  }

  async detail(
    context: OrcaDatabaseContext,
    id: string,
    includeMoney: boolean,
  ): Promise<SellerOrderDetail> {
    // Viewing an existing order remains available during a provider outage.
    const addressNames = includeMoney
      ? await this.addressNames()
      : new Map<string, string>();
    return this.db.withOrcaActor(context, async (tx) => {
      const order = await tx.order.findFirst({
        where: { id, tenantId: context.tenantId },
        select: {
          ...ORDER_SELECT,
          ...(includeMoney
            ? {
                ...MONEY_SELECT,
                recipientName: true,
                recipientPhone: true,
                recipientAddress: true,
                toProvinceCode: true,
                toWardCode: true,
                deliveryNote: true,
              }
            : {}),
          items: {
            select: {
              productId: true,
              skuSnapshot: true,
              productNameSnapshot: true,
              qty: true,
              ...(includeMoney ? { unitPrice: true } : {}),
            },
          },
          statusHistory: {
            select: {
              fromStatus: true,
              toStatus: true,
              reason: true,
              changedAt: true,
            },
            orderBy: [{ changedAt: 'asc' }, { id: 'asc' }],
            take: 200,
          },
        },
      });
      if (!order)
        throw orderIntakeError(
          'ORDERS.NOT_FOUND',
          'NOT_FOUND',
          'The order was not found in your seller account.',
        );
      // A seller read model spans execution/shipment resources; each query keeps its own RLS action.
      await PrismaService.applyOrcaContext(tx, {
        ...context,
        action: 'execution.read',
      });
      const children = await tx.fulfillmentOrder.findMany({
        where: { parentOrderId: id, tenantId: context.tenantId },
        orderBy: { sequenceNo: 'asc' },
        take: 100,
        select: {
          id: true,
          warehouseId: true,
          sequenceNo: true,
          status: true,
          ...(includeMoney ? { codAmount: true } : {}),
          items: { select: { productId: true, qty: true } },
          orcaPackingRecordFulfillmentOrderId: {
            select: { id: true, actualWeightG: true },
            take: 1,
          },
        },
      });
      await PrismaService.applyOrcaContext(tx, {
        ...context,
        action: 'shipment.read',
      });
      const shipments = await tx.shipment.findMany({
        where: {
          tenantId: context.tenantId,
          fulfillmentOrderId: { in: children.map((child) => child.id) },
        },
        select: {
          id: true,
          fulfillmentOrderId: true,
          trackingNumber: true,
          status: true,
          bookingState: true,
          active: true,
          direction: true,
        },
        take: 300,
      });
      const shipmentIds = shipments.map((shipment) => shipment.id);
      const latestTrackingEvents = shipmentIds.length
        ? await tx.$queryRaw<
            {
              shipment_id: string;
              standard_status: string;
              event_time: Date;
              is_applied: boolean;
            }[]
          >`
            SELECT DISTINCT ON (shipment_id)
              shipment_id::text, standard_status, event_time, is_applied
            FROM public.tracking_events
            WHERE tenant_id = ${context.tenantId}::uuid
              AND shipment_id = ANY(${shipmentIds}::uuid[])
            ORDER BY shipment_id, event_time DESC, id DESC
          `
        : [];
      const latestTrackingByShipment = new Map(
        latestTrackingEvents.map((event) => [
          event.shipment_id,
          {
            standardStatus: event.standard_status,
            eventTime: event.event_time,
            isApplied: event.is_applied,
          },
        ]),
      );
      const shipmentProgress = shipments.map((shipment) => ({
        ...shipment,
        latestEvent: latestTrackingByShipment.get(shipment.id) ?? null,
      }));
      // Only names/codes for products already belonging to this seller's visible order leave this read model.
      await PrismaService.applyOrcaContext(tx, {
        ...context,
        action: 'orders.read',
      });
      const products = await tx.product.findMany({
        where: {
          tenantId: context.tenantId,
          id: {
            in: [
              ...new Set(
                [
                  ...order.items,
                  ...children.flatMap((child) => child.items),
                ].map((item) => item.productId),
              ),
            ],
          },
        },
        select: { id: true, sku: true, name: true },
      });
      const productNames = new Map(
        products.map((product) => [product.id, product]),
      );
      const [reminder] = await tx.$queryRaw<
        { reminder: boolean }[]
      >`SELECT public.orca_order_backorder_reminder(${id}::uuid) AS reminder`;
      const allocation = await tx.$queryRaw<
        {
          parcel_id: string;
          reason: string | null;
          rule_version: number | null;
          lots: {
            sku: string | null;
            lotCode: string;
            expiresOn: string | null;
            binCode: string;
            qty: number;
          }[];
        }[]
      >`SELECT * FROM public.orca_order_allocation(${id}::uuid)`;
      const allocationCosts = includeMoney
        ? await tx.$queryRaw<
            {
              parcel_id: string;
              extra_shipping_fee_vnd: string | null;
              saved_goods_value_vnd: string | null;
            }[]
          >`SELECT * FROM public.orca_order_total_cost(${id}::uuid)`
        : [];
      const locations = includeMoney
        ? await tx.adminDivision.findMany({
            where: {
              code: {
                in: [order.toProvinceCode, order.toWardCode].filter(
                  (code): code is string => typeof code === 'string',
                ),
              },
            },
            select: { code: true, name: true },
          })
        : [];
      const locationNames = new Map(
        locations.map((location) => [location.code, location.name]),
      );
      for (const [code, name] of addressNames) locationNames.set(code, name);
      await PrismaService.applyOrcaContext(tx, {
        ...context,
        action: 'warehouse.read',
      });
      const warehouses = await tx.warehouse.findMany({
        where: { id: { in: children.map((child) => child.warehouseId) } },
        select: { id: true, name: true },
        take: 100,
      });
      const warehouseNames = new Map(
        warehouses.map((warehouse) => [warehouse.id, warehouse.name]),
      );
      const lineNames = (id: string) => {
        const snapshot = order.items.find((item) => item.productId === id);
        return {
          sku: snapshot?.skuSnapshot ?? productNames.get(id)?.sku ?? null,
          productName:
            snapshot?.productNameSnapshot ?? productNames.get(id)?.name ?? null,
          identitySource:
            snapshot?.skuSnapshot != null
              ? ('SNAPSHOT' as const)
              : ('CURRENT_CATALOG' as const),
        };
      };
      return {
        ...summary(order, includeMoney),
        statusHistory: order.statusHistory,
        backorderReminder: reminder?.reminder === true,
        ...(includeMoney
          ? {
              recipientName: order.recipientName,
              recipientPhone: order.recipientPhone,
              recipientAddress: order.recipientAddress,
              deliveryNote: order.deliveryNote,
              toProvinceCode: order.toProvinceCode,
              toWardCode: order.toWardCode,
              provinceName: locationNames.get(order.toProvinceCode) ?? null,
              wardName: locationNames.get(order.toWardCode) ?? null,
            }
          : {}),
        items: order.items.map((item) => ({
          productId: item.productId,
          ...lineNames(item.productId),
          qty: item.qty,
          ...(includeMoney ? { unitPrice: item.unitPrice?.toString() } : {}),
        })),
        fulfillmentOrders: children.map((child) => ({
          id: child.id,
          warehouseId: child.warehouseId,
          warehouseName: warehouseNames.get(child.warehouseId) ?? null,
          sequenceNo: child.sequenceNo,
          status: child.status,
          allocation: {
            reason:
              allocation.find((a) => a.parcel_id === child.id)?.reason ?? null,
            ruleVersion:
              allocation.find((a) => a.parcel_id === child.id)?.rule_version ??
              null,
            lots: allocation.find((a) => a.parcel_id === child.id)?.lots ?? [],
          },
          ...(includeMoney ? { codAmount: child.codAmount?.toString() } : {}),
          ...(includeMoney &&
          allocationCosts.some((cost) => cost.parcel_id === child.id)
            ? {
                allocationCost: {
                  extraShippingFeeVnd:
                    allocationCosts.find((cost) => cost.parcel_id === child.id)
                      ?.extra_shipping_fee_vnd ?? null,
                  savedGoodsValueVnd:
                    allocationCosts.find((cost) => cost.parcel_id === child.id)
                      ?.saved_goods_value_vnd ?? null,
                  globalOptimum: false as const,
                },
              }
            : {}),
          items: child.items.map((item) => ({
            productId: item.productId,
            qty: item.qty,
            ...lineNames(item.productId),
          })),
          parcels: child.orcaPackingRecordFulfillmentOrderId,
          shipments: shipmentProgress.filter(
            (shipment) => shipment.fulfillmentOrderId === child.id,
          ),
        })),
      };
    });
  }
  private async addressNames(): Promise<Map<string, string>> {
    try {
      return new Map(
        (await this.directory.get()).map((row) => [row.code, row.name]),
      );
    } catch (error: unknown) {
      if (
        !(error instanceof ApplicationError) ||
        error.code !== 'CATALOG.ADDRESS_DIRECTORY_UNAVAILABLE'
      )
        throw error;
      return new Map();
    }
  }
}
