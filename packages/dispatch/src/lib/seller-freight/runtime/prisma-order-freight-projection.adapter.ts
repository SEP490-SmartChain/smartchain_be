import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService, type OrcaDatabaseContext } from '@orca/db';

import type {
  ParcelDimensions,
  ProjectedOrderChild,
  ProjectedSellerOrder,
  QuoteActor,
  SellerReviewFreight,
  Tier,
} from '../shared/entities';
import { isValidParcelDimensions } from '../pricing/tier-quote-evaluator';
import { OrderFreightProjectionPort } from '../shared/ports';

interface SqlParcelSkuRow {
  readonly fulfillmentOrderId: string;
  readonly qty: number;
  readonly weightG: number;
  readonly lengthCm: string | number;
  readonly widthCm: string | number;
  readonly heightCm: string | number;
}

export function estimateParcelFromSkuItems(
  items: readonly Omit<SqlParcelSkuRow, 'fulfillmentOrderId'>[],
): ParcelDimensions | null {
  if (items.length === 0) return null;
  let itemCount = 0;
  let weightG = 0;
  let maxLong = 0;
  let maxMid = 0;
  let maxShort = 0;
  let stackedShort = 0;
  let totalVolume = 0;

  for (const item of items) {
    const qty = Number(item.qty);
    const w = Number(item.weightG);
    const l = Number(item.lengthCm);
    const wi = Number(item.widthCm);
    const h = Number(item.heightCm);
    if (
      !Number.isSafeInteger(qty) ||
      qty < 1 ||
      !Number.isFinite(w) ||
      w <= 0 ||
      !Number.isFinite(l) ||
      l <= 0 ||
      !Number.isFinite(wi) ||
      wi <= 0 ||
      !Number.isFinite(h) ||
      h <= 0
    ) {
      return null;
    }
    itemCount += qty;
    weightG += qty * w;
    const dims = [l, wi, h].sort((a, b) => a - b);
    const short = dims[0] ?? 0;
    const mid = dims[1] ?? 0;
    const long = dims[2] ?? 0;
    if (long > maxLong) maxLong = long;
    if (mid > maxMid) maxMid = mid;
    if (short > maxShort) maxShort = short;
    stackedShort += qty * short;
    totalVolume += qty * l * wi * h;
  }

  let lengthCm: number;
  let widthCm: number;
  let heightCm: number;
  if (itemCount === 1) {
    const only = items[0]!;
    lengthCm = Math.ceil(Number(only.lengthCm));
    widthCm = Math.ceil(Number(only.widthCm));
    heightCm = Math.ceil(Number(only.heightCm));
  } else if (stackedShort <= Math.max(maxLong, maxMid) * 2) {
    lengthCm = Math.ceil(maxLong);
    widthCm = Math.ceil(maxMid);
    heightCm = Math.ceil(stackedShort);
  } else {
    const cube = Math.ceil(Math.cbrt(totalVolume));
    lengthCm = Math.max(Math.ceil(maxLong), cube);
    widthCm = Math.max(Math.ceil(maxMid), cube);
    heightCm = Math.max(
      Math.ceil(maxShort),
      Math.ceil(totalVolume / (lengthCm * widthCm)),
    );
  }

  const parcel: ParcelDimensions = {
    weightG: Math.ceil(weightG),
    lengthCm,
    widthCm,
    heightCm,
    itemCount,
  };
  return isValidParcelDimensions(parcel) ? parcel : null;
}

