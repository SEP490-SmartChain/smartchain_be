import { type Prisma } from '@prisma/client';

import { asnError } from '../domain/asn.errors';

export type SellerAsnWarehouseScope =
  | { readonly mode: 'LEGACY'; readonly warehouseAllowance: number }
  | {
      readonly mode: 'SELECTED';
      readonly warehouseIds: readonly string[];
      readonly warehouseAllowance: number;
    };

interface ScopeRow {
  readonly mode: string;
  readonly warehouseIds: string[] | null;
  readonly warehouseAllowance: number | null;
}

export async function readSellerAsnWarehouseScope(
  tx: Prisma.TransactionClient,
): Promise<SellerAsnWarehouseScope> {
  const rows = await tx.$queryRaw<ScopeRow[]>`
    SELECT "mode", "warehouseIds", "warehouseAllowance"
    FROM public.orca_asn_warehouse_scope()
  `;
  const row = rows[0];
  if (!row || row.mode === 'NO_CONTRACT') {
    throw asnError(
      'WAREHOUSE_QUOTA_UNAVAILABLE',
      'No active service plan warehouse configuration is available.',
    );
  }
  if (row.mode === 'LEGACY') {
    return {
      mode: 'LEGACY',
      warehouseAllowance: row.warehouseAllowance ?? 0,
    };
  }
  if (
    row.mode === 'SELECTED' &&
    Array.isArray(row.warehouseIds) &&
    row.warehouseIds.length > 0
  ) {
    return {
      mode: 'SELECTED',
      warehouseIds: row.warehouseIds,
      warehouseAllowance: row.warehouseAllowance ?? row.warehouseIds.length,
    };
  }
  throw asnError(
    'WAREHOUSE_SELECTION_INVALID',
    'The seller warehouse selection is inconsistent and requires review.',
  );
}

export function assertWarehouseInAsnScope(
  scope: SellerAsnWarehouseScope,
  warehouseId: string,
): void {
  if (scope.mode === 'SELECTED' && !scope.warehouseIds.includes(warehouseId)) {
    throw asnError(
      'WAREHOUSE_NOT_SELECTED',
      'This warehouse is not in the selected warehouses for the active service plan.',
    );
  }
}
