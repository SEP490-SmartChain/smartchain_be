import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

/** SS-1012: scoped boolean read model, executed inside the intake transaction. */
@Injectable()
export class BillingFacade {
  async canAcceptOrder(
    tenantId: string,
    tx: Prisma.TransactionClient,
  ): Promise<boolean> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'seller-finance:' + tenantId},0))`;
    const [row] = await tx.$queryRaw<
      { allowed: boolean }[]
    >`SELECT orca_order_debt_allowed(${tenantId}::uuid) AS allowed`;
    return row?.allowed === true;
  }
}
