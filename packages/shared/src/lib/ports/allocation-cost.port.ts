import type { Prisma } from '@prisma/client';

/** Advisory allocation estimate; actual packed measurements remain authoritative. */
export abstract class AllocationCostPort {
  abstract estimate(
    tx: Prisma.TransactionClient,
    input: {
      tenantId: string;
      warehouseId: string;
      lane: string;
      weightG: number;
      volumeCm3: string;
      declaredValueVnd: string;
    },
  ): Promise<{
    sellVnd: string;
    tariffVersionId: string;
    lineId: string;
  } | null>;
}
