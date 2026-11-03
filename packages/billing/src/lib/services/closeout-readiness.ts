import type { Prisma } from '@prisma/client';

import { commercialError } from '../domain/commercial.errors';

export interface CloseoutReadiness {
  has_stock: boolean;
  has_work: boolean;
  has_disputes: boolean;
  has_pending_finance: boolean;
  has_unpaid_obligations: boolean;
  has_open_statements: boolean;
  operating_vnd: Prisma.Decimal;
  deposit_vnd: Prisma.Decimal;
}

/** Approved cross-module blocking facts, without granting finance raw warehouse/claim access. */
export async function closeoutReadiness(
  tx: Prisma.TransactionClient,
  tenantId: string,
): Promise<CloseoutReadiness> {
  const [row] = await tx.$queryRaw<
    CloseoutReadiness[]
  >`SELECT * FROM orca_closeout_snapshot(${tenantId}::uuid)`;
  if (!row)
    throw commercialError(
      'CLOSURE_SETTLEMENT_REMAINS',
      'Closeout state could not be verified.',
      'BUSINESS_RULE',
    );
  return row;
}

export function assertFinalObligations(row: CloseoutReadiness): void {
  if (row.has_stock)
    throw commercialError(
      'CLOSURE_STOCK_REMAINS',
      'Withdraw all physical stock and resolve reservations before final settlement.',
      'BUSINESS_RULE',
    );
  if (row.has_work)
    throw commercialError(
      'CLOSURE_WORK_REMAINS',
      'Complete accepted orders, inbound shipments and returns before final settlement.',
      'BUSINESS_RULE',
    );
  if (row.has_disputes)
    throw commercialError(
      'CLOSURE_DISPUTES_REMAIN',
      'Resolve pending claims and disputes before final settlement.',
      'BUSINESS_RULE',
    );
  if (
    row.has_pending_finance ||
    row.has_unpaid_obligations ||
    row.has_open_statements
  )
    throw commercialError(
      'CLOSURE_SETTLEMENT_REMAINS',
      'Issue final charges and complete all financial obligations before final settlement.',
      'BUSINESS_RULE',
    );
}
