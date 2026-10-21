import type { Prisma } from '@prisma/client';

export interface AllocationPolicyResult {
  readonly ruleId: string | null;
  readonly ruleVersion: number | null;
  readonly strategy: 'NEAREST_WAREHOUSE' | 'EXPIRY_FIRST' | 'TOTAL_COST';
}
/** Composition binds the rules owner without an allocation -> rules DAG dependency. */
export abstract class AllocationPolicyPort {
  abstract evaluate(
    tx: Prisma.TransactionClient,
    facts: {
      readonly tenantId: string;
      readonly provinceCode: string;
      readonly warehouseId: string;
      readonly wardCode: string;
      readonly weightG: number;
      readonly itemCount: number;
      readonly codAmountVnd: string;
      readonly isCod: boolean;
    },
  ): Promise<AllocationPolicyResult>;
}
