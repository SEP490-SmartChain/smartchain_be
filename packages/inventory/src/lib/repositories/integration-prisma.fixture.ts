import type { Prisma } from '@prisma/client';

import { PrismaService } from '@orca/db';

const INVENTORY_INTEGRATION_TRANSACTION_TIMEOUT_MS = 20_000;

/** Functional integration tests share a budget for slower CI runners. */
export function createInventoryIntegrationPrisma(
  options: Prisma.PrismaClientOptions,
): PrismaService {
  return new PrismaService({
    ...options,
    transactionOptions: {
      timeout: INVENTORY_INTEGRATION_TRANSACTION_TIMEOUT_MS,
      ...options.transactionOptions,
    },
  });
}