interface SqlProjectedOrderRow {
  readonly orderId: string;
  readonly kind: 'SALES' | 'WITHDRAWAL';
  readonly status: string;
  readonly version: number;
  readonly deliveryTier: string;
  readonly toProvinceCode: string;
  readonly toWardCode: string;
  readonly toDistrictCode: string | null;
  readonly collectionMode: string | null;
  readonly isAutoCod: boolean | null;
  readonly dispatchMode: 'AUTO' | 'SELLER_REVIEW' | null;
  readonly codAmountVnd: string;
  readonly customerShippingFeeVnd: string;
  readonly shippingFeePayer: 'SENDER' | 'RECIPIENT';
  readonly declaredValueVnd: string;
  readonly totalItemQty: number;
  readonly scopeFingerprint: string;
  readonly eligibleWarehouseIds: string[];
  readonly children: unknown;
  readonly reviewsByParcel?: Record<string, SellerReviewFreight> | null;
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizeIsoTimestamp(value: string): string {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : value;
}

function normalizeTier(raw: string): Tier {
  if (raw === 'EXPRESS' || raw === 'BALANCED' || raw === 'ECONOMY') {
    return raw;
  }
  return 'ECONOMY';
}

function buildSourceRevision(
  row: SqlProjectedOrderRow,
  children: readonly ProjectedOrderChild[],
): string {
  const payload = JSON.stringify([
    row.orderId,
    row.version,
    row.status,
    row.deliveryTier,
    row.toProvinceCode,
    row.toWardCode,
    row.collectionMode,
    row.isAutoCod,
    row.codAmountVnd,
    row.customerShippingFeeVnd,
    row.shippingFeePayer,
    row.declaredValueVnd,
    row.totalItemQty,
    row.scopeFingerprint,
    children.map((c) => [
      c.fulfillmentOrderId,
      c.version,
      c.status,
      c.warehouseId,
      c.warehouseActive,
      c.packing?.id ?? null,
      c.packing?.version ?? null,
      c.outboundShipment.fingerprint,
      c.recordedFreight?.billableEventId ?? null,
      ...(c.sellerReviewFreight ? [c.sellerReviewFreight] : []),
    ]),
  ]);
  return createHash('sha256').update(payload).digest('hex').slice(0, 16);
}

@Injectable()
export class PrismaOrderFreightProjectionAdapter
  implements OrderFreightProjectionPort
{
  constructor(private readonly db: PrismaService) {}

  async project(
    actor: QuoteActor,
    orderIds: readonly string[],
    includeDispatchReview = false,
  ): Promise<readonly ProjectedSellerOrder[]> {
    const validIds = [
      ...new Set(orderIds.filter((id) => UUID_REGEX.test(id))),
    ].slice(0, 100);
    if (validIds.length === 0) {
      return [];
    }

    const context: OrcaDatabaseContext = {
      action: 'orders.read',
      actorScope: 'TENANT',
      tenantId: actor.tenantId,
      sellerUserId: actor.sellerUserId,
    };

    // Read the booking, ledger and approvals in one statement so transitions cannot mix snapshots.
    const reviewJoin = includeDispatchReview
      ? Prisma.sql`LEFT JOIN (
          SELECT "orderId", jsonb_object_agg("fulfillmentOrderId", freight) AS "reviewsByParcel"
          FROM public.orca_seller_parcel_freight_reviews(${validIds}::uuid[])
          GROUP BY "orderId"
        ) reviews ON reviews."orderId" = projection."orderId"`
      : Prisma.empty;
    const { rows, skuRows } = await this.db.withOrcaActor(
      context,
      async (tx) => {
        const projected = await tx.$queryRaw<SqlProjectedOrderRow[]>(
          Prisma.sql`
            SELECT projection.*, (o.excel_ship_policy = 'CUSTOMER_CARRIER_QUOTE') AS "isAutoCod",
                   o.dispatch_mode AS "dispatchMode"
                   ${includeDispatchReview ? Prisma.sql`, reviews."reviewsByParcel"` : Prisma.empty}
            FROM public.orca_seller_order_freight_projection(${validIds}::uuid[]) projection
            JOIN public.orders o ON o.id = projection."orderId" AND o.tenant_id = ${actor.tenantId}::uuid
            ${reviewJoin}
          `,
        );
        const skuEstimates = projected.some(
          (row) => row.dispatchMode === 'SELLER_REVIEW',
        )
          ? await tx.$queryRaw<SqlParcelSkuRow[]>(
              Prisma.sql`
                SELECT * FROM public.orca_seller_parcel_sku_estimates(${validIds}::uuid[])
              `,
            )
          : [];
        return { rows: projected, skuRows: skuEstimates };
      },
    );

    const skuItemsByParcel = new Map<string, SqlParcelSkuRow[]>();
    for (const sku of skuRows) {
      const list = skuItemsByParcel.get(sku.fulfillmentOrderId) ?? [];
      list.push(sku);
      skuItemsByParcel.set(sku.fulfillmentOrderId, list);
    }

    return rows.map((row): ProjectedSellerOrder => {
      const rawChildren = Array.isArray(row.children)
        ? (row.children as ProjectedOrderChild[])
        : [];
      const children = rawChildren.map((child) => {
        const sellerReviewFreight =
          row.reviewsByParcel?.[child.fulfillmentOrderId];
        const skuItems = skuItemsByParcel.get(child.fulfillmentOrderId);
        const estimatedParcel = skuItems
          ? estimateParcelFromSkuItems(skuItems)
          : undefined;
        return {
          ...child,
          ...(sellerReviewFreight ? { sellerReviewFreight } : {}),
          ...(estimatedParcel !== undefined ? { estimatedParcel } : {}),
          ...(child.recordedFreight
            ? {
                recordedFreight: {
                  ...child.recordedFreight,
                  recordedAt: normalizeIsoTimestamp(
                    child.recordedFreight.recordedAt,
                  ),
                },
              }
            : {}),
        };
      });
      return {
        orderId: row.orderId,
        kind: row.kind,
        status: row.status,
        version: row.version,
        deliveryTier: normalizeTier(row.deliveryTier),
        toProvinceCode: row.toProvinceCode,
        toWardCode: row.toWardCode,
        toDistrictCode: row.toDistrictCode,
        collectionMode: row.collectionMode,
        isAutoCod: row.isAutoCod === true,
        dispatchMode: row.dispatchMode,
        codAmountVnd: row.codAmountVnd,
        customerShippingFeeVnd: row.customerShippingFeeVnd,
        shippingFeePayer: row.shippingFeePayer,
        declaredValueVnd: row.declaredValueVnd,
        totalItemQty: row.totalItemQty,
        sourceRevision: buildSourceRevision(row, children),
        eligibleWarehouseIds: Array.isArray(row.eligibleWarehouseIds)
          ? row.eligibleWarehouseIds
          : [],
        children,
      };
    });
  }
}
