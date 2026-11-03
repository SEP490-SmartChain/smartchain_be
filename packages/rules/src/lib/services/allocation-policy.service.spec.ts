import type { Prisma } from '@prisma/client';
import { AllocationPolicyService } from './allocation-policy.service';
import { RuleEngine } from './rule-engine.service';

describe('AllocationPolicyService.evaluate', () => {
  it('evaluates a published definition without leaking definition-only fields into its snapshot', async () => {
    const tx = {
      routingRule: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ id: 'rule-1', publishedVersion: 2 }]),
      },
      routingRuleVersion: {
        findFirst: jest.fn().mockResolvedValue({
          snapshot: {
            definition: {
              name: 'Default allocation',
              kind: 'ALLOCATION',
              warehouseId: null,
              exceptionTenantId: null,
              priority: 10,
              condition: { kind: 'ALL', conditions: [] },
              action: { strategy: 'EXPIRY_FIRST' },
            },
          },
        }),
      },
    } as unknown as Prisma.TransactionClient;
    const service = new AllocationPolicyService(new RuleEngine());

    const result = await service.evaluate(tx, {
      tenantId: 'seller-1',
      provinceCode: '01',
      warehouseId: 'warehouse-1',
      wardCode: '00004',
      weightG: 250,
      itemCount: 1,
      codAmountVnd: '0',
      isCod: false,
    });

    expect(result).toEqual({
      strategy: 'EXPIRY_FIRST',
      ruleId: 'rule-1',
      ruleVersion: 2,
    });
  });
});
