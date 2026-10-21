import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

/** Billing-owned boolean read model; balances never enter the orders DTO/service. */
@Injectable()
export class BillingFacade {
  async canAcceptOrder(
    tenantId: string,
    tx: Prisma.TransactionClient,
  ): Promise<boolean> {
    const [gate] = await tx.$queryRaw<{ eligible: boolean }[]>`
      SELECT public.orca_order_admission_eligible(${tenantId}::uuid) AS eligible`;
    return gate?.eligible === true;
  }
}
