import { Prisma } from '@prisma/client';
/** Same eligibility as the inventory summary, evaluated at the injected scan instant. */
export async function eligibleStock(
  tx: Prisma.TransactionClient,
  tenantId: string,
  productId: string,
  now: Date,
): Promise<Map<string, number>> {
  const rows = await tx.$queryRaw<
    { warehouseId: string; quantity: number }[]
  >(Prisma.sql`
    SELECT * FROM orca_replenishment_stock(${tenantId}::uuid,${productId}::uuid,${now}::timestamptz)`);
  return new Map(rows.map((r) => [r.warehouseId, r.quantity]));
}
export function warehouseNotificationSetting<T extends { scopeKey: string }>(
  rows: readonly T[],
  warehouseId: string,
): T | undefined {
  return (
    rows.find((r) => r.scopeKey === warehouseId) ??
    rows.find((r) => r.scopeKey === 'seller')
  );
}

export async function replenishmentSettings(
  tx: Prisma.TransactionClient,
  tenantId: string,
): Promise<
  {
    scopeKey: string;
    transitDays: number;
    bufferDays: number;
    lowStockEnabled: boolean;
  }[]
> {
  return tx.$queryRaw(
    Prisma.sql`SELECT * FROM orca_replenishment_settings(${tenantId}::uuid)`,
  );
}
