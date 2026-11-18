import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { PrismaService } from '@orca/db';
import { AllocationStockReader, InventoryFacade } from '@orca/inventory';
import { AllocationPolicyPort } from '@orca/shared';
import { AllocationService } from './allocation.service';

// Public ports and persistence are boundary fakes; selection runs the real service.
it.each(['NEAREST_WAREHOUSE', 'TOTAL_COST'] as const)(
  'retains the selected policy version and ignores retired %s cost estimates',
  async (winnerStrategy) => {
    const decision = jest.fn();
    const tenantId = '00000000-0000-4000-8000-000000000001';
    const tx = {
      $queryRaw: jest
        .fn()
        .mockResolvedValue([{ allowed: true, eligible: true }]),
      $executeRaw: jest.fn(),
      $executeRawUnsafe: jest.fn(),
      order: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'order',
          tenantId,
          kind: 'SALES',
          status: 'VALIDATED',
          holdReason: null,
          backorderSince: null,
          toProvinceCode: '01',
          toWardCode: 'ward',
          codAmount: new Prisma.Decimal(0),
          shippingFeePayer: 'SENDER',
          customerShippingFee: new Prisma.Decimal(0),
          items: [
            {
              id: 'item',
              productId: 'product',
              qty: 1,
              unitPrice: new Prisma.Decimal(1000),
              product: {
                weightG: 100,
                lengthCm: new Prisma.Decimal(1),
                widthCm: new Prisma.Decimal(1),
                heightCm: new Prisma.Decimal(1),
              },
            },
          ],
        }),
        update: jest.fn(),
      },
      warehouse: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'A', provinceCode: '01', region: 'NORTH' },
          { id: 'B', provinceCode: '48', region: 'CENTRAL' },
        ]),
      },
      fulfillmentOrder: {
        count: jest.fn().mockResolvedValue(0),
        create: jest.fn(),
        update: jest.fn(),
      },
      fulfillmentOrderItem: { create: jest.fn() },
      dispatchDecision: { create: decision },
      orderStatusHistory: { createMany: jest.fn() },
      outboxEvent: { createMany: jest.fn() },
    };
    const db = {
      withOrcaContext: async (
        _context: unknown,
        work: (client: unknown) => unknown,
      ) => work(tx),
    };
    const inventory = {
      reserveFefo: jest
        .fn()
        .mockResolvedValue([{ lotId: 'lot', binId: 'bin', qty: 1 }]),
    };
    const stock = {
      read: jest.fn().mockResolvedValue(
        ['A', 'B'].map((warehouseId) => ({
          warehouseId,
          productId: 'product',
          qty: 10,
          expiresOn: null,
        })),
      ),
      readCostInputs: jest.fn().mockResolvedValue(
        ['A', 'B'].map((warehouseId) => ({
          warehouseId,
          productId: 'product',
          lotId: warehouseId,
          qty: 10,
          expiresOn: null,
          remainingDays: null,
          unitCostVnd: null,
          dailyVelocity: '0',
          hasSufficientHistory: false,
          modelVersion: '30D_BASELINE',
        })),
      ),
    };
    const policy = {
      evaluate: jest.fn(async (_tx: unknown, facts: { warehouseId: string }) =>
        facts.warehouseId === 'A'
          ? {
              strategy: 'TOTAL_COST',
              ruleId: 'effective-total-cost-rule',
              ruleVersion: 7,
            }
          : {
              strategy: winnerStrategy,
              ruleId: 'selected-local-rule',
              ruleVersion: 3,
            },
      ),
    };
    const costs = {
      estimate: jest.fn(
        async (_tx: unknown, facts: { warehouseId: string }) => ({
          sellVnd: facts.warehouseId === 'B' ? '1000' : '2000',
          tariffVersionId: 'tariff',
          lineId: 'line',
        }),
      ),
    };
    const allocation = new AllocationService(
      db as unknown as PrismaService,
      inventory as unknown as InventoryFacade,
      stock as unknown as AllocationStockReader,
      policy as unknown as AllocationPolicyPort,
      new ConfigService(),
    );

    await allocation.allocate(tenantId, 'order');

    expect(costs.estimate).not.toHaveBeenCalled();
    expect(stock.readCostInputs).not.toHaveBeenCalled();
    expect(decision).toHaveBeenCalledWith({
      data: expect.objectContaining({
        warehouseId: 'A',
        decisionReason: 'NEAREST_WAREHOUSE',
        matchedRuleId: 'effective-total-cost-rule',
        ruleVersion: 7,
        snapshot: expect.objectContaining({ version: 1, rank: 0 }),
      }),
    });
  },
);
