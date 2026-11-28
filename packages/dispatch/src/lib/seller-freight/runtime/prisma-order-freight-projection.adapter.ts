import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService, type OrcaDatabaseContext } from '@orca/db';

import type {
  ProjectedOrderChild,
  ProjectedSellerOrder,
  QuoteActor,
  Tier,
} from '../shared/entities';
import { OrderFreightProjectionPort } from '../shared/ports';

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
  readonly codAmountVnd: string;
  readonly customerShippingFeeVnd: string;
  readonly shippingFeePayer: 'SENDER' | 'RECIPIENT';
  readonly declaredValueVnd: string;
  readonly totalItemQty: number;
  readonly scopeFingerprint: string;
  readonly eligibleWarehouseIds: string[];
  readonly children: unknown;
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

    const rows = await this.db.withOrcaActor(context, (tx) =>
      tx.$queryRaw<SqlProjectedOrderRow[]>(
        Prisma.sql`SELECT "orderId", kind, status, version, "deliveryTier", "toProvinceCode", "toWardCode", "toDistrictCode", "collectionMode", "codAmountVnd", "customerShippingFeeVnd", "shippingFeePayer", "declaredValueVnd", "totalItemQty", "scopeFingerprint", "eligibleWarehouseIds", children FROM public.orca_seller_order_freight_projection(${validIds}::uuid[])`,
      ),
    );

    return rows.map((row): ProjectedSellerOrder => {
      const rawChildren = Array.isArray(row.children)
        ? (row.children as ProjectedOrderChild[])
        : [];
      const children = rawChildren.map((child) =>
        child.recordedFreight
          ? {
              ...child,
              recordedFreight: {
                ...child.recordedFreight,
                recordedAt: normalizeIsoTimestamp(
                  child.recordedFreight.recordedAt,
                ),
              },
            }
          : child,
      );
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
